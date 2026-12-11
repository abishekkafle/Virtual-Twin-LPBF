"""End-to-end tests for DOE process-map sweep and CLI subcommands."""

from __future__ import annotations

from pathlib import Path

from typer.testing import CliRunner

from lpbf_sim.cli import app
from lpbf_sim.config import DOEConfig, SimulationConfig, SweepAxes
from lpbf_sim.doe import run_doe_sweep

runner = CliRunner()
REPO_ROOT = Path(__file__).resolve().parents[1]


def test_doe_sweep_generates_csv_json_and_plot(tmp_path: Path) -> None:
    doe_cfg = DOEConfig(
        name="mini_doe",
        base_config=SimulationConfig(name="base", backend="analytical", material="SS316L"),
        sweep=SweepAxes(power_w=[150.0, 250.0], scan_speed_mm_s=[600.0, 1000.0]),
    )
    summary = run_doe_sweep(doe_cfg, tmp_path, make_plots=True)
    assert len(summary.rows) == 4
    assert summary.csv_path.exists()
    assert summary.json_path.exists()
    assert summary.plot_path is not None and summary.plot_path.exists()


def test_cli_doctor_materials_run_and_export_apdl(tmp_path: Path) -> None:
    r_doc = runner.invoke(app, ["doctor", "--json"])
    assert r_doc.exit_code == 0
    assert "python_version" in r_doc.stdout

    r_mat = runner.invoke(app, ["materials"])
    assert r_mat.exit_code == 0
    assert "Ti-6Al-4V" in r_mat.stdout

    cfg_file = REPO_ROOT / "configs" / "ti64_single_track.yaml"
    r_run = runner.invoke(app, ["run", str(cfg_file), "--output-dir", str(tmp_path / "run")])
    assert r_run.exit_code == 0
    assert (tmp_path / "run" / "ti64_single_track_summary.json").exists()
    assert (tmp_path / "run" / "ti64_single_track_melt_pool.png").exists()

    r_apdl = runner.invoke(
        app, ["export-apdl", str(cfg_file), "--output-dir", str(tmp_path / "apdl")]
    )
    assert r_apdl.exit_code == 0
    assert (tmp_path / "apdl" / "ti64_single_track_mapdl.mac").exists()
