"""ANSYS Additive Science / PyAdditive integration backend.

Supports three execution modes seamlessly:
1. Offline manifest export (`export_manifest_only=True`): writes a reproducible JSON
   request payload for HPC / CI workflows.
2. PyAdditive gRPC mode (ANSYS 2024 R1+ or remote server): connects to an existing
   Additive gRPC Server on `host:port`, or auto-launches local `additiveserver.exe`
   when `auto_launch=True`.
3. Native ANSYS Additive CLI mode (ANSYS 2023 R1+ `Additive/additive_cl/additive.exe`):
   automatically used when local `additiveserver` is absent (e.g., ANSYS 2023 R1),
   driving `ThermalSolver` for Single-Bead, Porosity, and Microstructure workflows
   with live progress streaming and cancellation support.
"""

from __future__ import annotations

import contextlib
import csv
import json
import math
import os
import re
import socket
import subprocess
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary, MaterialProperties
from lpbf_sim.results import (
    MeltPoolMetrics,
    SimulationResult,
    classify_melt_pool_regime,
)
from lpbf_sim.solvers.base import BaseSolver

ProgressCallback = Callable[[float, str], None]
CancelCheck = Callable[[], bool]

_PROGRESS_RE = re.compile(r"Status:\s+.+?\s+(\d{1,3})%")


def _iter_awp_roots(preferred_version: str | None = None) -> list[tuple[str, Path]]:
    """Return installed (version_tag, root_path) pairs sorted newest-first."""
    roots: list[tuple[str, Path]] = []
    for key, val in os.environ.items():
        up = key.upper()
        if up.startswith("AWP_ROOT") and val:
            ver = up.removeprefix("AWP_ROOT")
            p = Path(val)
            if p.exists():
                roots.append((ver, p))
    roots.sort(key=lambda item: item[0], reverse=True)
    if preferred_version:
        roots.sort(key=lambda item: (item[0] != preferred_version, item[0]), reverse=False)
    return roots


def find_local_additive_server(preferred_version: str | None = None) -> tuple[str, Path] | None:
    """Locate ANSYS 2024 R1+ gRPC `additiveserver` executable if installed."""
    exe_name = "additiveserver.exe" if os.name == "nt" else "additiveserver"
    for ver, root in _iter_awp_roots(preferred_version):
        candidate = root / "Additive" / "additiveserver" / exe_name
        if candidate.exists():
            return ver, candidate
    return None


def find_local_additive_cli(preferred_version: str | None = None) -> tuple[str, Path] | None:
    """Locate ANSYS 2023 R1+ native `additive_cl/additive` executable if installed."""
    exe_name = "additive.exe" if os.name == "nt" else "additive"
    for ver, root in _iter_awp_roots(preferred_version):
        candidate = root / "Additive" / "additive_cl" / exe_name
        if candidate.exists():
            return ver, candidate
    return None


def _is_tcp_port_open(host: str, port: int, timeout_s: float = 0.25) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout_s):
            return True
    except OSError:
        return False


