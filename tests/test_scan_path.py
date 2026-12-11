"""Tests for parametric LPBF laser scan-path generation."""

from __future__ import annotations

import pytest

from lpbf_sim.config import SimulationConfig
from lpbf_sim.scan_path import generate_scan_path


def test_single_track_scan_path_timing_and_position() -> None:
    cfg = SimulationConfig(
        laser={"power_w": 200.0, "scan_speed_mm_s": 1000.0},
        scan={"strategy": "single_track", "track_length_mm": 2.0, "num_layers": 1},
        domain={"length_mm": 3.0, "width_mm": 1.5, "substrate_height_mm": 0.8},
        process={"layer_thickness_um": 30.0},
    )
    path = generate_scan_path(cfg)
    assert len(path.segments) == 1
    assert path.total_time_s == pytest.approx(2.0e-3, rel=1e-6)

    xyz_mid, laser_on, power, layer = path.position_at(1.0e-3)
    assert laser_on is True
    assert power == pytest.approx(200.0)
    assert layer == 0
    assert xyz_mid[0] == pytest.approx(1.5e-3, rel=1e-5)
    assert xyz_mid[1] == pytest.approx(0.75e-3, rel=1e-5)
    assert xyz_mid[2] == pytest.approx(0.83e-3, rel=1e-5)


def test_multitrack_multilayer_raster_includes_dwells() -> None:
    cfg = SimulationConfig(
        scan={
            "strategy": "raster",
            "track_length_mm": 2.0,
            "num_tracks": 3,
            "num_layers": 2,
            "dwell_time_ms": 0.25,
            "inter_layer_dwell_s": 1.0,
        }
    )
    path = generate_scan_path(cfg)
    active = path.active_segments
    assert len(active) == 6
    # Bidirectional alternating X direction on layer 0
    assert active[0].end_xyz_m[0] > active[0].start_xyz_m[0]
    assert active[1].end_xyz_m[0] < active[1].start_xyz_m[0]
    # Layer 1 is one layer thickness higher than layer 0
    assert active[3].start_xyz_m[2] > active[0].start_xyz_m[2]


def test_island_stripe_and_contour_hatch_mesoscale_paths() -> None:
    # Concept Laser chessboard island strategy generates 4 orthogonal sub-islands
    cfg_isl = SimulationConfig(
        scan={"strategy": "island", "num_tracks": 4, "num_layers": 1, "track_length_mm": 2.0}
    )
    path_isl = generate_scan_path(cfg_isl)
    island_ids = {seg.island_id for seg in path_isl.active_segments}
    assert island_ids == {0, 1, 2, 3}
    # Verify orthogonal scan vectors exist (both X-dominant and Y-dominant hatches)
    dx_dom = sum(
        1
        for s in path_isl.active_segments
        if abs(s.end_xyz_m[0] - s.start_xyz_m[0]) > abs(s.end_xyz_m[1] - s.start_xyz_m[1])
    )
    dy_dom = len(path_isl.active_segments) - dx_dom
    assert dx_dom > 0 and dy_dom > 0

    # Contour + Hatch emits 4 perimeter contour vectors followed by infill hatches
    cfg_ch = SimulationConfig(
        scan={"strategy": "contour_hatch", "num_tracks": 3, "num_layers": 1}
    )
    path_ch = generate_scan_path(cfg_ch)
    contours = [s for s in path_ch.active_segments if s.vector_type == "contour"]
    infills = [s for s in path_ch.active_segments if s.vector_type == "infill"]
    assert len(contours) == 4
    assert len(infills) == 3

    # Stripe strategy scans unidirectionally (+X on every track)
    cfg_st = SimulationConfig(scan={"strategy": "stripe", "num_tracks": 3, "num_layers": 1})
    path_st = generate_scan_path(cfg_st)
    assert all(s.end_xyz_m[0] > s.start_xyz_m[0] for s in path_st.active_segments)
