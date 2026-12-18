"""Gaussian Process Bayesian Process Optimizer for LPBF (Concept Laser Mlab 200R).

Pure numpy + scipy implementation using:
- Matérn-5/2 covariance kernel with Cholesky posterior inference
- Expected Improvement (EI) acquisition over a Latin-Hypercube candidate pool
- Physics-grounded objective evaluation via Eagar-Tsai melt-pool mechanics and
  Tang et al. (2017) mechanistic porosity / lack-of-fusion / keyhole scoring.
"""

from __future__ import annotations

import math
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np
from scipy.linalg import cho_factor, cho_solve
from scipy.stats import norm

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.porosity import predict_porosity
from lpbf_sim.solvers.analytical import AnalyticalEagarTsaiSolver

ObjectiveMode = Literal["balanced_density", "max_productivity", "low_stress"]


@dataclass(frozen=True)
class SearchBounds:
    """Concept Laser Mlab 200R process parameter bounds."""

    power_min_w: float = 70.0
    power_max_w: float = 200.0
    speed_min_mm_s: float = 350.0
    speed_max_mm_s: float = 1750.0
    hatch_min_um: float = 60.0
    hatch_max_um: float = 120.0

    def to_physical(self, u: np.ndarray) -> tuple[float, float, float]:
        """Map normalized u in [0, 1]^3 to (power_w, speed_mm_s, hatch_um)."""
        p = self.power_min_w + float(u[0]) * (self.power_max_w - self.power_min_w)
        v = self.speed_min_mm_s + float(u[1]) * (self.speed_max_mm_s - self.speed_min_mm_s)
        h = self.hatch_min_um + float(u[2]) * (self.hatch_max_um - self.hatch_min_um)
        return round(p, 1), round(v, 1), round(h, 1)


def _matern52_kernel(
    x1: np.ndarray,
    x2: np.ndarray,
    lengthscale: float = 0.32,
    signal_var: float = 1.0,
) -> np.ndarray:
    """Isotropic Matérn-5/2 covariance matrix between rows of x1 and x2."""
    diff = x1[:, None, :] - x2[None, :, :]
    dist = np.sqrt(np.maximum(np.sum(diff * diff, axis=-1), 1e-18)) / max(lengthscale, 1e-3)
    sqrt5_r = math.sqrt(5.0) * dist
    return signal_var * (1.0 + sqrt5_r + (5.0 / 3.0) * (dist * dist)) * np.exp(-sqrt5_r)


def _latin_hypercube(n: int, d: int, rng: np.random.Generator) -> np.ndarray:
    """Stratified Latin-Hypercube sample in [0, 1]^d."""
    pts = np.empty((n, d), dtype=np.float64)
    for j in range(d):
        perm = rng.permutation(n)
        u = rng.uniform(0.0, 1.0, size=n)
        pts[:, j] = (perm + u) / n
    return pts


