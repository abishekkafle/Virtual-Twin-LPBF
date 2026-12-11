"""Mechanistic LPBF porosity prediction and metallographic absorptivity calibration.

Implements:
1. Tang, Pistorius & Beuth (2017) lack-of-fusion geometric overlap criterion:
       LOF_index = (h / W)^2 + (t / D)^2 <= 1
   combined with King et al. (2014) keyhole-instability porosity and Plateau-Rayleigh
   balling porosity.
2. Fast bounded nonlinear least-squares calibration of effective laser absorptivity (A)
   against experimental metallographic melt-pool cross-section measurements (W, D)
   from a physical Concept Laser Mlab 200R printer.
"""

from __future__ import annotations

import math
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from scipy.optimize import minimize_scalar

from lpbf_sim.config import SimulationConfig
from lpbf_sim.results import MeltPoolMetrics
from lpbf_sim.solvers.analytical import AnalyticalEagarTsaiSolver


@dataclass(frozen=True)
class PorosityPrediction:
    """Mechanistic breakdown of predicted LPBF part porosity and relative density."""

    relative_density_pct: float
    total_porosity_pct: float
    lof_porosity_pct: float
    keyhole_porosity_pct: float
    balling_porosity_pct: float
    gas_porosity_pct: float
    tang_lof_index: float
    overlap_depth_um: float
    dominant_defect: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "relative_density_pct": round(self.relative_density_pct, 2),
            "total_porosity_pct": round(self.total_porosity_pct, 2),
            "lof_porosity_pct": round(self.lof_porosity_pct, 2),
            "keyhole_porosity_pct": round(self.keyhole_porosity_pct, 2),
            "balling_porosity_pct": round(self.balling_porosity_pct, 2),
            "gas_porosity_pct": round(self.gas_porosity_pct, 2),
            "tang_lof_index": round(self.tang_lof_index, 3),
            "overlap_depth_um": round(self.overlap_depth_um, 2),
            "dominant_defect": self.dominant_defect,
        }


def predict_porosity(
    metrics: MeltPoolMetrics | None,
    config: SimulationConfig,
    normalized_enthalpy: float | None = None,
) -> PorosityPrediction | None:
    """Compute mechanistic porosity (%) from melt-pool geometry and scan spacing.

    Uses a semi-elliptical melt-pool cross-section of width W and depth D tiled at
    hatch spacing h and layer thickness t (Tang et al., 2017).
    """
    if metrics is None:
        return None

    h = max(config.process.hatch_spacing_um, 1.0)
    t = max(config.process.layer_thickness_um, 1.0)
    phi_p_pct = config.process.powder_porosity * 100.0

    w = metrics.width_um
    d = metrics.depth_um
    length = metrics.length_um

    # Case 1: No melting at all -> loose powder bed
    if w <= 1e-6 or d <= 1e-6 or metrics.regime.value == "no_melting":
        return PorosityPrediction(
            relative_density_pct=round(100.0 - phi_p_pct, 2),
            total_porosity_pct=round(phi_p_pct, 2),
            lof_porosity_pct=round(phi_p_pct, 2),
            keyhole_porosity_pct=0.0,
            balling_porosity_pct=0.0,
            gas_porosity_pct=0.0,
            tang_lof_index=99.0,
            overlap_depth_um=0.0,
            dominant_defect="unmelted",
        )

    # 1) Tang et al. (2017) geometric Lack-of-Fusion criterion: (h/W)^2 + (t/D)^2 <= 1
    hw_ratio = h / w
    td_ratio = t / d
    tang_index = hw_ratio**2 + td_ratio**2

    # Overlap height between two adjacent semi-elliptical tracks separated by h
    overlap_depth_um = d * math.sqrt(max(0.0, 1.0 - hw_ratio**2)) if hw_ratio < 1.0 else 0.0

    # Unmelted cusp area fraction per hatch-layer unit cell (h * t)
    if tang_index <= 1.0 and overlap_depth_um >= t:
        lof_porosity_pct = 0.0
    else:
        # Approximate melted fraction inside the unit cell (h * t)
        if hw_ratio >= 1.0:
            # Adjacent tracks don't even touch laterally
            melted_area_frac = min(1.0, (0.25 * math.pi * w * min(d, t)) / (h * t))
        else:
            # Cusp gap above the track-overlap intersection (t - overlap_depth)
            cusp_h = max(0.0, t - overlap_depth_um)
            # Parabolic cusp width near the midpoint between tracks
            cusp_area = 0.62 * h * cusp_h * (1.0 - 0.35 * min(1.0, overlap_depth_um / t))
            melted_area_frac = max(0.0, 1.0 - cusp_area / (h * t))
        unmelted_frac = max(0.0, 1.0 - melted_area_frac)
        # Unmelted powder pockets retain powder-bed void fraction phi_p
        lof_porosity_pct = min(phi_p_pct, unmelted_frac * phi_p_pct)

    # 2) Keyhole vapor-pinch-off porosity (King et al., 2014 / Cunningham et al., 2019)
    d_over_w = d / w
    excess_dw = max(0.0, d_over_w - 0.72)
    excess_h = (
        max(0.0, (normalized_enthalpy - 9.5) / 10.0)
        if normalized_enthalpy is not None
        else 0.0
    )
    keyhole_porosity_pct = min(
        12.0, 100.0 * (0.045 * (excess_dw**1.35) + 0.022 * (excess_h**1.2))
    )

    # 3) Plateau-Rayleigh balling porosity when L/W > 4.5
    l_over_w = length / w
    excess_lw = max(0.0, l_over_w - 4.5)
    balling_porosity_pct = min(6.0, 0.65 * (excess_lw**1.15))

    # 4) Baseline entrapped inert gas / powder feedstock microporosity (~0.15%)
    gas_porosity_pct = 0.15

    total_porosity_pct = min(
        phi_p_pct,
        gas_porosity_pct + lof_porosity_pct + keyhole_porosity_pct + balling_porosity_pct,
    )
    relative_density_pct = max(0.0, 100.0 - total_porosity_pct)

    # Dominant defect classification
    dominant = "none"
    max_defect = max(lof_porosity_pct, keyhole_porosity_pct, balling_porosity_pct)
    if max_defect >= 0.35:
        if lof_porosity_pct >= keyhole_porosity_pct and lof_porosity_pct >= balling_porosity_pct:
            dominant = "lack_of_fusion"
        elif keyhole_porosity_pct >= balling_porosity_pct:
            dominant = "keyhole"
        else:
            dominant = "balling"

    return PorosityPrediction(
        relative_density_pct=relative_density_pct,
        total_porosity_pct=total_porosity_pct,
        lof_porosity_pct=lof_porosity_pct,
        keyhole_porosity_pct=keyhole_porosity_pct,
        balling_porosity_pct=balling_porosity_pct,
        gas_porosity_pct=gas_porosity_pct,
        tang_lof_index=tang_index,
        overlap_depth_um=overlap_depth_um,
        dominant_defect=dominant,
    )


