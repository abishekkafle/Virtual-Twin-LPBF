"""Tests for async background ANSYS FEA job manager and REST endpoints (CI-safe mocked)."""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from lpbf_sim.api import create_app
from lpbf_sim.config import SimulationConfig
from lpbf_sim.results import (
    MeltPoolMetrics,
    MeltPoolRegime,
    SimulationResult,
    ThermalField2D,
    TransientThermalFrame,
)
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver


def test_async_ansys_job_lifecycle_via_api(monkeypatch, tmp_path: Path) -> None:
    """Verify POST /api/ansys/jobs -> polling GET /api/ansys/jobs/{id} returns FEA fields."""

    def _fake_run(
        self: PyMapdlSolver,
        config: SimulationConfig,
        output_dir: Path,
        on_progress=None,
        cancel_check=None,
    ) -> SimulationResult:
        if on_progress:
            on_progress(50.0, "Solving mocked ANSYS MAPDL step...")
        gx = np.linspace(0.0, 1000.0, 16)
        gy = np.linspace(0.0, 600.0, 12)
        temps = np.full((16, 12), 400.0)
        temps[6:10, 4:8] = 2400.0
        top_field = ThermalField2D(
            axis1_um=gx,
            axis2_um=gy,
            temperature_k=temps,
            axis1_label="X (µm)",
            axis2_label="Y (µm)",
            plane_name="ANSYS MAPDL — XY Top Surface",
        )
        return SimulationResult(
            case_name=config.name,
            backend="pymapdl",
            material_name="Ti-6Al-4V",
            metrics=MeltPoolMetrics(
                width_um=112.0,
                depth_um=54.0,
                length_um=320.0,
                peak_temp_k=2400.0,
                cooling_rate_k_s=2.4e6,
                thermal_gradient_k_m=2.7e6,
                volumetric_energy_density_j_mm3=80.0,
                linear_energy_density_j_mm=0.2,
                regime=MeltPoolRegime.CONDUCTION,
            ),
            top_surface_field=top_field,
            transient_frames=[
                TransientThermalFrame(
                    step_index=1,
                    time_ms=0.25,
                    laser_x_um=500.0,
                    laser_y_um=300.0,
                    laser_on=True,
                    peak_temp_k=2400.0,
                    top_surface_field=top_field,
                )
            ],
            metadata={"ansys_version": "23.1", "node_count": 4096},
            runtime_s=0.12,
        )

    monkeypatch.setattr(PyMapdlSolver, "run", _fake_run)
    app = create_app()
    client = TestClient(app)

    submit = client.post(
        "/api/ansys/jobs",
        json={
            "backend": "pymapdl",
            "config": {"name": "ci_fea_test", "material": "Ti-6Al-4V"},
        },
    )
    assert submit.status_code == 200
    job_id = submit.json()["job_id"]

    # Poll briefly until background thread completes
    status_body = {}
    for _ in range(40):
        resp = client.get(f"/api/ansys/jobs/{job_id}")
        assert resp.status_code == 200
        status_body = resp.json()
        if status_body["status"] == "completed":
            break
        time.sleep(0.05)

    assert status_body["status"] == "completed"
    assert status_body["result"]["metrics"]["width_um"] == 112.0
    assert status_body["result"]["top_surface_field"] is not None
    assert len(status_body["result"]["transient_frames"]) == 1
    assert status_body["result"]["transient_frames"][0]["time_ms"] == 0.25
    assert status_body["result"]["metadata"]["ansys_version"] == "23.1"

    # List endpoint should contain our completed job
    listed = client.get("/api/ansys/jobs")
    assert listed.status_code == 200
    assert any(j["job_id"] == job_id for j in listed.json())