class GaussianProcessSurrogate:
    """Lightweight exact Gaussian Process regressor (Matérn-5/2 kernel)."""

    def __init__(self, lengthscale: float = 0.34, noise_var: float = 1e-3) -> None:
        self.lengthscale = lengthscale
        self.noise_var = noise_var
        self._x_train: np.ndarray | None = None
        self._y_mean: float = 0.0
        self._y_std: float = 1.0
        self._cho: tuple[np.ndarray, bool] | None = None
        self._alpha: np.ndarray | None = None

    def fit(self, x_train: np.ndarray, y_train: np.ndarray) -> None:
        self._x_train = np.asarray(x_train, dtype=np.float64)
        y = np.asarray(y_train, dtype=np.float64)
        self._y_mean = float(np.mean(y))
        std = float(np.std(y))
        self._y_std = std if std > 1e-6 else 1.0
        y_norm = (y - self._y_mean) / self._y_std

        k_mat = _matern52_kernel(self._x_train, self._x_train, self.lengthscale)
        k_mat[np.diag_indices_from(k_mat)] += self.noise_var
        self._cho = cho_factor(k_mat, lower=True)
        self._alpha = cho_solve(self._cho, y_norm)

    def predict(self, x_cand: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Return posterior (mean, std) in original objective units."""
        assert self._x_train is not None and self._cho is not None and self._alpha is not None
        k_star = _matern52_kernel(x_cand, self._x_train, self.lengthscale)
        mu_norm = k_star @ self._alpha
        v_mat = cho_solve(self._cho, k_star.T)
        var_norm = np.maximum(1.0 - np.sum(k_star.T * v_mat, axis=0), 1e-9)
        mu = self._y_mean + self._y_std * mu_norm
        sigma = self._y_std * np.sqrt(var_norm)
        return mu, sigma


def _expected_improvement(
    mu: np.ndarray,
    sigma: np.ndarray,
    best_y: float,
    xi: float = 0.01,
) -> np.ndarray:
    """Analytical Expected Improvement acquisition function for maximization."""
    imp = mu - best_y - xi
    safe_sigma = np.maximum(sigma, 1e-9)
    z = imp / safe_sigma
    ei = imp * norm.cdf(z) + safe_sigma * norm.pdf(z)
    return np.where(sigma > 1e-9, np.maximum(ei, 0.0), 0.0)


def _score_candidate(
    config: SimulationConfig,
    solver: AnalyticalEagarTsaiSolver,
    tmp_dir: Path,
    objective: ObjectiveMode,
) -> dict[str, Any]:
    """Run Eagar-Tsai + Tang porosity model and return composite objective score."""
    res = solver.run(config, tmp_dir)
    metrics = res.metrics
    assert metrics is not None
    norm_h = res.metadata.get("normalized_enthalpy")
    porosity = predict_porosity(
        metrics,
        config,
        normalized_enthalpy=float(norm_h) if isinstance(norm_h, (int, float)) else None,
    )
    assert porosity is not None

    # Volumetric build rate in mm^3/s: v * h * t
    build_rate_mm3_s = (
        config.laser.scan_speed_mm_s
        * (config.process.hatch_spacing_um * 1e-3)
        * (config.process.layer_thickness_um * 1e-3)
    )
    rel_density = porosity.relative_density_pct
    lof_idx = porosity.tang_lof_index
    kh_por = porosity.keyhole_porosity_pct
    ball_por = porosity.balling_porosity_pct
    ved = config.volumetric_energy_density_j_mm3

    # Soft physical constraint penalties (keep optimizer inside printable conduction/transition)
    lof_pen = max(0.0, lof_idx - 0.98) * 18.0
    kh_pen = kh_por * 8.0 + (12.0 if metrics.regime == "keyholing" else 0.0)
    ball_pen = ball_por * 8.0 + (8.0 if metrics.regime == "balling_risk" else 0.0)
    shallow_pen = (
        max(0.0, 1.2 * config.process.layer_thickness_um - metrics.depth_um) * 0.45
    )

    if objective == "max_productivity":
        # Push build rate up strongly while requiring >= 99.3% density and LoF <= 1.0
        density_pen = max(0.0, 99.4 - rel_density) * 14.0
        score = (
            3.2 * build_rate_mm3_s
            + 0.6 * rel_density
            - density_pen
            - lof_pen
            - kh_pen
            - ball_pen
            - shallow_pen
        )
    elif objective == "low_stress":
        # Favor lower VED, moderate peak temperature, zero keyhole, safe conduction fusion
        ved_pen = max(0.0, ved - 65.0) * 0.22
        grad_pen = (metrics.thermal_gradient_k_m / 1e7) * 3.0
        score = (
            1.8 * rel_density
            + 0.45 * build_rate_mm3_s
            - ved_pen
            - grad_pen
            - 1.2 * lof_pen
            - 1.4 * kh_pen
            - ball_pen
            - shallow_pen
        )
    else:
        # "balanced_density": maximize density + healthy productivity in conduction/transition
        score = (
            2.2 * rel_density
            + 1.35 * build_rate_mm3_s
            - lof_pen
            - kh_pen
            - ball_pen
            - shallow_pen
        )

    return {
        "score": round(float(score), 4),
        "power_w": config.laser.power_w,
        "scan_speed_mm_s": config.laser.scan_speed_mm_s,
        "hatch_spacing_um": config.process.hatch_spacing_um,
        "ved_j_mm3": round(ved, 2),
        "build_rate_mm3_s": round(build_rate_mm3_s, 3),
        "relative_density_pct": round(rel_density, 2),
        "tang_lof_index": round(lof_idx, 3),
        "keyhole_porosity_pct": round(kh_por, 3),
        "regime": metrics.regime,
        "width_um": round(metrics.width_um, 1),
        "depth_um": round(metrics.depth_um, 1),
        "peak_temp_k": round(metrics.peak_temp_k, 1),
        "metrics": metrics.to_dict(),
        "porosity": porosity.to_dict(),
    }


def run_bayesian_process_optimization(
    base_config: SimulationConfig,
    objective: ObjectiveMode = "balanced_density",
    n_init: int = 6,
    n_iter: int = 10,
    seed: int = 42,
    bounds: SearchBounds | None = None,
) -> dict[str, Any]:
    """Run Gaussian Process Bayesian Optimization over (P, v, h) for the Mlab 200R."""
    t_start = time.perf_counter()
    MaterialLibrary.get(base_config.material)
    search_bounds = bounds or SearchBounds()
    rng = np.random.default_rng(seed)

    # Fast analytical solver for inner-loop BO exploration, full solver for final verification
    fast_solver = AnalyticalEagarTsaiSolver(n_quad=96, xy_grid=(61, 41), yz_grid=(41, 31))
    full_solver = AnalyticalEagarTsaiSolver()

    n_init_clamped = max(4, min(12, n_init))
    n_iter_clamped = max(4, min(20, n_iter))

    x_obs_list: list[np.ndarray] = []
    y_obs_list: list[float] = []
    iterations: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="lpbf_bo_") as tmp:
        tmp_dir = Path(tmp)

        # Evaluate current baseline configuration first so we can quantify exact improvement
        base_eval_cfg = base_config.model_copy(deep=True)
        base_eval_cfg.backend = "analytical"
        baseline_eval = _score_candidate(base_eval_cfg, fast_solver, tmp_dir, objective)

        # Phase 1: Latin-Hypercube initial design
        init_u = _latin_hypercube(n_init_clamped, 3, rng)
        best_so_far = -float("inf")
        best_record: dict[str, Any] | None = None

        for step_idx in range(n_init_clamped + n_iter_clamped):
            if step_idx < n_init_clamped:
                u_next = init_u[step_idx]
                phase = "init_lhs"
                acq_val = 0.0
            else:
                gp = GaussianProcessSurrogate(lengthscale=0.34, noise_var=1e-3)
                gp.fit(np.vstack(x_obs_list), np.asarray(y_obs_list))
                cand_u = _latin_hypercube(512, 3, rng)
                mu, sigma = gp.predict(cand_u)
                ei = _expected_improvement(mu, sigma, best_y=best_so_far, xi=0.02)
                best_cand_i = int(np.argmax(ei))
                u_next = cand_u[best_cand_i]
                phase = "gp_ei"
                acq_val = float(ei[best_cand_i])

            p_w, v_mm_s, h_um = search_bounds.to_physical(u_next)
            cand_cfg = base_config.model_copy(deep=True)
            cand_cfg.backend = "analytical"
            cand_cfg.laser.power_w = p_w
            cand_cfg.laser.scan_speed_mm_s = v_mm_s
            cand_cfg.process.hatch_spacing_um = h_um

            ev = _score_candidate(cand_cfg, fast_solver, tmp_dir, objective)
            score = float(ev["score"])
            x_obs_list.append(u_next)
            y_obs_list.append(score)

            if score > best_so_far:
                best_so_far = score
                best_record = ev

            iterations.append(
                {
                    "iteration": step_idx + 1,
                    "phase": phase,
                    "power_w": ev["power_w"],
                    "scan_speed_mm_s": ev["scan_speed_mm_s"],
                    "hatch_spacing_um": ev["hatch_spacing_um"],
                    "ved_j_mm3": ev["ved_j_mm3"],
                    "build_rate_mm3_s": ev["build_rate_mm3_s"],
                    "relative_density_pct": ev["relative_density_pct"],
                    "tang_lof_index": ev["tang_lof_index"],
                    "regime": ev["regime"],
                    "score": ev["score"],
                    "best_score_so_far": round(best_so_far, 4),
                    "expected_improvement": round(acq_val, 5),
                }
            )

        assert best_record is not None
        # Final high-resolution verification of the optimal recipe
        opt_cfg = base_config.model_copy(deep=True)
        opt_cfg.backend = "analytical"
        opt_cfg.laser.power_w = float(best_record["power_w"])
        opt_cfg.laser.scan_speed_mm_s = float(best_record["scan_speed_mm_s"])
        opt_cfg.process.hatch_spacing_um = float(best_record["hatch_spacing_um"])
        verified_best = _score_candidate(opt_cfg, full_solver, tmp_dir, objective)

    recommended_strategy = (
        "ai_adaptive"
        if base_config.scan.part_geometry in ("overhang_bridge", "hollow_cylinder", "tensile_bar")
        else "ai_adaptive"
    )
    elapsed_s = time.perf_counter() - t_start

    return {
        "material": base_config.material,
        "objective": objective,
        "total_evaluations": len(iterations),
        "runtime_s": round(elapsed_s, 3),
        "bounds": {
            "power_w": [search_bounds.power_min_w, search_bounds.power_max_w],
            "scan_speed_mm_s": [search_bounds.speed_min_mm_s, search_bounds.speed_max_mm_s],
            "hatch_spacing_um": [search_bounds.hatch_min_um, search_bounds.hatch_max_um],
        },
        "baseline": {
            "power_w": baseline_eval["power_w"],
            "scan_speed_mm_s": baseline_eval["scan_speed_mm_s"],
            "hatch_spacing_um": baseline_eval["hatch_spacing_um"],
            "ved_j_mm3": baseline_eval["ved_j_mm3"],
            "build_rate_mm3_s": baseline_eval["build_rate_mm3_s"],
            "relative_density_pct": baseline_eval["relative_density_pct"],
            "tang_lof_index": baseline_eval["tang_lof_index"],
            "regime": baseline_eval["regime"],
            "score": baseline_eval["score"],
        },
        "best_recipe": {
            "power_w": verified_best["power_w"],
            "scan_speed_mm_s": verified_best["scan_speed_mm_s"],
            "hatch_spacing_um": verified_best["hatch_spacing_um"],
            "recommended_strategy": recommended_strategy,
            "ved_j_mm3": verified_best["ved_j_mm3"],
            "build_rate_mm3_s": verified_best["build_rate_mm3_s"],
            "relative_density_pct": verified_best["relative_density_pct"],
            "tang_lof_index": verified_best["tang_lof_index"],
            "keyhole_porosity_pct": verified_best["keyhole_porosity_pct"],
            "regime": verified_best["regime"],
            "width_um": verified_best["width_um"],
            "depth_um": verified_best["depth_um"],
            "peak_temp_k": verified_best["peak_temp_k"],
            "score": verified_best["score"],
        },
        "deltas": {
            "density_gain_pct": round(
                verified_best["relative_density_pct"] - baseline_eval["relative_density_pct"], 2
            ),
            "build_rate_gain_pct": round(
                100.0
                * (verified_best["build_rate_mm3_s"] - baseline_eval["build_rate_mm3_s"])
                / max(baseline_eval["build_rate_mm3_s"], 1e-6),
                1,
            ),
            "score_gain": round(verified_best["score"] - baseline_eval["score"], 3),
        },
        "iterations": iterations,
    }
