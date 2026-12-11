"""Tests for YAML configuration validation and LPBF material database."""

from __future__ import annotations

from pathlib import Path

import pytest

from lpbf_sim.config import SimulationConfig, load_doe_config, load_simulation_config
from lpbf_sim.materials import MaterialLibrary

REPO_ROOT = Path(__file__).resolve().parents[1]


def test_load_bundled_yaml_configs() -> None:
    cfg1 = load_simulation_config(REPO_ROOT / "configs" / "ti64_single_track.yaml")
    assert cfg1.material == "Ti-6Al-4V"
    assert cfg1.backend == "analytical"
    assert cfg1.volumetric_energy_density_j_mm3 == pytest.approx(
        200.0 / (800.0 * 0.09 * 0.03), rel=1e-6
    )

    cfg2 = load_simulation_config(REPO_ROOT / "configs" / "in718_multitrack_hatch.yaml")
    assert cfg2.backend == "pymapdl"
    assert cfg2.scan.num_tracks == 3
    assert cfg2.scan.num_layers == 2

    cfg3 = load_simulation_config(REPO_ROOT / "configs" / "additive_single_bead.yaml")
    assert cfg3.backend == "pyadditive"
    assert cfg3.additive.simulation_type == "single_bead"

    doe = load_doe_config(REPO_ROOT / "configs" / "ss316l_doe_sweep.yaml")
    assert len(doe.sweep.power_w) == 6
    assert len(doe.sweep.scan_speed_mm_s) == 6


def test_invalid_laser_parameters_rejected() -> None:
    with pytest.raises(ValueError):
        SimulationConfig(laser={"power_w": -10.0})
    with pytest.raises(ValueError):
        SimulationConfig(laser={"absorptivity": 1.5})


def test_material_library_aliases_and_tables() -> None:
    ti64 = MaterialLibrary.get("ti64")
    assert ti64.name == "Ti-6Al-4V"
    assert ti64.ansys_additive_name == "Ti64"
    assert ti64.conductivity(298.0) < ti64.conductivity(1800.0)
    assert ti64.powder_conductivity(500.0) < 0.2 * ti64.conductivity(500.0)

    eff_cp = ti64.effective_specific_heat_table()
    # Latent heat peak near melting temperature should exceed nominal liquid cp
    max_cp = max(val for _, val in eff_cp)
    assert max_cp > 2000.0

    # Marangoni liquid k scaling & Langmuir evaporative surface HTC table
    k_marangoni = ti64.marangoni_conductivity_table(use_marangoni=True)
    assert k_marangoni[-1][1] > 2.0 * ti64.conductivity(2500.0)
    assert ti64.evaporative_heat_flux(1500.0) == 0.0
    assert ti64.evaporative_heat_flux(ti64.boiling_temp_k) > 1e8

    htc_table = ti64.surface_effective_htc_table(15.0, 0.35, 298.15)
    temps = [t for t, _ in htc_table]
    vals = [h for _, h in htc_table]
    assert temps == sorted(temps)
    assert vals[-1] > vals[0] > 15.0

    with pytest.raises(KeyError):
        MaterialLibrary.get("unobtainium")
