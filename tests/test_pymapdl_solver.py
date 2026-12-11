"""Tests for PyMAPDL APDL macro generation and mocked live PyMAPDL execution."""

from __future__ import annotations

import sys
import types
from pathlib import Path

import numpy as np
import pytest

from lpbf_sim.config import SimulationConfig
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver


def test_export_apdl_only_creates_valid_macro_and_csv(tmp_path: Path) -> None:
    cfg = SimulationConfig(
        name="mapdl_deck_test",
        backend="pymapdl",
        material="IN718",
        scan={"strategy": "raster", "num_tracks": 2, "num_layers": 1, "track_length_mm": 0.5},
        domain={"time_step_us": 50.0},
        ansys={"export_apdl_only": True, "element_type": "SOLID70", "use_birth_death": True},
    )
    solver = PyMapdlSolver()
    result = solver.run(cfg, tmp_path)

    assert result.metrics is None
    assert result.metadata["mode"] == "export_apdl_only"
    mac_path = tmp_path / "mapdl_deck_test_mapdl.mac"
    csv_path = tmp_path / "mapdl_deck_test_scan_path.csv"
    assert mac_path.exists()
    assert csv_path.exists()

    macro = mac_path.read_text(encoding="utf-8")
    assert "ET,1,SOLID70" in macro
    assert "EKILL,ALL" in macro
    assert "EALIVE,ALL" in macro
    assert "BFE,E_CUR,HGEN,,Q_VOL" in macro
    assert "ANTYPE,TRANS" in macro
    assert "T_LIQ =" in macro
    assert "NSEL,R,TEMP,,T_LIQ,1E9" in macro
    assert "MPCHG,1,ALL" in macro
    assert "*DIM,H_EFF_TBL,TABLE," in macro
    assert "SF,ALL,CONV,%H_EFF_TBL%,T_AMB" in macro
    assert result.metadata["phase_consolidation"] is True
    assert result.metadata["radiation_evaporation"] is True
    assert result.metadata["marangoni_k"] is True
    assert result.metadata["effective_penetration_depth_um"] > 45.0

    # Verify disabling consolidation & radiation/evaporation falls back cleanly
    cfg_no_cons = cfg.model_copy(
        update={
            "name": "mapdl_no_cons",
            "ansys": cfg.ansys.model_copy(
                update={
                    "use_phase_consolidation": False,
                    "use_radiation_evaporation": False,
                    "use_keyhole_scaling": False,
                }
            ),
        }
    )
    res_plain = solver.run(cfg_no_cons, tmp_path)
    macro_no_cons = (tmp_path / "mapdl_no_cons_mapdl.mac").read_text(encoding="utf-8")
    assert "MPCHG,1,ALL" not in macro_no_cons
    assert "*DIM,H_EFF_TBL" not in macro_no_cons
    assert "SF,ALL,CONV,H_CONV,T_AMB" in macro_no_cons
    assert (
        res_plain.metadata["effective_penetration_depth_um"]
        < result.metadata["effective_penetration_depth_um"]
    )
    # Verify coupled_structural=True emits ETCHG,TTS + TB,BISO + LDREAD,TEMP
    cfg_struct = cfg.model_copy(
        update={
            "name": "mapdl_coupled_struct",
            "ansys": cfg.ansys.model_copy(update={"coupled_structural": True}),
        }
    )
    solver.run(cfg_struct, tmp_path)
    macro_struct = (tmp_path / "mapdl_coupled_struct_mapdl.mac").read_text(encoding="utf-8")
    assert "ETCHG,TTS" in macro_struct
    assert "TB,BISO,1," in macro_struct
    assert "LDREAD,TEMP," in macro_struct
    assert "BF,ALL,TEMP,T_AMB" in macro_struct