def calibrate_absorptivity(
    config: SimulationConfig,
    measured_width_um: float,
    measured_depth_um: float,
) -> dict[str, Any]:
    """Fit effective laser absorptivity A to lab metallographic (W, D) measurements."""
    if measured_width_um <= 0.0 or measured_depth_um <= 0.0:
        raise ValueError("Measured melt-pool width and depth must be strictly positive.")

    fast_solver = AnalyticalEagarTsaiSolver(n_quad=80, xy_grid=(55, 39), yz_grid=(39, 29))

    with tempfile.TemporaryDirectory(prefix="lpbf_cal_") as tmp:
        tmp_dir = Path(tmp)

        def _eval(abs_val: float) -> tuple[float, float]:
            cfg = config.model_copy(
                update={
                    "backend": "analytical",
                    "laser": config.laser.model_copy(update={"absorptivity": float(abs_val)}),
                }
            )
            res = fast_solver.run(cfg, tmp_dir)
            if res.metrics is None:
                return 0.0, 0.0
            return res.metrics.width_um, res.metrics.depth_um

        base_a = config.laser.absorptivity
        base_w, base_d = _eval(base_a)

        def _objective(abs_val: float) -> float:
            w_pred, d_pred = _eval(abs_val)
            ew = (w_pred - measured_width_um) / measured_width_um
            ed = (d_pred - measured_depth_um) / measured_depth_um
            return ew * ew + ed * ed

        opt = minimize_scalar(
            _objective,
            bounds=(0.12, 0.85),
            method="bounded",
            options={"xatol": 0.004, "maxiter": 18},
        )
        fitted_a = float(opt.x)
        cal_w, cal_d = _eval(fitted_a)

    def _rel_err_pct(pred: float, meas: float) -> float:
        return round(100.0 * (pred - meas) / meas, 2)

    base_w_err = _rel_err_pct(base_w, measured_width_um)
    base_d_err = _rel_err_pct(base_d, measured_depth_um)
    cal_w_err = _rel_err_pct(cal_w, measured_width_um)
    cal_d_err = _rel_err_pct(cal_d, measured_depth_um)
    rmse_pct = round(math.sqrt(0.5 * (cal_w_err**2 + cal_d_err**2)), 2)

    return {
        "measured_width_um": round(measured_width_um, 2),
        "measured_depth_um": round(measured_depth_um, 2),
        "baseline_absorptivity": round(base_a, 4),
        "baseline_width_um": round(base_w, 2),
        "baseline_depth_um": round(base_d, 2),
        "baseline_width_err_pct": base_w_err,
        "baseline_depth_err_pct": base_d_err,
        "fitted_absorptivity": round(fitted_a, 4),
        "calibrated_width_um": round(cal_w, 2),
        "calibrated_depth_um": round(cal_d, 2),
        "calibrated_width_err_pct": cal_w_err,
        "calibrated_depth_err_pct": cal_d_err,
        "rmse_pct": rmse_pct,
    }
