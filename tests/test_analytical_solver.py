"""Physics sanity tests for the pure-Python Eagar-Tsai analytical solver."""

from __future__ import annotations

from pathlib import Path

from lpbf_sim.config import SimulationConfig
from lpbf_sim.results import MeltPoolRegime
from lpbf_sim.solvers.analytical import AnalyticalEagarTsaiSolver


def test_ti64_nominal_melt_pool_physical_bounds(tmp_path: Path) -> None:
    cfg = SimulationConfig(
        name="ti64_test",
        material="Ti-6Al-4V",
        laser={"power_w": 200.0, "scan_speed_mm_s": 800.0, "beam_diameter_um": 80.0},
        process={"layer_thickness_um": 30.0, "hatch_spacing_um": 90.0},
    )
    solver = AnalyticalEagarTsaiSolver(n_quad=120, xy_grid=(81, 61), yz_grid=(61, 41))
    result = solver.run(cfg, tmp_path)

    assert result.metrics is not None
    m = result.metrics
    # Realistic Ti-6Al-4V LPBF melt-pool bounds at 200 W, 800 mm/s
    assert 60.0 < m.width_um < 260.0
    assert 25.0 < m.depth_um < 180.0
    assert m.length_um > m.width_um
    assert m.peak_temp_k > 1928.0
    assert m.cooling_rate_k_s > 1e4
    assert result.top_surface_field is not None
    assert result.cross_section_field is not None


def test_higher_power_increases_melt_pool_size(tmp_path: Path) -> None:
    solver = AnalyticalEagarTsaiSolver(n_quad=100, xy_grid=(71, 51), yz_grid=(51, 35))
    low_cfg = SimulationConfig(
        name="low_p",
        material="SS316L",
        laser={"power_w": 120.0, "scan_speed_mm_s": 900.0},
    )
    high_cfg = SimulationConfig(
        name="high_p",
        material="SS316L",
        laser={"power_w": 300.0, "scan_speed_mm_s": 900.0},
    )
    res_low = solver.run(low_cfg, tmp_path / "low")
    res_high = solver.run(high_cfg, tmp_path / "high")

    assert res_low.metrics is not None and res_high.metrics is not None
    assert res_high.metrics.width_um > res_low.metrics.width_um
    assert res_high.metrics.depth_um > res_low.metrics.depth_um
    assert res_high.metrics.peak_temp_k > res_low.metrics.peak_temp_k


def test_very_low_power_triggers_no_melting(tmp_path: Path) -> None:
    solver = AnalyticalEagarTsaiSolver(n_quad=80, xy_grid=(61, 41), yz_grid=(41, 31))
    cfg = SimulationConfig(
        name="no_melt",
        material="Ti-6Al-4V",
        laser={"power_w": 10.0, "scan_speed_mm_s": 2000.0},
    )
    res = solver.run(cfg, tmp_path)
    assert res.metrics is not None
    assert res.metrics.regime == MeltPoolRegime.NO_MELTING
    assert res.metrics.width_um == 0.0
    assert res.metrics.depth_um == 0.0
