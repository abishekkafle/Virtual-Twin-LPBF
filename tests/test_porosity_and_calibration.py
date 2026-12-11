"""Tests for Tang et al. mechanistic porosity model and lab absorptivity calibration."""

from __future__ import annotations

from fastapi.testclient import TestClient

from lpbf_sim.api import create_app
from lpbf_sim.config import SimulationConfig
from lpbf_sim.porosity import calibrate_absorptivity, predict_porosity
from lpbf_sim.results import MeltPoolMetrics, MeltPoolRegime


def _make_metrics(
    width_um: float,
    depth_um: float,
    length_um: float,
    regime: MeltPoolRegime,
) -> MeltPoolMetrics:
    return MeltPoolMetrics(
        width_um=width_um,
        depth_um=depth_um,
        length_um=length_um,
        peak_temp_k=2800.0,
        cooling_rate_k_s=5e6,
        thermal_gradient_k_m=6e6,
        volumetric_energy_density_j_mm3=75.0,
        linear_energy_density_j_mm=0.2,
        regime=regime,
    )


def test_tang_porosity_criterion_across_regimes() -> None:
    cfg = SimulationConfig(
        process={"layer_thickness_um": 30.0, "hatch_spacing_um": 85.0, "powder_porosity": 0.45}
    )

    # Optimal conduction overlap: (85/120)^2 + (30/65)^2 = 0.502 + 0.213 = 0.715 <= 1.0
    dense = predict_porosity(_make_metrics(120.0, 65.0, 260.0, MeltPoolRegime.CONDUCTION), cfg)
    assert dense is not None
    assert dense.tang_lof_index < 1.0
    assert dense.lof_porosity_pct == 0.0
    assert dense.relative_density_pct > 99.5
    assert dense.dominant_defect == "none"

    # Severe lack of fusion: narrow & shallow track fails Tang overlap criterion
    lof = predict_porosity(_make_metrics(65.0, 24.0, 160.0, MeltPoolRegime.LACK_OF_FUSION), cfg)
    assert lof is not None
    assert lof.tang_lof_index > 2.0
    assert lof.lof_porosity_pct > 5.0
    assert lof.dominant_defect == "lack_of_fusion"
    assert lof.relative_density_pct < dense.relative_density_pct

    # Deep keyhole instability: D/W = 1.4, normalized enthalpy = 14.0
    kh = predict_porosity(
        _make_metrics(110.0, 154.0, 260.0, MeltPoolRegime.KEYHOLING),
        cfg,
        normalized_enthalpy=14.0,
    )
    assert kh is not None
    assert kh.keyhole_porosity_pct > 2.0
    assert kh.dominant_defect == "keyhole"
    assert kh.relative_density_pct < dense.relative_density_pct


def test_absorptivity_calibration_and_rest_endpoint() -> None:
    cfg = SimulationConfig(
        material="Ti-6Al-4V",
        laser={
            "power_w": 180.0,
            "scan_speed_mm_s": 900.0,
            "beam_diameter_um": 75.0,
            "absorptivity": 0.30,
        },
    )
    cal = calibrate_absorptivity(cfg, measured_width_um=118.0, measured_depth_um=58.0)
    assert cal["fitted_absorptivity"] > cfg.laser.absorptivity
    assert cal["rmse_pct"] < 15.0

    client = TestClient(create_app())
    resp = client.post(
        "/api/calibrate",
        json={
            "config": cfg.model_dump(mode="json"),
            "measured_width_um": 118.0,
            "measured_depth_um": 58.0,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert 0.12 <= body["fitted_absorptivity"] <= 0.85

    sim_resp = client.post("/api/simulate", json=cfg.model_dump(mode="json"))
    assert sim_resp.status_code == 200
    sim_body = sim_resp.json()
    assert sim_body["porosity"] is not None
    assert "tang_lof_index" in sim_body["porosity"]
