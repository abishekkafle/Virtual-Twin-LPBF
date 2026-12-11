"""Tests for the FastAPI REST backend powering the LPBF Simulation Studio web app."""

from __future__ import annotations

from fastapi.testclient import TestClient

from lpbf_sim.api import create_app

client = TestClient(create_app())


def test_health_environment_materials_and_presets() -> None:
    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    r_env = client.get("/api/environment")
    assert r_env.status_code == 200
    assert "python_version" in r_env.json()

    r_mats = client.get("/api/materials")
    assert r_mats.status_code == 200
    names = [m["name"] for m in r_mats.json()]
    assert "Ti-6Al-4V" in names
    assert "IN718" in names

    r_presets = client.get("/api/presets")
    assert r_presets.status_code == 200
    assert len(r_presets.json()) >= 2

    # If the React production bundle has been built, root should serve index.html
    from lpbf_sim.api import FRONTEND_DIST

    if (FRONTEND_DIST / "index.html").exists():
        r_root = client.get("/")
        assert r_root.status_code == 200
        assert "Concept Laser Mlab 200R" in r_root.text


def test_simulate_endpoint_returns_fields_scan_path_and_apdl() -> None:
    resp = client.post(
        "/api/simulate",
        json={
            "name": "api_ti64",
            "backend": "analytical",
            "material": "Ti-6Al-4V",
            "laser": {"power_w": 200.0, "scan_speed_mm_s": 800.0},
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["metrics"]["width_um"] > 60.0
    assert data["metrics"]["depth_um"] > 25.0
    assert data["top_surface_field"] is not None
    assert data["cross_section_field"] is not None
    assert len(data["scan_path"]["segments"]) >= 1
    assert "ET,1,SOLID70" in data["apdl_macro"]


def test_doe_and_export_apdl_endpoints() -> None:
    r_doe = client.post(
        "/api/doe",
        json={
            "name": "api_mini_doe",
            "power_min_w": 150.0,
            "power_max_w": 250.0,
            "power_steps": 2,
            "speed_min_mm_s": 600.0,
            "speed_max_mm_s": 1000.0,
            "speed_steps": 2,
        },
    )
    assert r_doe.status_code == 200
    doe_body = r_doe.json()
    assert doe_body["total_runs"] == 4
    assert len(doe_body["rows"]) == 4

    r_apdl = client.post(
        "/api/export-apdl",
        json={"name": "deck_api", "backend": "pymapdl", "material": "IN718"},
    )
    assert r_apdl.status_code == 200
    apdl_body = r_apdl.json()
    assert apdl_body["filename"] == "deck_api_mapdl.mac"
    assert apdl_body["line_count"] > 40
    assert "time_s,x_m,y_m,z_m" in apdl_body["scan_path_csv"]


def test_parse_yaml_drag_drop_endpoint() -> None:
    resp = client.post(
        "/api/parse-yaml",
        json={
            "yaml_text": (
                "name: dropped_case\n"
                "material: SS316L\n"
                "laser:\n"
                "  power_w: 175.0\n"
                "  scan_speed_mm_s: 850.0\n"
            )
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["name"] == "dropped_case"
    assert body["material"] == "SS316L"
    assert body["laser"]["power_w"] == 175.0
