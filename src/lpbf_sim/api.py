"""FastAPI REST API and static frontend server for the LPBF Simulation Web App."""

from __future__ import annotations

import csv
import io
import tempfile
from pathlib import Path
from typing import Any

import yaml
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from lpbf_sim import __version__
from lpbf_sim.ai_optimizer import ObjectiveMode, SearchBounds, run_bayesian_process_optimization
from lpbf_sim.ai_scanner import run_fast_ab_comparison
from lpbf_sim.config import DOEConfig, SimulationConfig, load_simulation_config
from lpbf_sim.doe import run_doe_sweep
from lpbf_sim.jobs import AnsysJobManager
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.parts import PART_CATALOG
from lpbf_sim.porosity import calibrate_absorptivity, predict_porosity
from lpbf_sim.results import ThermalField2D
from lpbf_sim.scan_path import generate_part_experiment, generate_scan_path
from lpbf_sim.solvers.base import get_solver, inspect_environment
from lpbf_sim.solvers.pyadditive_solver import PyAdditiveSolver
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver
from lpbf_sim.stl_slicer import (
    STL_REGISTRY,
    build_sample_aerospace_bracket_stl,
    load_stl_mesh,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
CONFIGS_DIR = REPO_ROOT / "configs"
FRONTEND_DIST = REPO_ROOT / "frontend" / "dist"


class DOERequest(BaseModel):
    """API request payload for running a Power x Scan Speed process-map sweep."""

    name: str = Field("web_doe", min_length=1)
    base_config: SimulationConfig = Field(default_factory=SimulationConfig)
    power_min_w: float = Field(100.0, gt=0.0)
    power_max_w: float = Field(350.0, gt=0.0)
    power_steps: int = Field(6, ge=2, le=12)
    speed_min_mm_s: float = Field(400.0, gt=0.0)
    speed_max_mm_s: float = Field(1400.0, gt=0.0)
    speed_steps: int = Field(6, ge=2, le=12)


def _serialize_field(field: ThermalField2D | None) -> dict[str, Any] | None:
    if field is None:
        return None
    return {
        "plane_name": field.plane_name,
        "axis1_label": field.axis1_label,
        "axis2_label": field.axis2_label,
        "axis1_um": [round(float(v), 2) for v in field.axis1_um],
        "axis2_um": [round(float(v), 2) for v in field.axis2_um],
        "temperature_k": [
            [round(float(t), 1) for t in row] for row in field.temperature_k.tolist()
        ],
    }


def _linspace(start: float, stop: float, count: int) -> list[float]:
    if count <= 1:
        return [round(start, 2)]
    step = (stop - start) / (count - 1)
    return [round(start + i * step, 2) for i in range(count)]


class CalibrationRequest(BaseModel):
    """API request payload for calibrating absorptivity to lab metallography (W, D)."""

    config: SimulationConfig = Field(default_factory=SimulationConfig)
    measured_width_um: float = Field(..., gt=0.0, le=2000.0)
    measured_depth_um: float = Field(..., gt=0.0, le=2000.0)


class YamlParseRequest(BaseModel):
    """API request payload for drag-and-drop YAML simulation config parsing."""

    yaml_text: str = Field(..., min_length=1)


class AnsysJobRequest(BaseModel):
    """API request payload for submitting an async live ANSYS MAPDL or PyAdditive FEA job."""

    backend: str = Field("pymapdl", pattern="^(pymapdl|pyadditive)$")
    config: SimulationConfig = Field(default_factory=SimulationConfig)


class BayesianOptRequest(BaseModel):
    """API request payload for Gaussian Process Bayesian Process Optimization."""

    config: SimulationConfig = Field(default_factory=SimulationConfig)
    objective: ObjectiveMode = "balanced_density"
    n_init: int = Field(6, ge=4, le=12)
    n_iter: int = Field(10, ge=4, le=20)
    power_min_w: float = Field(70.0, gt=0.0, le=200.0)
    power_max_w: float = Field(200.0, gt=0.0, le=200.0)
    speed_min_mm_s: float = Field(350.0, gt=0.0)
    speed_max_mm_s: float = Field(1750.0, gt=0.0)
    hatch_min_um: float = Field(60.0, gt=0.0)
    hatch_max_um: float = Field(120.0, gt=0.0)


class ABCompareRequest(BaseModel):
    """API request payload for Standard vs. AI Adaptive A/B comparison."""

    config: SimulationConfig = Field(default_factory=SimulationConfig)
    baseline_strategy: str = Field("meander")


def create_app() -> FastAPI:
    """Create and configure the FastAPI application."""
    api = FastAPI(
        title="LPBF Simulation Studio API",
        description="REST backend for ANSYS (PyMAPDL & PyAdditive) + Eagar-Tsai LPBF simulation.",
        version=__version__,
    )
    job_manager = AnsysJobManager()

    api.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:8000",
            "http://127.0.0.1:8000",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @api.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @api.get("/api/environment")
    def environment() -> dict[str, Any]:
        return inspect_environment().to_dict()

    @api.get("/api/materials")
    def list_materials() -> list[dict[str, Any]]:
        cl_grades = {
            "Ti-6Al-4V": ("CL 41TI ELI", "Ar", True),
            "IN718": ("CL 100NB", "N₂ / Ar", False),
            "SS316L": ("CL 20ES", "N₂", False),
            "AlSi10Mg": ("CL 31AL", "Ar / N₂", True),
        }
        payload: list[dict[str, Any]] = []
        for mat in MaterialLibrary.list_materials():
            cl_grade, rec_gas, reactive = cl_grades.get(mat.name, (mat.name, "Ar", False))
            payload.append(
                {
                    "name": mat.name,
                    "powder_grade": cl_grade,
                    "recommended_gas": rec_gas,
                    "is_reactive": reactive,
                    "aliases": list(mat.aliases),
                    "ansys_additive_name": mat.ansys_additive_name,
                    "density_kg_m3": mat.density_kg_m3,
                    "solidus_temp_k": mat.solidus_temp_k,
                    "liquidus_temp_k": mat.liquidus_temp_k,
                    "boiling_temp_k": mat.boiling_temp_k,
                    "latent_heat_j_kg": mat.latent_heat_j_kg,
                    "default_absorptivity": mat.default_absorptivity,
                    "conductivity_table": [
                        {
                            "temp_k": t,
                            "k_solid": k,
                            "k_powder": round(mat.powder_conductivity(t), 4),
                        }
                        for t, k in mat.conductivity_table
                    ],
                    "specific_heat_table": [
                        {"temp_k": t, "cp": cp} for t, cp in mat.effective_specific_heat_table()
                    ],
                }
            )
        return payload

    @api.get("/api/parts")
    def list_parts() -> list[dict[str, Any]]:
        return [
            {
                "id": p.id,
                "name": p.name,
                "description": p.description,
                "footprint_x_mm": p.footprint_x_mm,
                "footprint_y_mm": p.footprint_y_mm,
                "height_mm": p.height_mm,
                "default_layers": p.default_layers,
            }
            for p in PART_CATALOG.values()
        ]

    @api.get("/api/presets")
    def list_presets() -> list[dict[str, Any]]:
        presets: list[dict[str, Any]] = []
        if CONFIGS_DIR.exists():
            for yaml_path in sorted(CONFIGS_DIR.glob("*.yaml")):
                if "doe" in yaml_path.stem.lower():
                    continue
                try:
                    cfg = load_simulation_config(yaml_path)
                    presets.append(
                        {
                            "id": yaml_path.stem,
                            "filename": yaml_path.name,
                            "config": cfg.model_dump(mode="json"),
                        }
                    )
                except Exception:
                    continue
        return presets

    @api.post("/api/simulate")
    def simulate(config: SimulationConfig) -> dict[str, Any]:
        try:
            material = MaterialLibrary.get(config.material)
        except KeyError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        solver = get_solver(config.backend)
        with tempfile.TemporaryDirectory(prefix="lpbf_web_sim_") as tmp:
            tmp_dir = Path(tmp)
            try:
                result = solver.run(config, tmp_dir)
            except RuntimeError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

            scan_path = generate_scan_path(config)
            segments = [
                {
                    "layer_index": s.layer_index,
                    "track_index": s.track_index,
                    "x0_mm": round(s.start_xyz_m[0] * 1e3, 4),
                    "y0_mm": round(s.start_xyz_m[1] * 1e3, 4),
                    "z0_mm": round(s.start_xyz_m[2] * 1e3, 4),
                    "x1_mm": round(s.end_xyz_m[0] * 1e3, 4),
                    "y1_mm": round(s.end_xyz_m[1] * 1e3, 4),
                    "z1_mm": round(s.end_xyz_m[2] * 1e3, 4),
                    "start_time_ms": round(s.start_time_s * 1e3, 4),
                    "end_time_ms": round(s.end_time_s * 1e3, 4),
                    "laser_on": s.laser_on,
                    "power_w": s.power_w,
                }
                for s in scan_path.segments
            ]

            apdl_preview = PyMapdlSolver().build_apdl_macro(config, material, scan_path)
            additive_manifest = PyAdditiveSolver().build_manifest(config)
            experiment_plan = generate_part_experiment(config)
            norm_h = result.metadata.get("normalized_enthalpy")
            porosity = predict_porosity(
                result.metrics,
                config,
                normalized_enthalpy=float(norm_h) if isinstance(norm_h, (int, float)) else None,
            )
            experiment_plan["predicted_relative_density_pct"] = (
                round(porosity.relative_density_pct, 1) if porosity else None
            )

            return {
                "case_name": result.case_name,
                "backend": result.backend,
                "material": {
                    "name": material.name,
                    "solidus_temp_k": material.solidus_temp_k,
                    "liquidus_temp_k": material.liquidus_temp_k,
                    "boiling_temp_k": material.boiling_temp_k,
                    "ansys_additive_name": material.ansys_additive_name,
                },
                "runtime_s": round(result.runtime_s, 4),
                "metrics": result.metrics.to_dict() if result.metrics else None,
                "porosity": porosity.to_dict() if porosity else None,
                "metadata": result.metadata,
                "top_surface_field": _serialize_field(result.top_surface_field),
                "cross_section_field": _serialize_field(result.cross_section_field),
                "scan_path": {
                    "total_time_ms": round(scan_path.total_time_s * 1e3, 4),
                    "domain_length_mm": config.domain.length_mm,
                    "domain_width_mm": config.domain.width_mm,
                    "segments": segments,
                },
                "experiment": experiment_plan,
                "apdl_macro": apdl_preview,
                "additive_manifest": additive_manifest,
            }

    @api.post("/api/doe")
    def run_doe(req: DOERequest) -> dict[str, Any]:
        if req.power_max_w <= req.power_min_w:
            raise HTTPException(status_code=400, detail="power_max_w must exceed power_min_w.")
        if req.speed_max_mm_s <= req.speed_min_mm_s:
            raise HTTPException(
                status_code=400, detail="speed_max_mm_s must exceed speed_min_mm_s."
            )

        base_cfg = req.base_config.model_copy(deep=True)
        # Interactive DOE sweeps use analytical unless explicitly requested otherwise
        powers = _linspace(req.power_min_w, req.power_max_w, req.power_steps)
        speeds = _linspace(req.speed_min_mm_s, req.speed_max_mm_s, req.speed_steps)

        doe_cfg = DOEConfig(
            name=req.name,
            base_config=base_cfg,
            sweep={"power_w": powers, "scan_speed_mm_s": speeds},
        )
        with tempfile.TemporaryDirectory(prefix="lpbf_web_doe_") as tmp:
            summary = run_doe_sweep(doe_cfg, Path(tmp), make_plots=False)

        return {
            "name": summary.name,
            "material": summary.material,
            "backend": summary.backend,
            "powers_w": powers,
            "speeds_mm_s": speeds,
            "total_runs": len(summary.rows),
            "rows": summary.rows,
        }

    @api.post("/api/calibrate")
    def calibrate_lab_model(req: CalibrationRequest) -> dict[str, Any]:
        try:
            MaterialLibrary.get(req.config.material)
            return calibrate_absorptivity(
                req.config,
                measured_width_um=req.measured_width_um,
                measured_depth_um=req.measured_depth_um,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @api.post("/api/parse-yaml")
    def parse_yaml_config(req: YamlParseRequest) -> dict[str, Any]:
        try:
            raw = yaml.safe_load(req.yaml_text)
            if not isinstance(raw, dict):
                raise ValueError("YAML root must be a configuration mapping.")
            cfg = SimulationConfig.model_validate(raw)
            MaterialLibrary.get(cfg.material)
            return cfg.model_dump(mode="json")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid YAML config: {exc}") from exc

    @api.post("/api/stl/upload")
    async def upload_custom_stl(
        request: Request,
        filename: str = Query("custom_part.stl"),
        auto_fit_module: str | None = Query("100x100x100"),
        scale: float = Query(1.0, gt=0.0, le=1000.0),
        rot_x: float = Query(0.0),
        rot_y: float = Query(0.0),
        rot_z: float = Query(0.0),
    ) -> dict[str, Any]:
        raw_bytes = await request.body()
        try:
            record = load_stl_mesh(
                raw_bytes,
                filename=filename,
                auto_fit_module=auto_fit_module or None,
                scale_factor=scale,
                rot_x_deg=rot_x,
                rot_y_deg=rot_y,
                rot_z_deg=rot_z,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        STL_REGISTRY.add(record)
        return record.to_summary_dict()

    @api.post("/api/stl/sample")
    def load_sample_stl(
        auto_fit_module: str | None = Query("100x100x100"),
        rot_x: float = Query(0.0),
        rot_y: float = Query(0.0),
        rot_z: float = Query(0.0),
    ) -> dict[str, Any]:
        raw_bytes = build_sample_aerospace_bracket_stl()
        record = load_stl_mesh(
            raw_bytes,
            filename="aerospace_bracket.stl",
            auto_fit_module=auto_fit_module or None,
            rot_x_deg=rot_x,
            rot_y_deg=rot_y,
            rot_z_deg=rot_z,
        )
        STL_REGISTRY.add(record)
        return record.to_summary_dict()

    @api.get("/api/stl/list")
    def list_custom_stls() -> list[dict[str, Any]]:
        return STL_REGISTRY.list_summaries()

    @api.get("/api/stl/{stl_id}/mesh")
    def get_custom_stl_mesh(stl_id: str) -> dict[str, Any]:
        record = STL_REGISTRY.get(stl_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"STL '{stl_id}' not found.")
        tris = record.triangles
        norms = record.normals
        # Keep browser JSON transfer snappy even on huge CAD exports (stride if > 15k tris)
        step = max(1, tris.shape[0] // 15_000)
        sub_tris = tris[::step]
        sub_norms = norms[::step]
        # Flag downskin overhang triangles (nz < -cos(45 deg) and z > 0.25 mm)
        z_cent = sub_tris[:, :, 2].mean(axis=1)
        ovh_flags = ((z_cent > 0.25) & (sub_norms[:, 2] < -0.7071)).astype(int).tolist()
        flat_pos = [round(float(v), 3) for v in sub_tris.reshape(-1)]
        return {
            "summary": record.to_summary_dict(),
            "triangle_count_rendered": int(sub_tris.shape[0]),
            "positions_mm": flat_pos,
            "overhang_flags": ovh_flags,
        }

    @api.post("/api/export-apdl")
    def export_apdl(config: SimulationConfig) -> dict[str, Any]:
        try:
            material = MaterialLibrary.get(config.material)
        except KeyError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        scan_path = generate_scan_path(config)
        apdl_solver = PyMapdlSolver()
        macro_text = apdl_solver.build_apdl_macro(config, material, scan_path)

        samples = scan_path.sample_trajectory(config.domain.time_step_s)
        buf = io.StringIO()
        writer = csv.DictWriter(
            buf,
            fieldnames=["time_s", "x_m", "y_m", "z_m", "laser_on", "power_w", "layer_index"],
        )
        writer.writeheader()
        writer.writerows(samples)

        return {
            "filename": f"{config.name}_mapdl.mac",
            "csv_filename": f"{config.name}_scan_path.csv",
            "line_count": len(macro_text.splitlines()),
            "step_count": len(samples),
            "apdl_macro": macro_text,
            "scan_path_csv": buf.getvalue(),
            "additive_manifest": PyAdditiveSolver().build_manifest(config),
        }

    @api.post("/api/export-apdl/download", response_class=PlainTextResponse)
    def download_apdl(config: SimulationConfig) -> PlainTextResponse:
        material = MaterialLibrary.get(config.material)
        scan_path = generate_scan_path(config)
        macro_text = PyMapdlSolver().build_apdl_macro(config, material, scan_path)
        return PlainTextResponse(
            content=macro_text,
            headers={
                "Content-Disposition": f'attachment; filename="{config.name}_mapdl.mac"'
            },
        )

    @api.post("/api/ansys/jobs")
    def submit_ansys_job(req: AnsysJobRequest) -> dict[str, Any]:
        try:
            MaterialLibrary.get(req.config.material)
        except KeyError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        rec = job_manager.submit(req.config, backend=req.backend)  # type: ignore[arg-type]
        return rec.to_dict(include_result=False)

    @api.post("/api/ai/optimize")
    def run_ai_bayesian_optimize(req: BayesianOptRequest) -> dict[str, Any]:
        if req.power_max_w <= req.power_min_w:
            raise HTTPException(status_code=400, detail="power_max_w must exceed power_min_w.")
        if req.speed_max_mm_s <= req.speed_min_mm_s:
            raise HTTPException(
                status_code=400, detail="speed_max_mm_s must exceed speed_min_mm_s."
            )
        if req.hatch_max_um <= req.hatch_min_um:
            raise HTTPException(status_code=400, detail="hatch_max_um must exceed hatch_min_um.")
        try:
            MaterialLibrary.get(req.config.material)
            bounds = SearchBounds(
                power_min_w=req.power_min_w,
                power_max_w=req.power_max_w,
                speed_min_mm_s=req.speed_min_mm_s,
                speed_max_mm_s=req.speed_max_mm_s,
                hatch_min_um=req.hatch_min_um,
                hatch_max_um=req.hatch_max_um,
            )
            return run_bayesian_process_optimization(
                base_config=req.config,
                objective=req.objective,
                n_init=req.n_init,
                n_iter=req.n_iter,
                bounds=bounds,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @api.post("/api/ai/ab-compare")
    def run_ai_ab_compare(req: ABCompareRequest) -> dict[str, Any]:
        try:
            MaterialLibrary.get(req.config.material)
            return run_fast_ab_comparison(
                config=req.config,
                baseline_strategy=req.baseline_strategy,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @api.post("/api/ansys/ab-jobs")
    def submit_ansys_ab_job(req: ABCompareRequest) -> dict[str, Any]:
        try:
            MaterialLibrary.get(req.config.material)
        except KeyError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        rec = job_manager.submit_ab_benchmark(
            req.config, baseline_strategy=req.baseline_strategy
        )
        return rec.to_dict(include_result=False)

    @api.get("/api/ansys/jobs")
    def list_ansys_jobs() -> list[dict[str, Any]]:
        return [j.to_dict(include_result=False) for j in job_manager.list_jobs()]

    @api.get("/api/ansys/jobs/{job_id}")
    def get_ansys_job(job_id: str) -> dict[str, Any]:
        rec = job_manager.get(job_id)
        if rec is None:
            raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")
        return rec.to_dict(include_result=True)

    @api.post("/api/ansys/jobs/{job_id}/cancel")
    def cancel_ansys_job(job_id: str) -> dict[str, Any]:
        ok = job_manager.cancel(job_id)
        if not ok:
            raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")
        return {"job_id": job_id, "cancel_requested": True}

    # Serve compiled React SPA in production mode if frontend/dist exists
    if FRONTEND_DIST.exists() and (FRONTEND_DIST / "index.html").exists():
        assets_dir = FRONTEND_DIST / "assets"
        if assets_dir.exists():
            api.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @api.get("/{full_path:path}")
        def serve_spa(full_path: str) -> FileResponse:
            target = FRONTEND_DIST / full_path
            if full_path and target.exists() and target.is_file():
                return FileResponse(target)
            return FileResponse(FRONTEND_DIST / "index.html")

    return api


app = create_app()
