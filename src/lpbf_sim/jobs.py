"""Asynchronous background job manager for live ANSYS MAPDL & PyAdditive FEA runs."""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.porosity import predict_porosity
from lpbf_sim.results import SimulationResult, ThermalField2D
from lpbf_sim.solvers.pyadditive_solver import PyAdditiveSolver
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver

JobStatus = Literal["queued", "running", "completed", "failed", "cancelled"]


def _serialize_field_2d(field_2d: ThermalField2D | None) -> dict[str, Any] | None:
    if field_2d is None:
        return None
    return {
        "plane_name": field_2d.plane_name,
        "axis1_label": field_2d.axis1_label,
        "axis2_label": field_2d.axis2_label,
        "axis1_um": [round(float(v), 2) for v in field_2d.axis1_um],
        "axis2_um": [round(float(v), 2) for v in field_2d.axis2_um],
        "temperature_k": [
            [round(float(t), 1) for t in row] for row in field_2d.temperature_k.tolist()
        ],
    }


@dataclass
class AnsysJobRecord:
    """Tracks lifecycle, progress logs, and extracted FEA results for one ANSYS job."""

    job_id: str
    backend: Literal["pymapdl", "pyadditive", "pymapdl_ab"]
    case_name: str
    material_name: str
    fidelity: str
    status: JobStatus = "queued"
    progress_pct: float = 0.0
    message: str = "Queued for ANSYS solver..."
    logs: list[str] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None
    error: str | None = None
    cancel_requested: bool = False
    result_payload: dict[str, Any] | None = None

    def to_dict(self, include_result: bool = True) -> dict[str, Any]:
        elapsed = (
            (self.finished_at - self.started_at)
            if (self.started_at is not None and self.finished_at is not None)
            else (time.time() - self.started_at if self.started_at is not None else 0.0)
        )
        data: dict[str, Any] = {
            "job_id": self.job_id,
            "backend": self.backend,
            "case_name": self.case_name,
            "material": self.material_name,
            "fidelity": self.fidelity,
            "status": self.status,
            "progress_pct": round(self.progress_pct, 1),
            "message": self.message,
            "logs": self.logs[-40:],
            "elapsed_s": round(max(0.0, elapsed), 2),
            "error": self.error,
        }
        if include_result:
            data["result"] = self.result_payload
        return data


