"""Design-of-Experiments (DOE) process-window sweep automation for LPBF."""

from __future__ import annotations

import csv
import itertools
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from lpbf_sim.config import DOEConfig
from lpbf_sim.postprocess import plot_process_map
from lpbf_sim.solvers.base import get_solver


@dataclass
class DOERunSummary:
    """Aggregated outcome of a parametric LPBF process-map sweep."""

    name: str
    backend: str
    material: str
    rows: list[dict[str, Any]]
    csv_path: Path
    json_path: Path
    plot_path: Path | None = None


def run_doe_sweep(
    doe_config: DOEConfig,
    output_dir: Path,
    make_plots: bool = True,
) -> DOERunSummary:
    """Execute a full-factorial LPBF parameter sweep and generate process-map outputs."""
    output_dir.mkdir(parents=True, exist_ok=True)
    base = doe_config.base_config
    solver = get_solver(base.backend)

    powers = doe_config.sweep.power_w
    speeds = doe_config.sweep.scan_speed_mm_s
    hatches = doe_config.sweep.hatch_spacing_um or [base.process.hatch_spacing_um]
    layers = doe_config.sweep.layer_thickness_um or [base.process.layer_thickness_um]

    rows: list[dict[str, Any]] = []
    cases_dir = output_dir / "cases"

    for idx, (power, speed, hatch, layer) in enumerate(
        itertools.product(powers, speeds, hatches, layers), start=1
    ):
        case_cfg = base.model_copy(deep=True)
        case_cfg.name = f"{doe_config.name}_c{idx:03d}_P{int(power)}_V{int(speed)}"
        case_cfg.laser.power_w = power
        case_cfg.laser.scan_speed_mm_s = speed
        case_cfg.process.hatch_spacing_um = hatch
        case_cfg.process.layer_thickness_um = layer

        result = solver.run(case_cfg, cases_dir / case_cfg.name)
        row: dict[str, Any] = {
            "case_id": idx,
            "case_name": case_cfg.name,
            "material": result.material_name,
            "backend": result.backend,
            "power_w": power,
            "scan_speed_mm_s": speed,
            "hatch_spacing_um": hatch,
            "layer_thickness_um": layer,
            "runtime_s": round(result.runtime_s, 4),
        }
        if result.metrics is not None:
            row.update(result.metrics.to_dict())
        rows.append(row)

    csv_path = output_dir / f"{doe_config.name}_results.csv"
    if rows:
        fieldnames = list(rows[0].keys())
        with csv_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)

    json_path = output_dir / f"{doe_config.name}_summary.json"
    json_path.write_text(
        json.dumps(
            {
                "name": doe_config.name,
                "description": doe_config.description,
                "backend": base.backend,
                "material": base.material,
                "total_runs": len(rows),
                "rows": rows,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    plot_path: Path | None = None
    if make_plots and rows and "regime" in rows[0]:
        plot_path = plot_process_map(
            rows=rows,
            title=f"LPBF Process Map — {base.material} ({doe_config.name})",
            output_path=output_dir / f"{doe_config.name}_process_map.png",
        )

    return DOERunSummary(
        name=doe_config.name,
        backend=base.backend,
        material=base.material,
        rows=rows,
        csv_path=csv_path,
        json_path=json_path,
        plot_path=plot_path,
    )
