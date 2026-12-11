"""Command-line interface for lpbf-sim."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

import typer

from lpbf_sim.config import (
    SimulationConfig,
    load_doe_config,
    load_simulation_config,
    save_simulation_config,
)
from lpbf_sim.doe import run_doe_sweep
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.postprocess import plot_melt_pool, save_result_summary
from lpbf_sim.solvers.base import get_solver, inspect_environment
from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver

app = typer.Typer(
    name="lpbf-sim",
    help="Automated LPBF mesoscale thermal & melt-pool simulation CLI for ANSYS and Python.",
    no_args_is_help=True,
)


@app.command()
def doctor(
    as_json: bool = typer.Option(False, "--json", help="Print diagnostics as JSON."),
) -> None:
    """Inspect local Python, ANSYS MAPDL, ANSYS Additive, and PyANSYS availability."""
    report = inspect_environment()
    if as_json:
        typer.echo(json.dumps(report.to_dict(), indent=2))
        return

    typer.echo(f"OS:     {report.os_name}")
    typer.echo(f"Python: {report.python_version}")
    typer.echo("\nANSYS Installations (AWP_ROOT*):")
    if report.ansys_roots:
        for key, val in report.ansys_roots.items():
            typer.echo(f"  {key} = {val}")
    else:
        typer.echo("  (none detected)")

    typer.echo("\nMAPDL Executables:")
    for exe in report.mapdl_executables or ["(none detected)"]:
        typer.echo(f"  - {exe}")

    typer.echo("\nANSYS Additive Installs:")
    for adir in report.additive_installs or ["(none detected)"]:
        typer.echo(f"  - {adir}")

    typer.echo("\nPython Packages:")
    for pkg, installed in report.packages.items():
        status = "OK" if installed else "missing"
        typer.echo(f"  - {pkg:<22} [{status}]")


@app.command()
def materials() -> None:
    """List built-in LPBF alloys and key thermophysical properties."""
    typer.echo(
        f"{'Alloy':<12} {'Density':>10} {'T_sol (K)':>10} {'T_liq (K)':>10} "
        f"{'T_boil (K)':>11} {'Additive ID':>12}"
    )
    typer.echo("-" * 70)
    for mat in MaterialLibrary.list_materials():
        typer.echo(
            f"{mat.name:<12} {mat.density_kg_m3:>10.1f} {mat.solidus_temp_k:>10.1f} "
            f"{mat.liquidus_temp_k:>10.1f} {mat.boiling_temp_k:>11.1f} "
            f"{mat.ansys_additive_name:>12}"
        )


@app.command()
def run(
    config_path: Path = typer.Argument(..., exists=True, help="Path to simulation YAML config."),
    output_dir: Path = typer.Option(
        Path("outputs/run"), "--output-dir", "-o", help="Directory for output summaries and plots."
    ),
    backend: str | None = typer.Option(
        None, "--backend", "-b", help="Override solver backend: analytical | pymapdl | pyadditive."
    ),
    no_plots: bool = typer.Option(False, "--no-plots", help="Skip Matplotlib figure generation."),
) -> None:
    """Run a single LPBF simulation from a YAML configuration file."""
    cfg = load_simulation_config(config_path)
    if backend is not None:
        cfg.backend = backend  # type: ignore[assignment]

    solver = get_solver(cfg.backend)
    result = solver.run(cfg, output_dir)

    summary_path = save_result_summary(result, output_dir)
    result.generated_files.append(summary_path)

    if not no_plots:
        plot_path = plot_melt_pool(result, cfg, output_dir / f"{cfg.name}_melt_pool.png")
        if plot_path is not None:
            result.generated_files.append(plot_path)

    typer.echo(f"Completed '{result.case_name}' via [{result.backend}] in {result.runtime_s:.2f}s")
    if result.metrics is not None:
        m = result.metrics
        typer.echo(
            f"  Melt pool: W={m.width_um:.1f} um | D={m.depth_um:.1f} um | "
            f"L={m.length_um:.1f} um | D/W={m.depth_to_width_ratio:.2f}"
        )
        typer.echo(
            f"  Thermal:   T_max={m.peak_temp_k:.0f} K | "
            f"G={m.thermal_gradient_k_m:.2e} K/m | R={m.cooling_rate_k_s:.2e} K/s"
        )
        typer.echo(
            f"  Energy:    VED={m.volumetric_energy_density_j_mm3:.1f} J/mm^3 | "
            f"Regime={m.regime.value}"
        )
    typer.echo("  Artifacts:")
    for fpath in result.generated_files:
        typer.echo(f"    - {fpath}")


@app.command("export-apdl")
def export_apdl(
    config_path: Path = typer.Argument(..., exists=True, help="Path to simulation YAML config."),
    output_dir: Path = typer.Option(
        Path("outputs/apdl"), "--output-dir", "-o", help="Directory for generated APDL deck."
    ),
) -> None:
    """Generate a self-contained ANSYS APDL (.mac) deck and scan-path CSV offline."""
    cfg = load_simulation_config(config_path)
    solver = PyMapdlSolver()
    mac_path, traj_path = solver.export_apdl_bundle(cfg, output_dir)
    typer.echo(f"Exported ANSYS APDL macro: {mac_path}")
    typer.echo(f"Exported scan trajectory:  {traj_path}")


@app.command()
def doe(
    doe_config_path: Path = typer.Argument(..., exists=True, help="Path to DOE YAML config."),
    output_dir: Path = typer.Option(
        Path("outputs/doe"), "--output-dir", "-o", help="Directory for DOE CSV, JSON, and plot."
    ),
    no_plots: bool = typer.Option(False, "--no-plots", help="Skip process-map figure generation."),
) -> None:
    """Run a parametric LPBF Design-of-Experiments process-map sweep."""
    cfg = load_doe_config(doe_config_path)
    summary = run_doe_sweep(cfg, output_dir, make_plots=not no_plots)
    typer.echo(f"Completed DOE '{summary.name}' ({len(summary.rows)} runs) via [{summary.backend}]")
    typer.echo(f"  CSV:  {summary.csv_path}")
    typer.echo(f"  JSON: {summary.json_path}")
    if summary.plot_path is not None:
        typer.echo(f"  Plot: {summary.plot_path}")


@app.command("init-config")
def init_config(
    target_path: Path = typer.Argument(Path("lpbf_config.yaml"), help="Destination YAML file."),
    backend: Literal["analytical", "pymapdl", "pyadditive"] = typer.Option(
        "analytical", "--backend", "-b", help="Default backend for the generated config."
    ),
    material: str = typer.Option("Ti-6Al-4V", "--material", "-m", help="Alloy name."),
) -> None:
    """Create a starter YAML configuration file."""
    MaterialLibrary.get(material)  # Validate material early
    cfg = SimulationConfig(name=target_path.stem, backend=backend, material=material)
    saved = save_simulation_config(cfg, target_path)
    typer.echo(f"Created config template at: {saved}")


@app.command()
def web(
    host: str = typer.Option("127.0.0.1", "--host", help="Bind host address."),
    port: int = typer.Option(8000, "--port", "-p", help="Bind port number."),
    reload: bool = typer.Option(False, "--reload", help="Enable auto-reload for development."),
) -> None:
    """Launch the LPBF Simulation Studio web application (FastAPI + React)."""
    try:
        import uvicorn
    except ImportError as exc:
        raise typer.BadParameter(
            "Web dependencies are not installed. Run `pip install -e '.[web]'`."
        ) from exc

    typer.echo(f"Starting LPBF Simulation Studio at http://{host}:{port}")
    uvicorn.run("lpbf_sim.api:app", host=host, port=port, reload=reload)


if __name__ == "__main__":
    app()