def test_pymapdl_live_execution_with_mocked_ansys(monkeypatch, tmp_path: Path) -> None:
    """Verify full PyMAPDL solver pipeline without requiring a live ANSYS license in CI."""

    class _MockPost:
        def nodal_temperature(self) -> np.ndarray:
            # 6 nodes: 4 molten (>= 1928 K) forming a 120 um x 100 um x 50 um melt pool
            return np.array([2500.0, 2100.0, 2000.0, 1950.0, 1000.0, 400.0])

        def nodal_displacement(self, component: str = "Z") -> np.ndarray:
            _ = component
            return np.array([14e-6, 10e-6, 8e-6, 4e-6, 1e-6, 0.0])

        def nodal_eqv_stress(self) -> np.ndarray:
            return np.array([780e6, 620e6, 540e6, 390e6, 120e6, 20e6])

    class _MockMesh:
        n_elem = 24
        nodes = np.array(
            [
                [1.00e-3, 0.75e-3, 0.83e-3],
                [1.12e-3, 0.75e-3, 0.83e-3],
                [1.06e-3, 0.85e-3, 0.83e-3],
                [1.06e-3, 0.75e-3, 0.78e-3],
                [0.50e-3, 0.50e-3, 0.50e-3],
                [0.00e-3, 0.00e-3, 0.00e-3],
            ]
        )

    class _MockMapdl:
        version = "23.1"

        def __init__(self) -> None:
            self.mesh = _MockMesh()
            self.post_processing = _MockPost()
            self.commands_run: list[str] = []
            self.exited = False

        def clear(self) -> None:
            self.commands_run.append("CLEAR")

        def input(self, path: str) -> None:
            self.commands_run.append(path)

        def finish(self) -> None:
            self.commands_run.append("FINISH")

        def post1(self) -> None:
            self.commands_run.append("POST1")

        def set(self, *args: object) -> None:
            self.commands_run.append(f"SET,{args}")

        def esel(self, *args: object) -> None:
            self.commands_run.append(f"ESEL,{args}")
            if len(args) >= 4 and args[0] == "R" and args[1] == "MAT":
                self._selected_mat = int(args[3])  # type: ignore[arg-type]
            else:
                self._selected_mat = 0

        def nsle(self, *args: object) -> None:
            self.commands_run.append(f"NSLE,{args}")

        def allsel(self, arg: str = "ALL") -> None:
            self.commands_run.append(f"ALLSEL,{arg}")
            self._selected_mat = 0

        def get_value(self, entity: str, entnum: int, item1: str) -> float:
            if entity == "ELEM" and item1 == "COUNT":
                return 6.0 if getattr(self, "_selected_mat", 0) == 1 else 16.0
            return 0.0

        def exit(self) -> None:
            self.exited = True

    mock_instance = _MockMapdl()

    ansys_pkg = types.ModuleType("ansys")
    mapdl_pkg = types.ModuleType("ansys.mapdl")
    core_pkg = types.ModuleType("ansys.mapdl.core")
    core_pkg.launch_mapdl = lambda **kwargs: mock_instance  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "ansys", ansys_pkg)
    monkeypatch.setitem(sys.modules, "ansys.mapdl", mapdl_pkg)
    monkeypatch.setitem(sys.modules, "ansys.mapdl.core", core_pkg)

    cfg = SimulationConfig(
        name="mock_live_mapdl",
        backend="pymapdl",
        material="Ti-6Al-4V",
        domain={"substrate_height_mm": 0.8},
        process={"layer_thickness_um": 30.0},
        ansys={"export_apdl_only": False, "coupled_structural": True},
    )
    solver = PyMapdlSolver()
    result = solver.run(cfg, tmp_path)

    assert mock_instance.exited is True
    assert result.metrics is not None
    assert result.metrics.length_um == pytest.approx(120.0)
    assert result.metrics.width_um == pytest.approx(100.0)
    assert result.metrics.depth_um == pytest.approx(50.0)
    assert result.metrics.peak_temp_k == pytest.approx(2500.0)
    assert result.metadata["phase_consolidation"] is True
    assert result.metadata["powder_elements_total"] == 16
    assert result.metadata["consolidated_elements"] == 6
    assert result.metadata["consolidated_fraction_pct"] == pytest.approx(37.5)
    assert result.structural_metrics is not None
    assert result.structural_metrics.max_von_mises_mpa == pytest.approx(780.0)
    assert result.structural_metrics.max_upward_curl_um == pytest.approx(14.0)
    assert result.structural_metrics.recoater_collision_risk == "moderate"
