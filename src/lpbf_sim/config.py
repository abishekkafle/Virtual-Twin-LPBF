"""Configuration schemas and YAML loaders for LPBF simulations."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, Field, field_validator


class LaserConfig(BaseModel):
    """Laser heat-source parameters (Concept Laser Mlab 200R 200 W CW Yb-fiber)."""

    power_w: float = Field(200.0, gt=0.0, description="Laser power in Watts (W).")
    num_lasers: Literal[1, 2, 4] = Field(
        1, description="Number of active simultaneous Yb-fiber lasers (1 on Mlab 200R)."
    )
    scan_speed_mm_s: float = Field(800.0, gt=0.0, description="Laser scan speed in mm/s.")
    beam_diameter_um: float = Field(
        80.0, gt=0.0, description="1/e^2 (D4sigma) laser spot diameter in micrometers."
    )
    absorptivity: float = Field(
        0.38, gt=0.0, le=1.0, description="Effective laser absorptivity (0-1)."
    )
    heat_source_model: Literal["gaussian", "goldak"] = Field(
        "goldak", description="Heat source distribution model for FEA/analytical solvers."
    )
    penetration_depth_um: float | None = Field(
        None,
        gt=0.0,
        description=(
            "Optional optical/keyhole penetration depth (um). Defaults to 1.5x layer thickness."
        ),
    )

    @property
    def scan_speed_m_s(self) -> float:
        return self.scan_speed_mm_s * 1e-3

    @property
    def beam_radius_m(self) -> float:
        return 0.5 * self.beam_diameter_um * 1e-6

    @property
    def gaussian_sigma_m(self) -> float:
        """Gaussian standard deviation sigma = r_beam / 2 for 1/e^2 beam radius."""
        return self.beam_radius_m / 2.0


class ProcessConfig(BaseModel):
    """LPBF machine and thermal boundary parameters."""

    layer_thickness_um: float = Field(30.0, gt=0.0, description="Powder layer thickness in um.")
    hatch_spacing_um: float = Field(90.0, gt=0.0, description="Hatch spacing between tracks in um.")
    preheat_temp_k: float = Field(
        353.15, ge=250.0, description="Build plate preheat temperature (K)."
    )
    ambient_temp_k: float = Field(
        298.15, ge=250.0, description="Chamber ambient gas temperature (K)."
    )
    convection_coeff_w_m2k: float = Field(
        15.0, ge=0.0, description="Top surface gas-flow convection coefficient (W/(m^2*K))."
    )
    emissivity: float = Field(0.35, ge=0.0, le=1.0, description="Surface thermal emissivity (0-1).")
    powder_porosity: float = Field(
        0.45, ge=0.0, lt=0.95, description="Unmelted powder bed porosity fraction (0-0.95)."
    )

    @property
    def layer_thickness_m(self) -> float:
        return self.layer_thickness_um * 1e-6

    @property
    def hatch_spacing_m(self) -> float:
        return self.hatch_spacing_um * 1e-6


class ScanConfig(BaseModel):
    """Scan path geometry, part selection, and hatching strategy."""

    part_geometry: Literal[
        "density_cube",
        "tensile_bar",
        "overhang_bridge",
        "hollow_cylinder",
        "single_pad",
        "custom_stl",
    ] = Field("density_cube", description="Benchmark 3D part geometry to slice and build.")
    custom_stl_id: str | None = Field(
        None, description="Uploaded custom STL identifier when part_geometry is 'custom_stl'."
    )
    strategy: Literal[
        "single_track",
        "raster",
        "meander",
        "stripe",
        "island",
        "contour_hatch",
        "ai_adaptive",
    ] = Field("single_track", description="Scan pattern strategy.")
    include_contour: bool = Field(
        True, description="Include perimeter contour border scan on part slices."
    )
    island_size_mm: float = Field(
        4.0, gt=0.5, description="Chessboard island size (mm) for Concept Laser island strategy."
    )
    track_length_mm: float = Field(2.0, gt=0.0, description="Length of each scan vector in mm.")
    num_tracks: int = Field(1, ge=1, description="Number of parallel hatch tracks per layer.")
    num_layers: int = Field(1, ge=1, description="Number of deposited powder layers.")
    layer_rotation_deg: float = Field(
        67.0, description="Inter-layer scan rotation angle in degrees."
    )
    dwell_time_ms: float = Field(
        0.2, ge=0.0, description="Laser-off jump/turnaround time between tracks in ms."
    )
    inter_layer_dwell_s: float = Field(
        5.0, ge=0.0, description="Recoating dwell time between consecutive layers in seconds."
    )

    @property
    def track_length_m(self) -> float:
        return self.track_length_mm * 1e-3


class DomainConfig(BaseModel):
    """Mesoscale computational domain and mesh resolution settings."""

    length_mm: float = Field(3.0, gt=0.0, description="Domain length along X in mm.")
    width_mm: float = Field(1.5, gt=0.0, description="Domain width along Y in mm.")
    substrate_height_mm: float = Field(0.8, gt=0.0, description="Substrate height along Z in mm.")
    fine_mesh_um: float = Field(
        25.0, gt=0.0, description="Fine element size in melt-pool zone (um)."
    )
    coarse_mesh_um: float = Field(
        100.0, gt=0.0, description="Coarse element size in substrate (um)."
    )
    time_step_us: float = Field(
        25.0, gt=0.0, description="Transient time step size in microseconds."
    )

    @property
    def length_m(self) -> float:
        return self.length_mm * 1e-3

    @property
    def width_m(self) -> float:
        return self.width_mm * 1e-3

    @property
    def substrate_height_m(self) -> float:
        return self.substrate_height_mm * 1e-3

    @property
    def fine_mesh_m(self) -> float:
        return self.fine_mesh_um * 1e-6

    @property
    def time_step_s(self) -> float:
        return self.time_step_us * 1e-6


class AnsysMapdlConfig(BaseModel):
    """ANSYS MAPDL / PyMAPDL solver settings."""

    nproc: int = Field(4, ge=1, description="Number of CPU cores for MAPDL.")
    launch_gui: bool = Field(False, description="Launch interactive MAPDL GUI if true.")
    export_apdl_only: bool = Field(
        False,
        description="Only generate the APDL .mac deck without launching a live MAPDL session.",
    )
    fidelity: Literal["fast", "standard", "fine"] = Field(
        "fast",
        description="Interactive FEA mesh/step fidelity preset (fast ~20s, standard ~60s, fine).",
    )
    element_type: Literal["SOLID70", "SOLID278"] = Field(
        "SOLID70", description="ANSYS 3D thermal solid element type."
    )
    use_birth_death: bool = Field(
        True, description="Activate powder layer elements using EKILL/EALIVE."
    )
    use_phase_consolidation: bool = Field(
        True,
        description=(
            "Irreversibly convert melted powder elements (MAT 2) to dense solid (MAT 1) "
            "via APDL MPCHG once nodal temperature exceeds T_liquidus."
        ),
    )
    use_radiation_evaporation: bool = Field(
        True,
        description=(
            "Apply temperature-dependent top-surface Stefan-Boltzmann radiation and "
            "Langmuir evaporative cooling via APDL table SF,ALL,CONV,%H_EFF_TBL%,T_AMB."
        ),
    )
    use_marangoni_k: bool = Field(
        True,
        description=(
            "Scale liquid thermal conductivity above T_liquidus to account for "
            "Marangoni thermocapillary melt-pool convection."
        ),
    )
    use_keyhole_scaling: bool = Field(
        True,
        description=(
            "Scale Goldak optical penetration depth dynamically with King normalized "
            "enthalpy in transition/keyhole regimes."
        ),
    )
    coupled_structural: bool = Field(
        False,
        description=(
            "Run sequential SOLID185 elastoplastic thermomechanical solve after thermal "
            "transient analysis to compute residual von Mises stress and Z-warpage distortion."
        ),
    )
    cleanup_on_exit: bool = Field(
        True, description="Remove temporary MAPDL working directory on exit."
    )
    exec_file: str | None = Field(
        None, description="Optional explicit path to ANSYS executable (auto-detected if omitted)."
    )
    additional_switches: str = Field(
        "-smp", description="Extra CLI flags passed to MAPDL (default '-smp' avoids MPI hangs)."
    )


class AnsysAdditiveConfig(BaseModel):
    """ANSYS Additive Science / PyAdditive solver settings."""

    simulation_type: Literal["single_bead", "porosity", "microstructure"] = Field(
        "single_bead", description="ANSYS Additive Science simulation workflow."
    )
    bead_length_mm: float = Field(3.0, gt=0.0, description="Single-bead scan length in mm.")
    sample_size_mm: float = Field(
        1.0, gt=0.0, description="Representative cube sample size (mm) for porosity/microstructure."
    )
    host: str = Field("localhost", description="Additive Server hostname.")
    port: int = Field(50052, ge=1, le=65535, description="Additive Server gRPC port.")
    auto_launch: bool = Field(
        True,
        description=(
            "Auto-detect and launch local ANSYS Additive gRPC Server (v241+) or "
            "native ANSYS Additive Science CLI engine (v231+ additive_cl)."
        ),
    )
    product_version: str | None = Field(
        None,
        description="Optional ANSYS version tag (e.g. '231', '241'). Auto-detected if omitted.",
    )
    export_manifest_only: bool = Field(
        False,
        description=(
            "Only export the PyAdditive simulation request JSON without connecting to server."
        ),
    )


class SimulationConfig(BaseModel):
    """Top-level LPBF simulation configuration."""

    name: str = Field("lpbf_run", min_length=1, description="Simulation case identifier.")
    description: str = Field("", description="Optional human-readable description.")
    backend: Literal["analytical", "pymapdl", "pyadditive"] = Field(
        "analytical", description="Solver backend to execute."
    )
    material: str = Field("Ti-6Al-4V", description="Alloy identifier in MaterialLibrary.")
    laser: LaserConfig = Field(default_factory=LaserConfig)
    process: ProcessConfig = Field(default_factory=ProcessConfig)
    scan: ScanConfig = Field(default_factory=ScanConfig)
    domain: DomainConfig = Field(default_factory=DomainConfig)
    ansys: AnsysMapdlConfig = Field(default_factory=AnsysMapdlConfig)
    additive: AnsysAdditiveConfig = Field(default_factory=AnsysAdditiveConfig)

    @field_validator("name")
    @classmethod
    def _sanitize_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Simulation name must not be blank.")
        return cleaned

    @property
    def volumetric_energy_density_j_mm3(self) -> float:
        """Volumetric Energy Density VED = P / (v * h * t) in J/mm^3."""
        v = self.laser.scan_speed_mm_s
        h = self.process.hatch_spacing_um * 1e-3  # mm
        t = self.process.layer_thickness_um * 1e-3  # mm
        return self.laser.power_w / (v * h * t)

    @property
    def linear_energy_density_j_mm(self) -> float:
        """Linear Energy Density LED = P / v in J/mm."""
        return self.laser.power_w / self.laser.scan_speed_mm_s


class SweepAxes(BaseModel):
    """Parameter sweep axes for DOE process-map generation."""

    power_w: list[float] = Field(default_factory=lambda: [150.0, 200.0, 250.0])
    scan_speed_mm_s: list[float] = Field(default_factory=lambda: [600.0, 800.0, 1000.0])
    hatch_spacing_um: list[float] | None = None
    layer_thickness_um: list[float] | None = None

    @field_validator("power_w", "scan_speed_mm_s")
    @classmethod
    def _non_empty_positive(cls, values: list[float]) -> list[float]:
        if not values or any(v <= 0 for v in values):
            raise ValueError("Sweep values must be non-empty and strictly positive.")
        return values


class DOEConfig(BaseModel):
    """Design-of-Experiments configuration for parametric process maps."""

    name: str = Field("lpbf_doe", min_length=1)
    description: str = ""
    base_config: SimulationConfig = Field(default_factory=SimulationConfig)
    sweep: SweepAxes = Field(default_factory=SweepAxes)


def load_simulation_config(path: str | Path) -> SimulationConfig:
    """Load and validate a SimulationConfig from a YAML file."""
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"Expected YAML mapping in {path}, got {type(raw).__name__}")
    return SimulationConfig.model_validate(raw)


def load_doe_config(path: str | Path) -> DOEConfig:
    """Load and validate a DOEConfig from a YAML file."""
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"Expected YAML mapping in {path}, got {type(raw).__name__}")
    return DOEConfig.model_validate(raw)


def save_simulation_config(config: SimulationConfig, path: str | Path) -> Path:
    """Serialize a SimulationConfig cleanly to YAML."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        yaml.safe_dump(config.model_dump(mode="json"), sort_keys=False),
        encoding="utf-8",
    )
    return target
