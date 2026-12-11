"""Tests for complete LPBF benchmark part slicing and multi-strategy experiment generation."""

from __future__ import annotations

from fastapi.testclient import TestClient

from lpbf_sim.api import create_app
from lpbf_sim.config import SimulationConfig
from lpbf_sim.scan_path import generate_part_experiment

client = TestClient(create_app())


def test_concept_laser_island_strategy_generates_contours_and_islands() -> None:
    cfg = SimulationConfig(
        name="island_cube",
        scan={
            "part_geometry": "density_cube",
            "strategy": "island",
            "include_contour": True,
            "num_layers": 6,
            "layer_rotation_deg": 67.0,
        },
    )
    exp = generate_part_experiment(cfg)
    assert exp["part"]["id"] == "density_cube"
    assert exp["num_layers"] == 6
    assert exp["total_islands"] >= 12
    assert exp["total_vectors"] > 40

    layer0 = exp["layers"][0]
    types = {v["vector_type"] for v in layer0["vectors"]}
    assert "contour" in types
    assert "infill" in types
    assert exp["layers"][1]["rotation_deg"] == 67.0


def test_overhang_bridge_has_two_pillars_below_and_one_span_above() -> None:
    cfg = SimulationConfig(
        name="bridge_exp",
        scan={
            "part_geometry": "overhang_bridge",
            "strategy": "meander",
            "num_layers": 10,
        },
    )
    exp = generate_part_experiment(cfg)
    # Bottom layer has 2 separate pillar loops; top bridge deck has 1 unified loop
    assert len(exp["layers"][0]["contour_loops"]) == 2
    assert len(exp["layers"][-1]["contour_loops"]) == 1


def test_api_parts_and_simulate_return_complete_experiment() -> None:
    r_parts = client.get("/api/parts")
    assert r_parts.status_code == 200
    part_ids = {p["id"] for p in r_parts.json()}
    assert {"density_cube", "tensile_bar", "overhang_bridge", "hollow_cylinder"} <= part_ids

    r_sim = client.post(
        "/api/simulate",
        json={
            "name": "tensile_island",
            "backend": "analytical",
            "material": "Ti-6Al-4V",
            "scan": {
                "part_geometry": "tensile_bar",
                "strategy": "island",
                "num_layers": 6,
            },
        },
    )
    assert r_sim.status_code == 200
    body = r_sim.json()
    exp = body["experiment"]
    assert exp["part"]["id"] == "tensile_bar"
    assert len(exp["layers"]) == 6
    assert exp["predicted_relative_density_pct"] is not None
    assert exp["estimated_total_build_time_min"] > 0