class AnsysJobManager:
    """Thread-safe async job runner keeping FastAPI responsive during live ANSYS FEA."""

    def __init__(self, work_root: Path | None = None) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, AnsysJobRecord] = {}
        self._work_root = work_root or (Path("outputs") / "ansys_jobs")

    def submit(
        self,
        config: SimulationConfig,
        backend: Literal["pymapdl", "pyadditive"] = "pymapdl",
    ) -> AnsysJobRecord:
        """Create and launch an asynchronous ANSYS FEA job in a daemon thread."""
        job_id = uuid.uuid4().hex[:10]
        material = MaterialLibrary.get(config.material)
        job_cfg = config.model_copy(deep=True)
        job_cfg.backend = backend
        if backend == "pymapdl":
            job_cfg.ansys.export_apdl_only = False
        else:
            job_cfg.additive.export_manifest_only = False

        record = AnsysJobRecord(
            job_id=job_id,
            backend=backend,
            case_name=job_cfg.name,
            material_name=material.name,
            fidelity=job_cfg.ansys.fidelity,
            logs=[f"Submitted {backend.upper()} job '{job_cfg.name}' ({material.name})."],
        )
        with self._lock:
            self._jobs[job_id] = record

        worker = threading.Thread(
            target=self._run_job,
            args=(job_id, job_cfg),
            daemon=True,
            name=f"ansys-job-{job_id}",
        )
        worker.start()
        return record

    def submit_ab_benchmark(
        self,
        config: SimulationConfig,
        baseline_strategy: str = "meander",
    ) -> AnsysJobRecord:
        """Launch a paired live ANSYS MAPDL A/B job: Standard vs. AI Adaptive."""
        job_id = uuid.uuid4().hex[:10]
        material = MaterialLibrary.get(config.material)
        base_strat = (
            baseline_strategy
            if baseline_strategy in ("meander", "island", "stripe", "raster", "contour_hatch")
            else "meander"
        )
        job_cfg = config.model_copy(deep=True)
        job_cfg.backend = "pymapdl"
        job_cfg.ansys.export_apdl_only = False
        job_cfg.scan.num_tracks = max(4, min(job_cfg.scan.num_tracks, 4))
        # Compact mesoscale multi-track patch keeps dt ~ 100-140 us for converged SOLID70 + SOLID185
        job_cfg.scan.track_length_mm = min(job_cfg.scan.track_length_mm, 0.55)
        job_cfg.domain.length_mm = min(job_cfg.domain.length_mm, 1.4)
        job_cfg.domain.width_mm = min(job_cfg.domain.width_mm, 1.1)

        record = AnsysJobRecord(
            job_id=job_id,
            backend="pymapdl_ab",
            case_name=f"{job_cfg.name}_ab_{base_strat}_vs_ai",
            material_name=material.name,
            fidelity=job_cfg.ansys.fidelity,
            logs=[
                f"Submitted live ANSYS MAPDL A/B benchmark: {base_strat} vs. ai_adaptive "
                f"({material.name}, {job_cfg.ansys.fidelity})."
            ],
        )
        with self._lock:
            self._jobs[job_id] = record

        worker = threading.Thread(
            target=self._run_ab_job,
            args=(job_id, job_cfg, base_strat),
            daemon=True,
            name=f"ansys-ab-{job_id}",
        )
        worker.start()
        return record

    def _run_ab_job(
        self,
        job_id: str,
        config: SimulationConfig,
        baseline_strategy: str,
    ) -> None:
        self._update(
            job_id,
            status="running",
            started_at=time.time(),
            progress_pct=2.0,
            message=f"Phase A/2: Launching ANSYS MAPDL for baseline '{baseline_strategy}'...",
            log=f"Phase A: Running baseline strategy '{baseline_strategy}'...",
        )
        out_root = self._work_root / job_id
        out_a = out_root / "baseline"
        out_b = out_root / "ai_adaptive"
        out_a.mkdir(parents=True, exist_ok=True)
        out_b.mkdir(parents=True, exist_ok=True)

        def on_prog_a(pct: float, msg: str) -> None:
            scaled = 2.0 + pct * 0.46
            self._update(job_id, progress_pct=scaled, message=f"[A: {baseline_strategy}] {msg}")

        def on_prog_b(pct: float, msg: str) -> None:
            scaled = 50.0 + pct * 0.48
            self._update(job_id, progress_pct=scaled, message=f"[B: ai_adaptive] {msg}")

        try:
            solver = PyMapdlSolver()
            cfg_a = config.model_copy(deep=True)
            cfg_a.name = f"{config.name}_baseline_{baseline_strategy}"
            cfg_a.scan.strategy = baseline_strategy  # type: ignore[assignment]
            res_a = solver.run(
                cfg_a,
                out_a,
                on_progress=on_prog_a,
                cancel_check=lambda: self._is_cancelled(job_id),
            )
            payload_a = self._serialize_result(res_a, cfg_a)

            peak_a = res_a.metrics.peak_temp_k if res_a.metrics else 0.0
            self._update(
                job_id,
                progress_pct=50.0,
                message="Phase B/2: Launching ANSYS MAPDL for AI Adaptive scan strategy...",
                log=f"Phase A complete (T_max={peak_a:.1f} K). Starting Phase B...",
            )

            cfg_b = config.model_copy(deep=True)
            cfg_b.name = f"{config.name}_ai_adaptive"
            cfg_b.scan.strategy = "ai_adaptive"
            res_b = solver.run(
                cfg_b,
                out_b,
                on_progress=on_prog_b,
                cancel_check=lambda: self._is_cancelled(job_id),
            )
            payload_b = self._serialize_result(res_b, cfg_b)

            base_peak = res_a.metrics.peak_temp_k if res_a.metrics else 0.0
            ai_peak = res_b.metrics.peak_temp_k if res_b.metrics else 0.0
            base_tstd = float(res_a.metadata.get("top_surface_temp_std_k", 0.0))
            ai_tstd = float(res_b.metadata.get("top_surface_temp_std_k", 0.0))
            base_pstd = float(res_a.metadata.get("step_peak_temp_std_k", 0.0))
            ai_pstd = float(res_b.metadata.get("step_peak_temp_std_k", 0.0))

            deltas: dict[str, Any] = {
                "peak_temp_delta_k": round(ai_peak - base_peak, 1),
                "temp_std_reduction_pct": (
                    round(100.0 * (base_tstd - ai_tstd) / max(base_tstd, 1e-6), 1)
                    if base_tstd > 0
                    else 0.0
                ),
                "step_peak_stability_gain_pct": (
                    round(100.0 * (base_pstd - ai_pstd) / max(base_pstd, 1e-6), 1)
                    if base_pstd > 0
                    else 0.0
                ),
                "baseline_mean_power_w": float(
                    res_a.metadata.get("mean_active_power_w", cfg_a.laser.power_w)
                ),
                "ai_mean_power_w": float(
                    res_b.metadata.get("mean_active_power_w", cfg_b.laser.power_w)
                ),
            }
            if res_a.structural_metrics and res_b.structural_metrics:
                sa = res_a.structural_metrics
                sb = res_b.structural_metrics
                deltas["baseline_von_mises_mpa"] = round(sa.max_von_mises_mpa, 1)
                deltas["ai_von_mises_mpa"] = round(sb.max_von_mises_mpa, 1)
                deltas["stress_reduction_pct"] = round(
                    100.0 * (sa.max_von_mises_mpa - sb.max_von_mises_mpa)
                    / max(sa.max_von_mises_mpa, 1e-6),
                    1,
                )
                deltas["baseline_curl_um"] = round(sa.max_upward_curl_um, 2)
                deltas["ai_curl_um"] = round(sb.max_upward_curl_um, 2)
                deltas["warpage_reduction_pct"] = round(
                    100.0 * (sa.max_upward_curl_um - sb.max_upward_curl_um)
                    / max(sa.max_upward_curl_um, 1e-6),
                    1,
                )

            ab_payload = {
                "ab_benchmark": True,
                "baseline_strategy": baseline_strategy,
                "ai_strategy": "ai_adaptive",
                "baseline": payload_a,
                "ai_adaptive": payload_b,
                "deltas": deltas,
                # Expose AI Adaptive field at top-level so 3D twin can immediately render it
                "top_surface_field": payload_b.get("top_surface_field"),
                "cross_section_field": payload_b.get("cross_section_field"),
                "transient_frames": payload_b.get("transient_frames", []),
                "metrics": payload_b.get("metrics"),
                "structural_metrics": payload_b.get("structural_metrics"),
                "porosity": payload_b.get("porosity"),
                "metadata": payload_b.get("metadata"),
                "material": payload_b.get("material"),
                "backend": "pymapdl_ab",
                "case_name": f"{config.name}_ab",
                "runtime_s": round(res_a.runtime_s + res_b.runtime_s, 2),
            }
            self._update(
                job_id,
                status="completed",
                progress_pct=100.0,
                finished_at=time.time(),
                message="Live ANSYS MAPDL A/B benchmark complete.",
                result_payload=ab_payload,
                log=(
                    f"A/B Complete: dT_peak={deltas['peak_temp_delta_k']:+.1f} K, "
                    f"Temp Std {deltas['temp_std_reduction_pct']:+.1f}%."
                ),
            )
        except Exception as exc:
            is_cancel = self._is_cancelled(job_id)
            self._update(
                job_id,
                status="cancelled" if is_cancel else "failed",
                finished_at=time.time(),
                error=None if is_cancel else str(exc),
                message="Cancelled by operator." if is_cancel else f"ANSYS A/B job failed: {exc}",
                log=f"ERROR: {exc}",
            )

    def _update(self, job_id: str, **kwargs: Any) -> None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if rec is None:
                return
            log_line = kwargs.pop("log", None)
            for k, v in kwargs.items():
                setattr(rec, k, v)
            if log_line:
                rec.logs.append(str(log_line))

    def _is_cancelled(self, job_id: str) -> bool:
        with self._lock:
            rec = self._jobs.get(job_id)
            return bool(rec and rec.cancel_requested)

    def _serialize_result(
        self, result: SimulationResult, config: SimulationConfig
    ) -> dict[str, Any]:
        material = MaterialLibrary.get(config.material)
        norm_h = result.metadata.get("normalized_enthalpy")
        porosity = predict_porosity(
            result.metrics,
            config,
            normalized_enthalpy=float(norm_h) if isinstance(norm_h, (int, float)) else None,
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
            "runtime_s": round(result.runtime_s, 3),
            "metrics": result.metrics.to_dict() if result.metrics else None,
            "structural_metrics": (
                result.structural_metrics.to_dict() if result.structural_metrics else None
            ),
            "porosity": porosity.to_dict() if porosity else None,
            "metadata": result.metadata,
            "top_surface_field": _serialize_field_2d(result.top_surface_field),
            "cross_section_field": _serialize_field_2d(result.cross_section_field),
            "transient_frames": [
                {
                    "step_index": f.step_index,
                    "time_ms": f.time_ms,
                    "laser_x_um": f.laser_x_um,
                    "laser_y_um": f.laser_y_um,
                    "laser_on": f.laser_on,
                    "peak_temp_k": f.peak_temp_k,
                    "top_surface_field": _serialize_field_2d(f.top_surface_field),
                }
                for f in result.transient_frames
            ],
            "generated_files": [str(p) for p in result.generated_files],
        }

    def _run_job(self, job_id: str, config: SimulationConfig) -> None:
        self._update(
            job_id,
            status="running",
            started_at=time.time(),
            progress_pct=2.0,
            message=f"Starting live {config.backend.upper()} session...",
            log=f"Launching {config.backend.upper()} solver...",
        )
        out_dir = self._work_root / job_id
        out_dir.mkdir(parents=True, exist_ok=True)

        def on_progress(pct: float, msg: str) -> None:
            self._update(job_id, progress_pct=pct, message=msg, log=f"[{pct:4.0f}%] {msg}")

        try:
            if config.backend == "pymapdl":
                solver = PyMapdlSolver()
                result = solver.run(
                    config,
                    out_dir,
                    on_progress=on_progress,
                    cancel_check=lambda: self._is_cancelled(job_id),
                )
            else:
                on_progress(5.0, "Initializing local ANSYS Additive Science engine...")
                solver_add = PyAdditiveSolver()
                result = solver_add.run(
                    config,
                    out_dir,
                    on_progress=on_progress,
                    cancel_check=lambda: self._is_cancelled(job_id),
                )
                on_progress(100.0, "ANSYS Additive simulation complete.")

            payload = self._serialize_result(result, config)
            self._update(
                job_id,
                status="completed",
                progress_pct=100.0,
                finished_at=time.time(),
                message="ANSYS FEA solve completed successfully.",
                result_payload=payload,
                log="FEA nodal temperature field extracted and ready for 3D visualization.",
            )
        except Exception as exc:
            is_cancel = self._is_cancelled(job_id)
            self._update(
                job_id,
                status="cancelled" if is_cancel else "failed",
                finished_at=time.time(),
                error=None if is_cancel else str(exc),
                message="Cancelled by operator." if is_cancel else f"ANSYS job failed: {exc}",
                log=f"ERROR: {exc}",
            )

    def get(self, job_id: str) -> AnsysJobRecord | None:
        with self._lock:
            return self._jobs.get(job_id)

    def list_jobs(self) -> list[AnsysJobRecord]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda r: r.created_at, reverse=True)[:20]

    def cancel(self, job_id: str) -> bool:
        with self._lock:
            rec = self._jobs.get(job_id)
            if rec is None:
                return False
            rec.cancel_requested = True
            rec.logs.append("Cancellation requested by operator...")
            return True