class PyAdditiveSolver(BaseSolver):
    """ANSYS Additive Science (PyAdditive / additive_cl) LPBF simulation backend."""

    backend_name = "pyadditive"

    def build_manifest(self, config: SimulationConfig) -> dict[str, Any]:
        """Build a standardized PyAdditive simulation request payload (SI units)."""
        material = MaterialLibrary.get(config.material)
        add = config.additive
        return {
            "simulation_id": config.name,
            "simulation_type": add.simulation_type,
            "server": {
                "host": add.host,
                "port": add.port,
                "auto_launch": add.auto_launch,
            },
            "material": {
                "lpbf_sim_name": material.name,
                "ansys_additive_name": material.ansys_additive_name,
                "liquidus_temp_k": material.liquidus_temp_k,
                "solidus_temp_k": material.solidus_temp_k,
            },
            "machine": {
                "laser_power_w": config.laser.power_w,
                "scan_speed_m_s": config.laser.scan_speed_m_s,
                "beam_diameter_m": config.laser.beam_diameter_um * 1e-6,
                "layer_thickness_m": config.process.layer_thickness_m,
                "hatch_spacing_m": config.process.hatch_spacing_m,
                "heater_temperature_k": config.process.preheat_temp_k,
                "slicing_stripe_width_m": 0.01,
                "starting_layer_angle_deg": 0.0,
                "layer_rotation_angle_deg": config.scan.layer_rotation_deg,
            },
            "geometry": {
                "bead_length_m": add.bead_length_mm * 1e-3,
                "sample_size_m": add.sample_size_mm * 1e-3,
            },
        }

    def _build_single_bead_metrics(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        width_um: float,
        depth_um: float,
        length_um: float,
    ) -> MeltPoolMetrics:
        peak_temp_k = material.liquidus_temp_k * (1.0 + 0.45 * (depth_um / max(width_um, 1.0)))
        peak_temp_k = min(peak_temp_k, material.boiling_temp_k * 1.02)
        char_len_m = max(0.5 * length_um * 1e-6, 40e-6)
        grad_k_m = max(0.0, (peak_temp_k - material.liquidus_temp_k) / char_len_m)
        cool_k_s = grad_k_m * config.laser.scan_speed_m_s
        regime = classify_melt_pool_regime(
            width_um=width_um,
            depth_um=depth_um,
            length_um=length_um,
            peak_temp_k=peak_temp_k,
            layer_thickness_um=config.process.layer_thickness_um,
            hatch_spacing_um=config.process.hatch_spacing_um,
            liquidus_temp_k=material.liquidus_temp_k,
            boiling_temp_k=material.boiling_temp_k,
        )
        return MeltPoolMetrics(
            width_um=width_um,
            depth_um=depth_um,
            length_um=length_um,
            peak_temp_k=peak_temp_k,
            cooling_rate_k_s=cool_k_s,
            thermal_gradient_k_m=grad_k_m,
            volumetric_energy_density_j_mm3=config.volumetric_energy_density_j_mm3,
            linear_energy_density_j_mm=config.linear_energy_density_j_mm,
            regime=regime,
        )

    def _run_via_additive_cli(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        cli_exe: Path,
        product_version: str,
        output_dir: Path,
        manifest_path: Path,
        t_start: float,
        on_progress: ProgressCallback | None,
        cancel_check: CancelCheck | None,
    ) -> SimulationResult:
        """Execute live ANSYS Additive Science simulation via local `additive_cl/additive.exe`."""

        def _report(pct: float, msg: str) -> None:
            if on_progress is not None:
                on_progress(pct, msg)

        sim_type = config.additive.simulation_type
        cli_cmd_map = {
            "single_bead": "singleBeadSimulation",
            "porosity": "porositySimulation",
            "microstructure": "microstructureSimulation",
        }
        cli_sim_name = cli_cmd_map[sim_type]
        work_dir = Path(tempfile.mkdtemp(prefix=f"lpbf_add_{sim_type}_"))

        _report(8.0, f"Configuring ANSYS {product_version} Additive Science ({sim_type})...")
        subprocess.run(
            [str(cli_exe), "simulation", "new", cli_sim_name, "-s", str(work_dir), "-r"],
            check=True,
            capture_output=True,
            text=True,
        )
        subprocess.run(
            [
                str(cli_exe),
                "simulation",
                "material",
                "set",
                "-s",
                str(work_dir),
                "-n",
                material.ansys_additive_name,
            ],
            check=True,
            capture_output=True,
            text=True,
        )

        # Patch simulation.json with exact Mlab 200R laser, layer, and material process settings
        sim_json_path = work_dir / "simulation.json"
        data = json.loads(sim_json_path.read_text(encoding="utf-8"))
        val = data["value"]
        val["CoreCount"] = str(max(2, min(config.ansys.nproc, 8)))

        p_str = f"{config.laser.power_w:.3f}"
        v_str = f"{config.laser.scan_speed_m_s:.6g}"
        d_str = f"{config.laser.beam_diameter_um * 1e-6:.6e}"
        t_str = f"{config.process.layer_thickness_m:.6e}"
        h_str = f"{config.process.hatch_spacing_m:.6e}"
        preheat_k_str = f"{config.process.preheat_temp_k:.2f}"
        preheat_c_str = f"{max(20.0, config.process.preheat_temp_k - 273.15):.2f}"
        rot_rad_str = f"{math.radians(config.scan.layer_rotation_deg):.6f}"

        for rc in val.get("ResourceComponents", []):
            rtype = rc.get("type", "")
            comp = rc.get("component", {})
            if "MachineResource" in rtype:
                cfg_block = comp.get("machine", {}).get("configuration", {})
                cfg_block["BeamDiameter"] = d_str
                cfg_block["LaserWattage"] = p_str
                cfg_block["ScanSpeed"] = v_str
                cfg_block["HatchSpacing"] = h_str
                cfg_block["HeaterTemperature"] = preheat_k_str
            elif "SingleBeadResource" in rtype:
                bead_len_m = max(0.0006, min(config.additive.bead_length_mm * 1e-3, 0.005))
                comp.setdefault("InputManager", {}).update(
                    {"beadLength": f"{bead_len_m:.6g}", "layerThickness": t_str}
                )
                comp.setdefault("SingleBead", {}).update(
                    {"BeadLength": bead_len_m, "LayerThickness": config.process.layer_thickness_m}
                )
            elif "PorosityResource" in rtype:
                cube_m = max(0.0005, min(config.additive.sample_size_mm * 1e-3, 0.005))
                comp.setdefault("InputManager", {}).update(
                    {
                        "porosityCubeDimensionX": f"{cube_m:.6g}",
                        "porosityCubeDimensionY": f"{cube_m:.6g}",
                        "porosityCubeDimensionZ": f"{cube_m:.6g}",
                        "layerRotationAngle": rot_rad_str,
                    }
                )
                comp.setdefault("Porosity", {}).update(
                    {
                        "PorosityCubeDimensionX": cube_m,
                        "PorosityCubeDimensionY": cube_m,
                        "PorosityCubeDimensionZ": cube_m,
                        "LayerRotationAngle": math.radians(config.scan.layer_rotation_deg),
                    }
                )
            elif "MicrostructureCuboidResource" in rtype:
                cube_m = max(0.0005, min(config.additive.sample_size_mm * 1e-3, 0.003))
                sensor_m = min(0.0005, 0.5 * cube_m)
                comp.setdefault("InputManager", {}).update(
                    {
                        "geometryXDimension": f"{cube_m:.6g}",
                        "geometryYDimension": f"{cube_m:.6g}",
                        "geometryZDimension": f"{cube_m:.6g}",
                        "sensorDimension": f"{sensor_m:.6g}",
                    }
                )

        for ec in val.get("ExecutableComponents", []):
            etype = ec.get("type", "")
            inp = ec.get("component", {}).get("InputManager", {})
            if "SingleBeadPermutationComponent" in etype:
                inp["laserWattage"] = p_str
                inp["scanSpeed"] = v_str
            elif "PorosityPermutationComponent" in etype:
                inp["laserWattage"] = p_str
                inp["scanSpeed"] = v_str
                inp["layerThickness"] = t_str
                inp["hatchSpacing"] = h_str
            elif "MicrostructurePermutationComponent" in etype:
                inp["laserBeamDiameter"] = d_str
                inp["laserWattage"] = p_str
                inp["scanSpeed"] = v_str
                inp["heaterTemperature"] = preheat_c_str
                inp["layerThickness"] = t_str
                inp["hatchSpacing"] = h_str
                inp["layerRotationAngle"] = rot_rad_str

        sim_json_path.write_text(json.dumps(data), encoding="utf-8")

        _report(15.0, f"Launching ANSYS {product_version} Additive ThermalSolver ({sim_type})...")
        proc = subprocess.Popen(
            [str(cli_exe), "simulation", "execute", "-s", str(work_dir)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        log_tail: list[str] = []
        max_pct = 15.0
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if line:
                log_tail.append(line)
                if len(log_tail) > 40:
                    log_tail.pop(0)
            if cancel_check is not None and cancel_check():
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise RuntimeError("ANSYS Additive Science job cancelled by user.")
            match = _PROGRESS_RE.search(line)
            if match:
                solver_pct = float(match.group(1))
                mapped_pct = 15.0 + 0.8 * solver_pct
                if mapped_pct >= max_pct:
                    max_pct = mapped_pct
                    _report(mapped_pct, f"ANSYS Additive ThermalSolver: {solver_pct:.0f}%")
            elif "License successfully obtained" in line:
                max_pct = max(max_pct, 18.0)
                _report(max_pct, "ANSYS Additive license obtained. Running ThermalSolver...")

        ret = proc.wait()
        if ret != 0:
            tail_txt = "\n".join(log_tail[-8:])
            raise RuntimeError(
                f"ANSYS Additive CLI exited with code {ret}.\n{tail_txt}"
            )

        _report(96.0, "Parsing ANSYS Additive Science output metrics...")
        generated_files = [manifest_path]
        extra_meta: dict[str, Any] = {
            "mode": "live_additive_cli",
            "ansys_version": product_version,
            "simulation_type": sim_type,
            "executable": str(cli_exe),
        }
        metrics: MeltPoolMetrics | None = None

        if sim_type == "single_bead":
            mp_csvs = list(work_dir.rglob("L0_Meltpool.csv"))
            summary_csvs = list(work_dir.rglob("summary.csv"))
            width_um = depth_um = length_um = ref_depth_um = ref_width_um = 0.0

            if mp_csvs:
                mp_out = output_dir / f"{config.name}_additive_meltpool.csv"
                mp_out.write_text(mp_csvs[0].read_text(encoding="utf-8"), encoding="utf-8")
                generated_files.append(mp_out)
                with mp_csvs[0].open("r", encoding="utf-8") as fh:
                    rows = list(csv.DictReader(fh))
                if rows:
                    # Drop initial transient ramp-up (first 15%) for steady-state median
                    steady = rows[max(1, len(rows) // 6) :]
                    width_um = float(np.median([float(r["mp_width_(mm)"]) for r in steady])) * 1e3
                    depth_um = float(np.median([float(r["mp_depth_(mm)"]) for r in steady])) * 1e3
                    length_um = float(np.median([float(r["mp_length_(mm)"]) for r in steady])) * 1e3
                    ref_depth_um = (
                        float(np.median([float(r["mp_reference_depth_(mm)"]) for r in steady]))
                        * 1e3
                    )
                    ref_width_um = (
                        float(np.median([float(r["mp_reference_width_(mm)"]) for r in steady]))
                        * 1e3
                    )
                    extra_meta["bead_samples"] = len(rows)
            elif summary_csvs:
                with summary_csvs[0].open("r", encoding="utf-8") as fh:
                    rows = list(csv.DictReader(fh))
                if rows:
                    r0 = rows[0]
                    ref_width_um = float(r0.get("Median Melt Pool Reference Width (mm)", 0)) * 1e3
                    ref_depth_um = float(r0.get("Median Melt Pool Reference Depth (mm)", 0)) * 1e3
                    length_um = float(r0.get("Median Melt Pool Length (mm)", 0)) * 1e3
                    width_um = ref_width_um
                    depth_um = ref_depth_um + config.process.layer_thickness_um

            extra_meta["reference_width_um"] = round(ref_width_um, 2)
            extra_meta["reference_depth_um"] = round(ref_depth_um, 2)
            metrics = self._build_single_bead_metrics(
                config, material, width_um, depth_um, length_um
            )
        elif sim_type == "porosity":
            summary_csvs = list(work_dir.rglob("summary.csv"))
            if summary_csvs:
                por_out = output_dir / f"{config.name}_additive_porosity.csv"
                por_out.write_text(summary_csvs[0].read_text(encoding="utf-8"), encoding="utf-8")
                generated_files.append(por_out)
                with summary_csvs[0].open("r", encoding="utf-8") as fh:
                    rows = list(csv.DictReader(fh))
                if rows:
                    for key, val_s in rows[0].items():
                        if "density" in key.lower() or "solid" in key.lower():
                            with contextlib.suppress(ValueError):
                                extra_meta["relative_density"] = float(val_s)
                    extra_meta["porosity_summary"] = rows[0]
        elif sim_type == "microstructure":
            ce_csvs = list(work_dir.rglob("*CircleEquivalence*.csv"))
            for ce in ce_csvs:
                dest = output_dir / f"{config.name}_{ce.name}"
                dest.write_text(ce.read_text(encoding="utf-8"), encoding="utf-8")
                generated_files.append(dest)
            extra_meta["microstructure_files"] = [p.name for p in generated_files[1:]]

        elapsed = time.perf_counter() - t_start
        return SimulationResult(
            case_name=config.name,
            backend=self.backend_name,
            material_name=material.name,
            metrics=metrics,
            generated_files=generated_files,
            metadata=extra_meta,
            runtime_s=elapsed,
        )

    def run(
        self,
        config: SimulationConfig,
        output_dir: Path,
        on_progress: ProgressCallback | None = None,
        cancel_check: CancelCheck | None = None,
    ) -> SimulationResult:
        t_start = time.perf_counter()
        output_dir.mkdir(parents=True, exist_ok=True)
        material = MaterialLibrary.get(config.material)

        manifest = self.build_manifest(config)
        manifest_path = output_dir / f"{config.name}_pyadditive_manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

        if config.additive.export_manifest_only:
            elapsed = time.perf_counter() - t_start
            return SimulationResult(
                case_name=config.name,
                backend=self.backend_name,
                material_name=material.name,
                metrics=None,
                generated_files=[manifest_path],
                metadata={
                    "mode": "export_manifest_only",
                    "simulation_type": config.additive.simulation_type,
                    "manifest": str(manifest_path),
                },
                runtime_s=elapsed,
            )

        # Check if ansys-additive-core is importable (and whether it's mocked for CI tests)
        pyadditive_mod: Any = None
        try:
            import ansys.additive.core as pyadditive_mod
        except ImportError:
            pyadditive_mod = None

        is_mocked_client = bool(
            pyadditive_mod is not None
            and not getattr(pyadditive_mod.Additive, "__module__", "").startswith("ansys.additive")
        )

        # Decide between gRPC Additive Server vs. native ANSYS 2023 R1+ additive_cl CLI
        server_open = _is_tcp_port_open(config.additive.host, config.additive.port)
        local_server = (
            find_local_additive_server(config.additive.product_version)
            if config.additive.auto_launch
            else None
        )
        local_cli = (
            find_local_additive_cli(config.additive.product_version)
            if config.additive.auto_launch
            else None
        )

        if not is_mocked_client and not server_open and local_server is None and local_cli:
            ver, cli_exe = local_cli
            return self._run_via_additive_cli(
                config=config,
                material=material,
                cli_exe=cli_exe,
                product_version=ver,
                output_dir=output_dir,
                manifest_path=manifest_path,
                t_start=t_start,
                on_progress=on_progress,
                cancel_check=cancel_check,
            )

        if pyadditive_mod is None:
            raise RuntimeError(
                "PyAdditive ('ansys-additive-core') is not installed and no local "
                "ANSYS Additive CLI (`additive_cl`) was found. Install with "
                "`pip install 'lpbf-sim[ansys]'` or set `additive.export_manifest_only: true`."
            )

        Additive = pyadditive_mod.Additive
        AdditiveMachine = pyadditive_mod.AdditiveMachine
        MicrostructureInput = pyadditive_mod.MicrostructureInput
        PorosityInput = pyadditive_mod.PorosityInput
        SingleBeadInput = pyadditive_mod.SingleBeadInput

        if is_mocked_client or server_open:
            additive = Additive(host=config.additive.host, port=config.additive.port)
        elif local_server is not None:
            ver, _ = local_server
            if on_progress is not None:
                on_progress(12.0, f"Auto-launching local ANSYS {ver} Additive gRPC server...")
            additive = Additive(product_version=ver)
        else:
            raise RuntimeError(
                f"No ANSYS Additive gRPC server listening on "
                f"{config.additive.host}:{config.additive.port}, and no local ANSYS Additive "
                "installation was detected under AWP_ROOT*."
            )

        machine = AdditiveMachine(
            laser_power=config.laser.power_w,
            scan_speed=config.laser.scan_speed_m_s,
            beam_diameter=config.laser.beam_diameter_um * 1e-6,
            layer_thickness=config.process.layer_thickness_m,
            hatch_spacing=config.process.hatch_spacing_m,
            heater_temperature=config.process.preheat_temp_k,
        )
        add_mat = additive.material(material.ansys_additive_name)

        sim_type = config.additive.simulation_type
        extra_meta: dict[str, Any] = {"mode": "live_pyadditive", "simulation_type": sim_type}
        metrics: MeltPoolMetrics | None = None

        if sim_type == "single_bead":
            sim_input = SingleBeadInput(
                id=config.name,
                machine=machine,
                material=add_mat,
                bead_length=config.additive.bead_length_mm * 1e-3,
            )
            summary = additive.simulate(sim_input)
            mp = summary.melt_pool
            width_um = float(mp.median_width()) * 1e6
            depth_um = float(mp.median_depth()) * 1e6
            length_um = float(mp.median_length()) * 1e6
            ref_depth_um = float(mp.median_reference_depth()) * 1e6
            extra_meta["reference_depth_um"] = round(ref_depth_um, 2)
            metrics = self._build_single_bead_metrics(
                config, material, width_um, depth_um, length_um
            )
        elif sim_type == "porosity":
            sim_input = PorosityInput(
                id=config.name,
                machine=machine,
                material=add_mat,
                size_x=config.additive.sample_size_mm * 1e-3,
                size_y=config.additive.sample_size_mm * 1e-3,
                size_z=config.additive.sample_size_mm * 1e-3,
            )
            summary = additive.simulate(sim_input)
            extra_meta["relative_density"] = float(summary.relative_density)
        elif sim_type == "microstructure":
            sim_input = MicrostructureInput(
                id=config.name,
                machine=machine,
                material=add_mat,
                sample_size_x=config.additive.sample_size_mm * 1e-3,
                sample_size_y=config.additive.sample_size_mm * 1e-3,
                sample_size_z=config.additive.sample_size_mm * 1e-3,
            )
            summary = additive.simulate(sim_input)
            extra_meta["microstructure_summary"] = str(summary)

        elapsed = time.perf_counter() - t_start
        return SimulationResult(
            case_name=config.name,
            backend=self.backend_name,
            material_name=material.name,
            metrics=metrics,
            generated_files=[manifest_path],
            metadata=extra_meta,
            runtime_s=elapsed,
        )
