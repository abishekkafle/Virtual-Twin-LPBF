"""Unit and API tests for Binary/ASCII STL parsing, overhang detection, and 2D/3D slicing."""

from __future__ import annotations

from fastapi.testclient import TestClient

from lpbf_sim.api import app
from lpbf_sim.config import SimulationConfig
from lpbf_sim.scan_path import generate_part_experiment
from lpbf_sim.stl_slicer import (
    STL_REGISTRY,
    build_sample_aerospace_bracket_stl,
    load_stl_mesh,
    slice_stl_mesh,
)

client = TestClient(app)


def _ascii_cube_stl(size: float = 10.0) -> bytes:
    """Create a valid watertight ASCII STL cube of side `size` mm."""
    s = size
    verts = [
        (0, 0, 0), (s, 0, 0), (s, s, 0), (0, s, 0),
        (0, 0, s), (s, 0, s), (s, s, s), (0, s, s),
    ]
    faces = [
        (0, 2, 1), (0, 3, 2),
        (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4),
        (2, 3, 7), (2, 7, 6),
        (0, 4, 7), (0, 7, 3),
        (1, 2, 6), (1, 6, 5),
    ]
    lines = ["solid test_cube"]
    for a, b, c in faces:
        lines.append("  facet normal 0 0 0")
        lines.append("    outer loop")
        for idx in (a, b, c):
            vx, vy, vz = verts[idx]
            lines.append(f"      vertex {vx} {vy} {vz}")
        lines.append("    endloop")
        lines.append("  endfacet")
    lines.append("endsolid test_cube")
    return "\n".join(lines).encode("utf-8")


def test_parse_ascii_stl_cube_volume_and_slices() -> None:
    rec = load_stl_mesh(_ascii_cube_stl(12.0), filename="ascii_cube.stl")
    assert rec.triangle_count == 12
    assert abs(rec.size_x_mm - 12.0) < 1e-3
    assert abs(rec.size_y_mm - 12.0) < 1e-3
    assert abs(rec.size_z_mm - 12.0) < 1e-3
    assert abs(rec.volume_mm3 - 1728.0) < 1e-1
    assert rec.overhang_area_pct == 0.0
    assert rec.fits_50 and rec.fits_70 and rec.fits_100

    slices = slice_stl_mesh(rec, num_layers=6, center_xy_mm=(10.0, 10.0))
    assert len(slices) == 6
    assert all(len(s.contour_loops) == 1 for s in slices)


def test_binary_sample_bracket_detects_overhangs_and_hollow_bore() -> None:
    raw = build_sample_aerospace_bracket_stl()
    rec = load_stl_mesh(raw, filename="aerospace_bracket.stl")
    assert rec.triangle_count > 100
    assert rec.overhang_area_mm2 > 20.0
    assert rec.overhang_area_pct > 2.0
    assert rec.fits_50

    STL_REGISTRY.add(rec)
    cfg = SimulationConfig(
        material="Ti-6Al-4V",
        laser={"power_w": 180.0, "scan_speed_mm_s": 900.0},
        scan={
            "part_geometry": "custom_stl",
            "custom_stl_id": rec.stl_id,
            "strategy": "ai_adaptive",
            "num_layers": 14,
        },
    )
    exp = generate_part_experiment(cfg)
    assert exp["part"]["id"] == "custom_stl"
    assert exp["part"]["stl_summary"]["stl_id"] == rec.stl_id
    # Upper bearing boss layers must have 2 loops (outer cylinder + inner bore hole!)
    top_layer = exp["layers"][-1]
    assert len(top_layer["contour_loops"]) == 2
    # AI Adaptive strategy must detect downskin overhang vectors on the spanning flange
    assert exp["ai_summary"]["overhang_vector_count"] > 0


def test_oversized_stl_auto_fits_into_mlab_module() -> None:
    rec = load_stl_mesh(_ascii_cube_stl(200.0), filename="huge.stl", auto_fit_module="50x50x80")
    assert rec.scale_applied < 1.0
    assert rec.fits_50
    assert rec.size_x_mm <= 50.0


def test_stl_upload_sample_mesh_and_simulate_api_roundtrip() -> None:
    # 1) Upload ASCII STL via raw bytes
    up_resp = client.post(
        "/api/stl/upload?filename=lab_coupon.stl&auto_fit_module=100x100x100",
        content=_ascii_cube_stl(15.0),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert up_resp.status_code == 200
    up_data = up_resp.json()
    assert up_data["triangle_count"] == 12
    assert up_data["footprint_x_mm"] == 15.0

    # 2) Load built-in sample bracket
    samp_resp = client.post("/api/stl/sample?auto_fit_module=100x100x100")
    assert samp_resp.status_code == 200
    stl_id = samp_resp.json()["stl_id"]

    # 3) Fetch 3D mesh positions + overhang triangle flags
    mesh_resp = client.get(f"/api/stl/{stl_id}/mesh")
    assert mesh_resp.status_code == 200
    mesh_data = mesh_resp.json()
    assert mesh_data["triangle_count_rendered"] > 100
    assert len(mesh_data["positions_mm"]) == mesh_data["triangle_count_rendered"] * 9
    assert sum(mesh_data["overhang_flags"]) > 0

    # 4) Simulate with custom_stl + ai_adaptive
    sim_resp = client.post(
        "/api/simulate",
        json={
            "material": "Ti-6Al-4V",
            "backend": "analytical",
            "scan": {
                "part_geometry": "custom_stl",
                "custom_stl_id": stl_id,
                "strategy": "ai_adaptive",
                "num_layers": 12,
            },
        },
    )
    assert sim_resp.status_code == 200
    sim_data = sim_resp.json()
    assert sim_data["experiment"]["part"]["id"] == "custom_stl"
    assert sim_data["experiment"]["total_vectors"] > 40
    assert sim_data["experiment"]["ai_summary"]["overhang_vector_count"] > 0


def test_invalid_stl_returns_400() -> None:
    resp = client.post(
        "/api/stl/upload?filename=corrupt.stl",
        content=b"not an stl file",
        headers={"Content-Type": "application/octet-stream"},
    )
    assert resp.status_code == 400
