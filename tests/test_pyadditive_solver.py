"""Tests for PyAdditive manifest export and mocked live PyAdditive client."""

from __future__ import annotations

import json
import sys
import types
from pathlib import Path

from lpbf_sim.config import SimulationConfig
from lpbf_sim.solvers.pyadditive_solver import PyAdditiveSolver


def test_pyadditive_manifest_only(tmp_path: Path) -> None:
    cfg = SimulationConfig(
        name="add_manifest",
        backend="pyadditive",
        material="Ti-6Al-4V",
        additive={"simulation_type": "single_bead", "export_manifest_only": True},
    )
    solver = PyAdditiveSolver()
    res = solver.run(cfg, tmp_path)
    assert res.metrics is None
    manifest_file = tmp_path / "add_manifest_pyadditive_manifest.json"
    assert manifest_file.exists()
    data = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert data["material"]["ansys_additive_name"] == "Ti64"
    assert data["machine"]["laser_power_w"] == cfg.laser.power_w


def test_pyadditive_mocked_single_bead(monkeypatch, tmp_path: Path) -> None:
    class _MockMeltPool:
        def median_width(self) -> float:
            return 115e-6

        def median_depth(self) -> float:
            return 58e-6

        def median_length(self) -> float:
            return 320e-6

        def median_reference_depth(self) -> float:
            return 28e-6

    class _MockSummary:
        melt_pool = _MockMeltPool()

    class _MockAdditive:
        def __init__(self, host: str, port: int) -> None:
            self.host = host
            self.port = port

        def material(self, name: str) -> str:
            return f"MAT:{name}"

        def simulate(self, sim_input: object) -> _MockSummary:
            return _MockSummary()

    ansys_pkg = types.ModuleType("ansys")
    add_pkg = types.ModuleType("ansys.additive")
    core_pkg = types.ModuleType("ansys.additive.core")
    core_pkg.Additive = _MockAdditive  # type: ignore[attr-defined]
    core_pkg.AdditiveMachine = lambda **kw: kw  # type: ignore[attr-defined]
    core_pkg.SingleBeadInput = lambda **kw: kw  # type: ignore[attr-defined]
    core_pkg.PorosityInput = lambda **kw: kw  # type: ignore[attr-defined]
    core_pkg.MicrostructureInput = lambda **kw: kw  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "ansys", ansys_pkg)
    monkeypatch.setitem(sys.modules, "ansys.additive", add_pkg)
    monkeypatch.setitem(sys.modules, "ansys.additive.core", core_pkg)

    cfg = SimulationConfig(
        name="add_live_mock",
        backend="pyadditive",
        material="Ti-6Al-4V",
        additive={"simulation_type": "single_bead", "export_manifest_only": False},
    )
    res = PyAdditiveSolver().run(cfg, tmp_path)
    assert res.metrics is not None
    assert round(res.metrics.width_um, 1) == 115.0
    assert round(res.metrics.depth_um, 1) == 58.0
    assert round(res.metrics.length_um, 1) == 320.0


def test_pyadditive_cli_discovery_and_mocked_cli_execution(monkeypatch, tmp_path: Path) -> None:
    """Verify native additive_cl discovery & CSV metric extraction without live license."""
    import lpbf_sim.solvers.pyadditive_solver as mod

    fake_cli = tmp_path / "additive.exe"
    fake_cli.write_text("", encoding="utf-8")

    monkeypatch.setattr(mod, "_is_tcp_port_open", lambda host, port: False)
    monkeypatch.setattr(mod, "find_local_additive_server", lambda ver=None: None)
    monkeypatch.setattr(mod, "find_local_additive_cli", lambda ver=None: ("231", fake_cli))
    # Force non-mocked path by hiding ansys.additive.core
    monkeypatch.setitem(sys.modules, "ansys.additive.core", None)

    def _fake_subproc_run(cmd: list[str], **kwargs: object) -> None:
        if "new" in cmd:
            sim_dir = Path(cmd[cmd.index("-s") + 1])
            sim_dir.mkdir(parents=True, exist_ok=True)
            (sim_dir / "simulation.json").write_text(
                json.dumps(
                    {
                        "value": {
                            "CoreCount": "4",
                            "ResourceComponents": [
                                {
                                    "type": "MachineResource",
                                    "component": {"machine": {"configuration": {}}},
                                },
                                {
                                    "type": "SingleBeadResource",
                                    "component": {"InputManager": {}, "SingleBead": {}},
                                },
                            ],
                            "ExecutableComponents": [
                                {
                                    "type": "SingleBeadPermutationComponent",
                                    "component": {"InputManager": {}},
                                }
                            ],
                        }
                    }
                ),
                encoding="utf-8",
            )

    class _FakePopen:
        def __init__(self, cmd: list[str], **kwargs: object) -> None:
            sim_dir = Path(cmd[cmd.index("-s") + 1])
            mp_dir = sim_dir / "perm" / "meltpool"
            mp_dir.mkdir(parents=True, exist_ok=True)
            (mp_dir / "L0_Meltpool.csv").write_text(
                "timestep,laserX_(mm),laserY_(mm),mp_length_(mm),mp_width_(mm),"
                "mp_reference_width_(mm),mp_depth_(mm),mp_reference_depth_(mm)\n"
                "0,0,0,0.20,0.10,0.08,0.08,0.05\n"
                "1,0.1,0,0.40,0.14,0.12,0.12,0.09\n"
                "2,0.2,0,0.42,0.144,0.128,0.123,0.093\n",
                encoding="utf-8",
            )
            self.stdout = iter(
                [
                    "Information: License successfully obtained.\n",
                    "Status: Single Bead Permutation 50%\n",
                    "Status: Single Bead Permutation 100%\n",
                ]
            )

        def wait(self, timeout: float | None = None) -> int:
            return 0

    monkeypatch.setattr(mod.subprocess, "run", _fake_subproc_run)
    monkeypatch.setattr(mod.subprocess, "Popen", _FakePopen)

    cfg = SimulationConfig(
        name="cli_mock_test",
        backend="pyadditive",
        material="Ti-6Al-4V",
        additive={"simulation_type": "single_bead", "export_manifest_only": False},
    )
    progress_events: list[float] = []
    res = PyAdditiveSolver().run(
        cfg, tmp_path / "out", on_progress=lambda p, _m: progress_events.append(p)
    )
    assert res.metadata["mode"] == "live_additive_cli"
    assert res.metadata["ansys_version"] == "231"
    assert res.metrics is not None
    assert round(res.metrics.width_um, 1) == 142.0
    assert round(res.metrics.depth_um, 1) == 121.5
    assert any(p >= 50.0 for p in progress_events)
