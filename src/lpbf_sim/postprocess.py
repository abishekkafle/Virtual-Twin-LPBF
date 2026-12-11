"""Post-processing, JSON/CSV reporting, and Matplotlib visualization utilities."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")  # Safe headless rendering for CI and remote servers

import matplotlib.pyplot as plt
import numpy as np

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.results import MeltPoolRegime, SimulationResult

_REGIME_COLORS: dict[str, str] = {
    MeltPoolRegime.NO_MELTING.value: "#94a3b8",
    MeltPoolRegime.LACK_OF_FUSION.value: "#3b82f6",
    MeltPoolRegime.CONDUCTION.value: "#22c55e",
    MeltPoolRegime.TRANSITION.value: "#f59e0b",
    MeltPoolRegime.KEYHOLING.value: "#ef4444",
    MeltPoolRegime.BALLING_RISK.value: "#a855f7",
}


def save_result_summary(result: SimulationResult, output_dir: Path) -> Path:
    """Write SimulationResult metadata and metrics to a JSON summary file."""
    output_dir.mkdir(parents=True, exist_ok=True)
    summary_path = output_dir / f"{result.case_name}_summary.json"
    summary_path.write_text(json.dumps(result.summary_dict(), indent=2), encoding="utf-8")
    return summary_path


def plot_melt_pool(
    result: SimulationResult,
    config: SimulationConfig,
    output_path: Path,
) -> Path | None:
    """Plot top-surface (XY) and transverse cross-section (YZ) temperature fields."""
    if result.top_surface_field is None and result.cross_section_field is None:
        return None

    material = MaterialLibrary.get(config.material)
    t_sol = material.solidus_temp_k
    t_liq = material.liquidus_temp_k

    panels = [f for f in (result.top_surface_field, result.cross_section_field) if f is not None]
    fig, axes = plt.subplots(
        1, len(panels), figsize=(6.2 * len(panels), 4.8), constrained_layout=True
    )
    if len(panels) == 1:
        axes = [axes]

    for ax, field in zip(axes, panels, strict=True):
        x = field.axis1_um
        y = field.axis2_um
        temp = field.temperature_k.T  # shape (len(y), len(x))

        vmax = min(float(np.max(temp)), material.boiling_temp_k * 1.15)
        vmin = config.process.preheat_temp_k
        mesh = ax.pcolormesh(x, y, temp, shading="auto", cmap="inferno", vmin=vmin, vmax=vmax)
        cbar = fig.colorbar(mesh, ax=ax, pad=0.02)
        cbar.set_label("Temperature (K)")

        if np.max(temp) >= t_liq:
            ax.contour(x, y, temp, levels=[t_sol], colors="cyan", linestyles="--", linewidths=1.1)
            ax.contour(x, y, temp, levels=[t_liq], colors="white", linestyles="-", linewidths=1.8)

        if "Depth" in field.axis2_label:
            ax.invert_yaxis()
            ax.axhline(
                config.process.layer_thickness_um,
                color="#38bdf8",
                linestyle=":",
                linewidth=1.3,
                label=f"Layer thickness ({config.process.layer_thickness_um:.0f} µm)",
            )
            ax.legend(loc="lower right", fontsize=8, framealpha=0.85)

        ax.set_title(field.plane_name, fontsize=11, fontweight="bold")
        ax.set_xlabel(field.axis1_label)
        ax.set_ylabel(field.axis2_label)

    if result.metrics is not None:
        m = result.metrics
        fig.suptitle(
            f"{result.case_name} ({result.material_name}) | "
            f"P={config.laser.power_w:.0f} W, v={config.laser.scan_speed_mm_s:.0f} mm/s | "
            f"W={m.width_um:.1f} µm, D={m.depth_um:.1f} µm, L={m.length_um:.1f} µm | "
            f"Regime: {m.regime.value}",
            fontsize=10.5,
            fontweight="bold",
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path, dpi=160)
    plt.close(fig)
    return output_path


def plot_process_map(
    rows: list[dict[str, Any]],
    title: str,
    output_path: Path,
) -> Path:
    """Plot a Power vs. Scan Speed LPBF defect/regime process map."""
    fig, ax = plt.subplots(figsize=(7.5, 5.5), constrained_layout=True)

    seen_labels: set[str] = set()
    for row in rows:
        regime = str(row.get("regime", "conduction"))
        color = _REGIME_COLORS.get(regime, "#64748b")
        label = regime.replace("_", " ").title() if regime not in seen_labels else None
        seen_labels.add(regime)

        speed = float(row["scan_speed_mm_s"])
        power = float(row["power_w"])
        dw = float(row.get("depth_to_width_ratio", 0.0))

        ax.scatter(
            speed,
            power,
            c=color,
            s=220,
            edgecolors="#0f172a",
            linewidths=1.0,
            label=label,
            zorder=3,
        )
        ax.annotate(
            f"{dw:.2f}",
            (speed, power),
            textcoords="offset points",
            xytext=(0, -14),
            ha="center",
            fontsize=7.5,
            color="#1e293b",
        )

    ax.set_title(title, fontsize=12, fontweight="bold")
    ax.set_xlabel("Laser Scan Speed (mm/s)")
    ax.set_ylabel("Laser Power (W)")
    ax.margins(x=0.08, y=0.10)
    ax.grid(True, linestyle="--", alpha=0.35)
    ax.legend(
        title="Regime (label = D/W)",
        loc="upper left",
        bbox_to_anchor=(1.02, 1.0),
        borderaxespad=0.0,
        frameon=True,
        fontsize=8.5,
        markerscale=0.65,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path, dpi=160)
    plt.close(fig)
    return output_path
