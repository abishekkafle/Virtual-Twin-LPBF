"""Pure-Python Eagar-Tsai analytical moving Gaussian heat-source LPBF solver.

Provides fast, license-free melt-pool predictions (width, depth, length, thermal gradient,
cooling rate, and 2D thermal slices) for rapid process-window screening and GitHub CI.

Reference:
    Eagar, T. W., & Tsai, N. S. (1983). Temperature fields produced by traveling
    distributed heat sources. Welding Journal, 62(12), 346s-355s.
"""

from __future__ import annotations

import math
import time
from pathlib import Path

import numpy as np

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary, MaterialProperties
from lpbf_sim.results import (
    MeltPoolMetrics,
    SimulationResult,
    ThermalField2D,
    classify_melt_pool_regime,
)
from lpbf_sim.solvers.base import BaseSolver


class AnalyticalEagarTsaiSolver(BaseSolver):
    """Vectorized Eagar-Tsai moving Gaussian heat-source solver."""

    backend_name = "analytical"

    def __init__(
        self,
        n_quad: int = 160,
        xy_grid: tuple[int, int] = (121, 81),
        yz_grid: tuple[int, int] = (81, 61),
    ) -> None:
        self.n_quad = n_quad
        self.xy_grid = xy_grid
        self.yz_grid = yz_grid

    def _effective_properties(
        self, material: MaterialProperties, t0: float
    ) -> tuple[float, float, float]:
        """Return (rho, cp_eff, alpha) evaluated at reference temperature with latent heat."""
        t_ref = 0.5 * (t0 + material.liquidus_temp_k)
        k = material.conductivity(t_ref)
        cp = material.specific_heat(t_ref)
        # Sensible + distributed latent heat adjustment for realistic melt-pool size
        cp_eff = cp + material.latent_heat_j_kg / max(material.liquidus_temp_k - t0, 100.0)
        rho = material.density_kg_m3
        alpha = k / (rho * cp_eff)
        return rho, cp_eff, alpha

    def _evaluate_temperature(
        self,
        xi_m: np.ndarray,
        y_m: np.ndarray,
        z_m: np.ndarray,
        power_w: float,
        absorptivity: float,
        speed_m_s: float,
        sigma_m: float,
        rho: float,
        cp_eff: float,
        alpha: float,
        t0_k: float,
        t_max_s: float,
    ) -> np.ndarray:
        """Evaluate Eagar-Tsai temperature field T(xi, y, z) using singularity-free u=sqrt(tau).

        With tau = u^2, dtau / sqrt(tau) = 2 du, removing the 1/sqrt(tau) singularity at tau=0.
        Uses stretched quadrature in u to resolve both early-time peak and long-time tail.
        """
        u_max = math.sqrt(max(t_max_s, 1e-6))
        # Clustered quadrature nodes near u = 0 via cubic mapping s -> u_max * s^3
        s_nodes, s_weights = np.polynomial.legendre.leggauss(self.n_quad)
        s = 0.5 * (s_nodes + 1.0)
        ds = 0.5 * s_weights
        u = u_max * (s**3)
        du = 3.0 * u_max * (s**2) * ds

        tau = np.maximum(u**2, 1e-18)  # shape (Q,)
        denom_xy = 4.0 * alpha * tau + 2.0 * sigma_m**2  # shape (Q,)
        denom_z = 4.0 * alpha * tau  # shape (Q,)
        weight = (2.0 * du) / (2.0 * alpha * tau + sigma_m**2)  # shape (Q,)

        # Broadcast over spatial array shape (...) x (Q,)
        xi = np.asarray(xi_m, dtype=np.float64)[..., None]
        y = np.asarray(y_m, dtype=np.float64)[..., None]
        z = np.asarray(z_m, dtype=np.float64)[..., None]

        arg = -(((xi + speed_m_s * tau) ** 2 + y**2) / denom_xy + (z**2) / denom_z)
        # Prevent underflow warnings for deep negative exponents
        integrand = np.where(arg > -700.0, np.exp(np.maximum(arg, -700.0)), 0.0)
        integral = np.tensordot(integrand, weight, axes=([-1], [0]))

        prefactor = (absorptivity * power_w) / (
            math.pi * rho * cp_eff * math.sqrt(4.0 * math.pi * alpha)
        )
        return t0_k + prefactor * integral

    def run(self, config: SimulationConfig, output_dir: Path) -> SimulationResult:
        t_start = time.perf_counter()
        output_dir.mkdir(parents=True, exist_ok=True)

        material = MaterialLibrary.get(config.material)
        t0 = config.process.preheat_temp_k
        rho, cp_eff, alpha = self._effective_properties(material, t0)

        power_w = config.laser.power_w
        absorptivity = config.laser.absorptivity
        speed_m_s = config.laser.scan_speed_m_s
        sigma_m = config.laser.gaussian_sigma_m

        # Quasi-steady interaction duration along the track
        t_max_s = max(config.scan.track_length_m / speed_m_s, 30.0 * sigma_m / speed_m_s)

        # Adaptive domain window around moving laser center (xi = 0, y = 0, z = 0)
        # Scale window dynamically with beam radius and thermal diffusion length
        diff_len = math.sqrt(alpha * t_max_s)
        x_back = max(6.0 * config.laser.beam_radius_m, 4.0 * diff_len, 450e-6)
        x_front = max(2.5 * config.laser.beam_radius_m, 150e-6)
        y_half = max(3.5 * config.laser.beam_radius_m, 2.2 * diff_len, 220e-6)
        z_max = max(3.0 * config.laser.beam_radius_m, 2.0 * diff_len, 200e-6)

        nx, ny = self.xy_grid
        ny_cs, nz_cs = self.yz_grid

        # 1) Top surface slice (XY at z = 0)
        xi_1d = np.linspace(-x_back, x_front, nx)
        y_1d = np.linspace(-y_half, y_half, ny)
        xi_grid, y_grid = np.meshgrid(xi_1d, y_1d, indexing="ij")
        z_zero = np.zeros_like(xi_grid)

        t_xy = self._evaluate_temperature(
            xi_grid,
            y_grid,
            z_zero,
            power_w,
            absorptivity,
            speed_m_s,
            sigma_m,
            rho,
            cp_eff,
            alpha,
            t0,
            t_max_s,
        )

        # Locate xi coordinate of maximum centerline temperature for transverse YZ cross-section
        center_y_idx = ny // 2
        centerline_t = t_xy[:, center_y_idx]
        peak_idx = int(np.argmax(centerline_t))
        xi_peak_m = float(xi_1d[peak_idx])
        peak_temp_k = float(np.max(t_xy))

        # 2) Longitudinal centerline XZ slice (y = 0) to locate true maximum melt-pool depth
        # In moving heat sources, max depth occurs behind the beam center due to thermal diffusion.
        t_liq = material.liquidus_temp_k
        z_cs = np.linspace(0.0, z_max, nz_cs)
        xi_xz_grid, z_xz_grid = np.meshgrid(xi_1d, z_cs, indexing="ij")
        y_zero = np.zeros_like(xi_xz_grid)
        t_xz = self._evaluate_temperature(
            xi_xz_grid,
            y_zero,
            z_xz_grid,
            power_w,
            absorptivity,
            speed_m_s,
            sigma_m,
            rho,
            cp_eff,
            alpha,
            t0,
            t_max_s,
        )

        molten_xz = t_xz >= t_liq
        if np.any(molten_xz):
            deepest_z_per_xi = np.where(molten_xz, z_xz_grid, 0.0).max(axis=1)
            deepest_xi_idx = int(np.argmax(deepest_z_per_xi))
            xi_slice_m = float(xi_1d[deepest_xi_idx])
            depth_um = float(deepest_z_per_xi[deepest_xi_idx] * 1e6)
        else:
            xi_slice_m = xi_peak_m
            depth_um = 0.0

        # 3) Transverse cross-section (YZ at xi = xi_slice_m where melt pool reaches max depth)
        y_cs = np.linspace(-y_half, y_half, ny_cs)
        y_cs_grid, z_cs_grid = np.meshgrid(y_cs, z_cs, indexing="ij")
        xi_cs_grid = np.full_like(y_cs_grid, xi_slice_m)

        t_yz = self._evaluate_temperature(
            xi_cs_grid,
            y_cs_grid,
            z_cs_grid,
            power_w,
            absorptivity,
            speed_m_s,
            sigma_m,
            rho,
            cp_eff,
            alpha,
            t0,
            t_max_s,
        )

        # Extract melt-pool width & length from top surface (T >= T_liquidus)
        molten_xy = t_xy >= t_liq

        if np.any(molten_xy):
            molten_x_coords = xi_grid[molten_xy]
            molten_y_coords = y_grid[molten_xy]
            length_um = float((molten_x_coords.max() - molten_x_coords.min()) * 1e6)
            width_um = float((molten_y_coords.max() - molten_y_coords.min()) * 1e6)
        else:
            length_um = 0.0
            width_um = 0.0

        # Normalized enthalpy Delta_H / h_s (King et al., 2014) for keyholing assessment
        h_s = rho * cp_eff * max(material.melting_temp_k - t0, 100.0)
        r_beam = config.laser.beam_radius_m
        normalized_enthalpy = (absorptivity * power_w) / (
            math.pi * h_s * math.sqrt(alpha * speed_m_s * (r_beam**3))
        )

        # Estimate solidification thermal gradient G [K/m] & cooling rate R = G * v [K/s]
        # at the trailing solid-liquid boundary along the centerline
        dtdx = np.gradient(centerline_t, xi_1d)
        if np.any(centerline_t >= t_liq):
            molten_indices = np.where(centerline_t >= t_liq)[0]
            tail_idx = int(molten_indices[0])
            thermal_gradient_k_m = float(abs(dtdx[tail_idx]))
        else:
            thermal_gradient_k_m = float(np.max(np.abs(dtdx)))
        cooling_rate_k_s = thermal_gradient_k_m * speed_m_s

        regime = classify_melt_pool_regime(
            width_um=width_um,
            depth_um=depth_um,
            length_um=length_um,
            peak_temp_k=peak_temp_k,
            layer_thickness_um=config.process.layer_thickness_um,
            hatch_spacing_um=config.process.hatch_spacing_um,
            liquidus_temp_k=material.liquidus_temp_k,
            boiling_temp_k=material.boiling_temp_k,
            normalized_enthalpy=normalized_enthalpy,
        )

        metrics = MeltPoolMetrics(
            width_um=width_um,
            depth_um=depth_um,
            length_um=length_um,
            peak_temp_k=peak_temp_k,
            cooling_rate_k_s=cooling_rate_k_s,
            thermal_gradient_k_m=thermal_gradient_k_m,
            volumetric_energy_density_j_mm3=config.volumetric_energy_density_j_mm3,
            linear_energy_density_j_mm=config.linear_energy_density_j_mm,
            regime=regime,
        )

        top_field = ThermalField2D(
            axis1_um=xi_1d * 1e6,
            axis2_um=y_1d * 1e6,
            temperature_k=t_xy,
            axis1_label="Scan Direction ξ (µm)",
            axis2_label="Transverse Y (µm)",
            plane_name="XY Top Surface (z = 0)",
        )
        cs_field = ThermalField2D(
            axis1_um=y_cs * 1e6,
            axis2_um=z_cs * 1e6,
            temperature_k=t_yz,
            axis1_label="Transverse Y (µm)",
            axis2_label="Depth Z (µm)",
            plane_name=f"YZ Cross-Section (ξ = {xi_slice_m * 1e6:.1f} µm)",
        )

        elapsed = time.perf_counter() - t_start
        return SimulationResult(
            case_name=config.name,
            backend=self.backend_name,
            material_name=material.name,
            metrics=metrics,
            top_surface_field=top_field,
            cross_section_field=cs_field,
            metadata={
                "model": "Eagar-Tsai moving Gaussian heat source",
                "effective_diffusivity_m2_s": round(alpha, 9),
                "effective_cp_j_kgk": round(cp_eff, 2),
                "normalized_enthalpy": round(normalized_enthalpy, 2),
                "max_depth_xi_um": round(xi_slice_m * 1e6, 2),
                "quasi_steady_time_ms": round(t_max_s * 1e3, 4),
            },
            runtime_s=elapsed,
        )
