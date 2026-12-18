"""Unit tests for the Physics-Informed AI Adaptive Scan Strategy and GP Bayesian Optimizer."""

from __future__ import annotations

from fastapi.testclient import TestClient

from lpbf_sim.ai_optimizer import run_bayesian_process_optimization
from lpbf_sim.ai_scanner import optimize_thermal_sequence, run_fast_ab_comparison
from lpbf_sim.api import app
from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.scan_path import generate_part_experiment, generate_scan_path
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver

client = TestClient(app)


def test_ai_adaptive_detects_overhang_bridge_and_modulates_power() -> None:
    cfg = SimulationConfig(
        material="Ti-6Al-4V",
        laser={"power_w": 180.0, "scan_speed_mm_s": 900.0},
        scan={
            "part_geometry": "overhang_bridge",
            "strategy": "ai_adaptive",
            "num_layers": 8,
            "island_size_mm": 4.0,
        },
    )
    exp = generate_part_experiment(cfg)
    assert exp["strategy"] == "ai_adaptive"
    summary = exp["ai_summary"]
    assert summary is not None
    assert summary["enabled"] is True
    assert summary["overhang_vector_count"] > 0
    assert summary["min_power_w"] < cfg.laser.power_w
    assert summary["mean_power_w"] < cfg.laser.power_w
    assert summary["hotspot_reduction_pct"] >= 0.0

    # Upper bridge span layers (z_fraction >= 0.62) must contain overhang-attenuated vectors
    upper_overhangs = [
        v
        for layer in exp["layers"]
        if layer["z_fraction"] >= 0.62
        for v in layer["vectors"]
        if v.get("zone") == "overhang"
    ]
    assert len(upper_overhangs) > 0
    assert all(v["power_factor"] < 0.90 for v in upper_overhangs)


def test_thermal_superposition_sequence_reduces_peak_preheat() -> None:
    # 3x3 island grid spaced 3 mm apart
    centers = [(ix * 3.0, iy * 3.0) for iy in range(3) for ix in range(3)]
    order, preheats, stats = optimize_thermal_sequence(
        centers_xy_mm=centers,
        thermal_diffusivity_mm2_s=4.2,
        nominal_dt_s=0.012,
    )
    assert sorted(order) == list(range(len(centers)))
    assert len(preheats) == len(centers)
    assert stats.ai_peak_preheat_k <= stats.baseline_peak_preheat_k
    assert stats.hotspot_reduction_pct > 0.0


def test_ai_adaptive_mesoscale_apdl_encodes_modulated_step_power() -> None:
    cfg = SimulationConfig(
        name="ai_apdl_check",
        material="Ti-6Al-4V",
        laser={"power_w": 180.0, "scan_speed_mm_s": 900.0},
        scan={
            "part_geometry": "overhang_bridge",
            "strategy": "ai_adaptive",
            "num_tracks": 4,
            "num_layers": 1,
        },
        ansys={"export_apdl_only": True},
    )
    scan_path = generate_scan_path(cfg)
    active_powers = sorted({round(s.power_w, 2) for s in scan_path.active_segments})
    assert len(active_powers) >= 2
    assert active_powers[0] < cfg.laser.power_w

    mat = MaterialLibrary.get(cfg.material)
    apdl_text = PyMapdlSolver().build_apdl_macro(cfg, mat, scan_path)
    # Distinct Q_VOL prefactors must appear across steps due to per-segment power modulation
    q_lines = {line.strip() for line in apdl_text.splitlines() if "Q_VOL =" in line}
    assert len(q_lines) >= 3


def test_bayesian_process_optimizer_finds_dense_mlab_recipe() -> None:
    cfg = SimulationConfig(
        material="Ti-6Al-4V",
        laser={"power_w": 90.0, "scan_speed_mm_s": 1400.0},  # intentionally poor LoF starting point
        process={"layer_thickness_um": 25.0, "hatch_spacing_um": 95.0},
    )
    res = run_bayesian_process_optimization(
        base_config=cfg,
        objective="balanced_density",
        n_init=5,
        n_iter=6,
        seed=7,
    )
    assert res["total_evaluations"] == 11
    assert len(res["iterations"]) == 11
    best = res["best_recipe"]
    assert 70.0 <= best["power_w"] <= 200.0
    assert best["relative_density_pct"] >= 99.0
    assert best["score"] >= res["baseline"]["score"]
    # Running max curve must be monotonically non-decreasing
    best_curve = [it["best_score_so_far"] for it in res["iterations"]]
    assert all(best_curve[i] <= best_curve[i + 1] for i in range(len(best_curve) - 1))


def test_ai_api_endpoints_optimize_and_ab_compare() -> None:
    base_payload = {
        "material": "Ti-6Al-4V",
        "laser": {"power_w": 180.0, "scan_speed_mm_s": 900.0},
        "scan": {"part_geometry": "overhang_bridge", "strategy": "island", "num_layers": 6},
    }
    ab_resp = client.post(
        "/api/ai/ab-compare",
        json={"config": base_payload, "baseline_strategy": "meander"},
    )
    assert ab_resp.status_code == 200
    ab_data = ab_resp.json()
    assert ab_data["ai_adaptive"]["overhang_vector_count"] > 0
    assert ab_data["improvements"]["hotspot_reduction_pct"] >= 0.0

    opt_resp = client.post(
        "/api/ai/optimize",
        json={
            "config": base_payload,
            "objective": "max_productivity",
            "n_init": 4,
            "n_iter": 4,
        },
    )
    assert opt_resp.status_code == 200
    opt_data = opt_resp.json()
    assert opt_data["total_evaluations"] == 8
    assert opt_data["best_recipe"]["relative_density_pct"] >= 98.5


def test_fast_ab_comparison_function_direct() -> None:
    cfg = SimulationConfig(
        material="IN718",
        laser={"power_w": 175.0, "scan_speed_mm_s": 850.0},
        scan={"part_geometry": "density_cube", "num_layers": 4},
    )
    res = run_fast_ab_comparison(cfg, baseline_strategy="island")
    assert res["baseline_strategy"] == "island"
    assert res["ai_adaptive"]["mean_power_w"] <= res["baseline"]["mean_power_w"]
