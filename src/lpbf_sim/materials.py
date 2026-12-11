"""Temperature-dependent thermophysical material database for LPBF alloys."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

_STEFAN_BOLTZMANN = 5.670374419e-8  # W/(m^2*K^4)
_GAS_CONSTANT_R = 8.314462618  # J/(mol*K)
_ATM_PRESSURE_PA = 101_325.0  # Pa


@dataclass(frozen=True)
class MaterialProperties:
    """Thermophysical properties for an LPBF metallic alloy (SI units)."""

    name: str
    aliases: tuple[str, ...]
    ansys_additive_name: str
    density_kg_m3: float
    solidus_temp_k: float
    liquidus_temp_k: float
    boiling_temp_k: float
    latent_heat_j_kg: float
    default_absorptivity: float
    # Temperature-dependent tables: pairs of (Temperature [K], Property [SI])
    conductivity_table: tuple[tuple[float, float], ...]  # W/(m*K)
    specific_heat_table: tuple[tuple[float, float], ...]  # J/(kg*K)
    molar_mass_kg_mol: float = 0.050
    latent_heat_vaporization_j_kg: float = 7.5e6
    marangoni_k_multiplier: float = 2.2
    # Mechanical properties for sequential SOLID185 residual-stress / warpage FEA
    poisson_ratio: float = 0.32
    youngs_modulus_table: tuple[tuple[float, float], ...] = (
        (298.0, 114e9),
        (1073.0, 72e9),
        (1878.0, 5e9),
        (3600.0, 1e9),
    )
    yield_strength_table: tuple[tuple[float, float], ...] = (
        (298.0, 900e6),
        (1073.0, 300e6),
        (1878.0, 25e6),
        (3600.0, 15e6),
    )
    cte_table: tuple[tuple[float, float], ...] = (
        (298.0, 9.0e-6),
        (1073.0, 10.5e-6),
        (1878.0, 11.5e-6),
        (3600.0, 11.5e-6),
    )

    @property
    def melting_temp_k(self) -> float:
        """Mid-range melting temperature (K)."""
        return 0.5 * (self.solidus_temp_k + self.liquidus_temp_k)

    def conductivity(self, temp_k: float) -> float:
        """Interpolate thermal conductivity k(T) in W/(m*K)."""
        temps, vals = zip(*self.conductivity_table, strict=True)
        return float(np.interp(temp_k, temps, vals))

    def specific_heat(self, temp_k: float) -> float:
        """Interpolate specific heat capacity cp(T) in J/(kg*K)."""
        temps, vals = zip(*self.specific_heat_table, strict=True)
        return float(np.interp(temp_k, temps, vals))

    def effective_specific_heat_table(self) -> tuple[tuple[float, float], ...]:
        """Return cp(T) augmented with apparent latent heat across [T_solidus, T_liquidus]."""
        delta_t = max(self.liquidus_temp_k - self.solidus_temp_k, 10.0)
        latent_spike = self.latent_heat_j_kg / delta_t
        points: dict[float, float] = {t: cp for t, cp in self.specific_heat_table}
        t_mid = self.melting_temp_k
        points[self.solidus_temp_k] = self.specific_heat(self.solidus_temp_k)
        points[t_mid] = self.specific_heat(t_mid) + latent_spike
        points[self.liquidus_temp_k] = self.specific_heat(self.liquidus_temp_k)
        return tuple(sorted(points.items()))

    def powder_conductivity(self, temp_k: float, porosity: float = 0.45) -> float:
        """Estimate effective powder-bed thermal conductivity (Sih & Barlow scaling)."""
        k_solid = self.conductivity(temp_k)
        # Typical LPBF metal powder conductivity is ~1-10% of bulk solid at low T
        factor = max(0.02, (1.0 - porosity) ** 3 * 0.25)
        return k_solid * factor

    def marangoni_conductivity_table(
        self, use_marangoni: bool = True
    ) -> tuple[tuple[float, float], ...]:
        """Return k(T) augmented with effective liquid Marangoni convection above T_liquidus."""
        mult = self.marangoni_k_multiplier if use_marangoni else 1.0
        rows: list[tuple[float, float]] = []
        for temp_k, k_val in self.conductivity_table:
            k_eff = k_val * mult if temp_k >= self.liquidus_temp_k else k_val
            rows.append((temp_k, k_eff))
        # Extend table beyond boiling point so MAPDL interpolation remains well-defined
        t_high = max(self.boiling_temp_k + 1200.0, rows[-1][0] + 500.0)
        rows.append((t_high, rows[-1][1]))
        return tuple(rows)

    def evaporative_heat_flux(self, temp_k: float) -> float:
        """Langmuir / Hertz-Knudsen evaporative heat sink q_evap(T) in W/m^2.

        Uses Clausius-Clapeyron saturation vapor pressure with 0.82 net condensation
        recoil factor (standard LPBF vaporization model).
        """
        if temp_k <= self.liquidus_temp_k:
            return 0.0
        molar_lv_r = self.molar_mass_kg_mol * self.latent_heat_vaporization_j_kg / _GAS_CONSTANT_R
        exponent = molar_lv_r * ((1.0 / self.boiling_temp_k) - (1.0 / temp_k))
        # Clamp exponent to avoid overflow while maintaining steep vaporization barrier
        p_sat = _ATM_PRESSURE_PA * math.exp(min(exponent, 12.0))
        mass_flux = 0.82 * p_sat * math.sqrt(
            self.molar_mass_kg_mol / (2.0 * math.pi * _GAS_CONSTANT_R * temp_k)
        )
        return mass_flux * self.latent_heat_vaporization_j_kg

    def surface_effective_htc_table(
        self,
        h_conv_w_m2k: float,
        emissivity: float,
        ambient_temp_k: float,
        use_radiation: bool = True,
        use_evaporation: bool = True,
    ) -> tuple[tuple[float, float], ...]:
        """Effective top-surface HTC h_eff(T) = h_conv + h_rad(T) + h_evap(T) [W/(m^2*K)].

        Linearized relative to T_amb so h_eff(T)*(T - T_amb) reproduces exact
        convection + Stefan-Boltzmann radiation + Langmuir evaporative cooling in APDL CONV.
        """
        t_b = self.boiling_temp_k
        sample_temps = sorted(
            {
                round(ambient_temp_k, 2),
                round(0.5 * (ambient_temp_k + self.solidus_temp_k), 2),
                round(self.solidus_temp_k, 2),
                round(self.liquidus_temp_k, 2),
                round(0.75 * t_b, 2),
                round(0.86 * t_b, 2),
                round(0.93 * t_b, 2),
                round(0.98 * t_b, 2),
                round(t_b, 2),
                round(t_b + 120.0, 2),
                round(t_b + 300.0, 2),
                round(t_b + 600.0, 2),
                round(t_b + 1200.0, 2),
            }
        )
        table: list[tuple[float, float]] = []
        for temp_k in sample_temps:
            h_tot = float(h_conv_w_m2k)
            if use_radiation and emissivity > 0.0:
                h_rad = (
                    emissivity
                    * _STEFAN_BOLTZMANN
                    * (temp_k**2 + ambient_temp_k**2)
                    * (temp_k + ambient_temp_k)
                )
                h_tot += h_rad
            if use_evaporation and temp_k > self.liquidus_temp_k:
                dt = max(temp_k - ambient_temp_k, 1.0)
                h_evap = self.evaporative_heat_flux(temp_k) / dt
                # Smooth cap at 4.0e6 W/(m^2*K) keeps MAPDL Newton-Raphson well-conditioned
                h_tot += min(h_evap, 4.0e6)
            table.append((temp_k, round(h_tot, 4)))
        return tuple(table)

    def nominal_thermal_diffusivity(self, ref_temp_k: float | None = None) -> float:
        """Thermal diffusivity alpha = k / (rho * cp) in m^2/s evaluated near reference T."""
        t_eval = ref_temp_k if ref_temp_k is not None else 0.75 * self.melting_temp_k
        k = self.conductivity(t_eval)
        cp = self.specific_heat(t_eval)
        return k / (self.density_kg_m3 * cp)


_MATERIALS: tuple[MaterialProperties, ...] = (
    MaterialProperties(
        name="Ti-6Al-4V",
        aliases=("ti64", "ti-6al-4v", "ti6al4v"),
        ansys_additive_name="Ti64",
        density_kg_m3=4430.0,
        solidus_temp_k=1878.0,
        liquidus_temp_k=1928.0,
        boiling_temp_k=3560.0,
        latent_heat_j_kg=286_000.0,
        default_absorptivity=0.38,
        molar_mass_kg_mol=0.04787,
        latent_heat_vaporization_j_kg=8.89e6,
        marangoni_k_multiplier=2.2,
        poisson_ratio=0.34,
        youngs_modulus_table=(
            (298.0, 114.0e9),
            (673.0, 98.0e9),
            (1073.0, 72.0e9),
            (1473.0, 35.0e9),
            (1878.0, 5.0e9),
            (3600.0, 1.0e9),
        ),
        yield_strength_table=(
            (298.0, 950.0e6),
            (673.0, 720.0e6),
            (1073.0, 320.0e6),
            (1473.0, 75.0e6),
            (1878.0, 25.0e6),
            (3600.0, 15.0e6),
        ),
        cte_table=(
            (298.0, 8.8e-6),
            (673.0, 9.4e-6),
            (1073.0, 10.2e-6),
            (1473.0, 11.0e-6),
            (1878.0, 11.5e-6),
            (3600.0, 11.5e-6),
        ),
        conductivity_table=(
            (298.0, 6.7),
            (573.0, 10.1),
            (873.0, 14.2),
            (1173.0, 18.6),
            (1473.0, 22.8),
            (1878.0, 27.0),
            (1928.0, 33.4),
            (2500.0, 35.0),
        ),
        specific_heat_table=(
            (298.0, 526.0),
            (573.0, 562.0),
            (873.0, 620.0),
            (1173.0, 675.0),
            (1473.0, 710.0),
            (1878.0, 750.0),
            (1928.0, 830.0),
            (2500.0, 830.0),
        ),
    ),
    MaterialProperties(
        name="IN718",
        aliases=("in718", "inconel718", "inconel-718", "in-718"),
        ansys_additive_name="IN718",
        density_kg_m3=8190.0,
        solidus_temp_k=1533.0,
        liquidus_temp_k=1609.0,
        boiling_temp_k=3190.0,
        latent_heat_j_kg=210_000.0,
        default_absorptivity=0.36,
        molar_mass_kg_mol=0.0580,
        latent_heat_vaporization_j_kg=6.35e6,
        marangoni_k_multiplier=2.2,
        poisson_ratio=0.29,
        youngs_modulus_table=(
            (298.0, 200.0e9),
            (673.0, 179.0e9),
            (1073.0, 152.0e9),
            (1373.0, 100.0e9),
            (1533.0, 8.0e9),
            (3300.0, 1.0e9),
        ),
        yield_strength_table=(
            (298.0, 1030.0e6),
            (673.0, 910.0e6),
            (1073.0, 750.0e6),
            (1373.0, 210.0e6),
            (1533.0, 30.0e6),
            (3300.0, 15.0e6),
        ),
        cte_table=(
            (298.0, 13.0e-6),
            (673.0, 14.2e-6),
            (1073.0, 15.6e-6),
            (1533.0, 16.8e-6),
            (3300.0, 16.8e-6),
        ),
        conductivity_table=(
            (298.0, 11.4),
            (573.0, 15.7),
            (873.0, 20.4),
            (1173.0, 24.9),
            (1533.0, 28.5),
            (1609.0, 30.8),
            (2400.0, 32.0),
        ),
        specific_heat_table=(
            (298.0, 435.0),
            (573.0, 481.0),
            (873.0, 535.0),
            (1173.0, 600.0),
            (1533.0, 650.0),
            (1609.0, 720.0),
            (2400.0, 720.0),
        ),
    ),
    MaterialProperties(
        name="SS316L",
        aliases=("316l", "ss316l", "ss-316l", "316l-ss"),
        ansys_additive_name="316L",
        density_kg_m3=7990.0,
        solidus_temp_k=1648.0,
        liquidus_temp_k=1673.0,
        boiling_temp_k=3090.0,
        latent_heat_j_kg=270_000.0,
        default_absorptivity=0.35,
        molar_mass_kg_mol=0.05585,
        latent_heat_vaporization_j_kg=6.10e6,
        marangoni_k_multiplier=2.2,
        poisson_ratio=0.30,
        youngs_modulus_table=(
            (298.0, 193.0e9),
            (673.0, 168.0e9),
            (1073.0, 134.0e9),
            (1473.0, 60.0e9),
            (1648.0, 8.0e9),
            (3200.0, 1.0e9),
        ),
        yield_strength_table=(
            (298.0, 480.0e6),
            (673.0, 340.0e6),
            (1073.0, 210.0e6),
            (1473.0, 65.0e6),
            (1648.0, 25.0e6),
            (3200.0, 15.0e6),
        ),
        cte_table=(
            (298.0, 16.0e-6),
            (673.0, 17.6e-6),
            (1073.0, 19.0e-6),
            (1648.0, 20.2e-6),
            (3200.0, 20.2e-6),
        ),
        conductivity_table=(
            (298.0, 14.0),
            (573.0, 18.2),
            (873.0, 22.6),
            (1173.0, 26.8),
            (1648.0, 31.5),
            (1673.0, 32.5),
            (2400.0, 34.0),
        ),
        specific_heat_table=(
            (298.0, 490.0),
            (573.0, 530.0),
            (873.0, 580.0),
            (1173.0, 630.0),
            (1648.0, 690.0),
            (1673.0, 790.0),
            (2400.0, 790.0),
        ),
    ),
    MaterialProperties(
        name="AlSi10Mg",
        aliases=("alsi10mg", "al-si10-mg"),
        ansys_additive_name="AlSi10Mg",
        density_kg_m3=2670.0,
        solidus_temp_k=830.0,
        liquidus_temp_k=869.0,
        boiling_temp_k=2740.0,
        latent_heat_j_kg=389_000.0,
        default_absorptivity=0.25,
        molar_mass_kg_mol=0.02698,
        latent_heat_vaporization_j_kg=10.5e6,
        marangoni_k_multiplier=1.8,
        poisson_ratio=0.33,
        youngs_modulus_table=(
            (298.0, 70.0e9),
            (473.0, 62.0e9),
            (673.0, 46.0e9),
            (830.0, 5.0e9),
            (2800.0, 0.5e9),
        ),
        yield_strength_table=(
            (298.0, 240.0e6),
            (473.0, 185.0e6),
            (673.0, 65.0e6),
            (830.0, 20.0e6),
            (2800.0, 10.0e6),
        ),
        cte_table=(
            (298.0, 20.5e-6),
            (473.0, 22.0e-6),
            (673.0, 23.8e-6),
            (830.0, 25.0e-6),
            (2800.0, 25.0e-6),
        ),
        conductivity_table=(
            (298.0, 119.0),
            (473.0, 132.0),
            (673.0, 145.0),
            (830.0, 155.0),
            (869.0, 95.0),
            (1500.0, 100.0),
        ),
        specific_heat_table=(
            (298.0, 910.0),
            (473.0, 980.0),
            (673.0, 1050.0),
            (830.0, 1120.0),
            (869.0, 1150.0),
            (1500.0, 1150.0),
        ),
    ),
)


class MaterialLibrary:
    """Registry of standard LPBF alloys."""

    _BY_ALIAS: dict[str, MaterialProperties] = {
        alias: mat for mat in _MATERIALS for alias in (*mat.aliases, mat.name.lower())
    }

    @classmethod
    def get(cls, name: str) -> MaterialProperties:
        key = name.strip().lower()
        if key not in cls._BY_ALIAS:
            supported = ", ".join(m.name for m in _MATERIALS)
            raise KeyError(f"Unknown material '{name}'. Supported materials: {supported}")
        return cls._BY_ALIAS[key]

    @classmethod
    def list_materials(cls) -> list[MaterialProperties]:
        return list(_MATERIALS)
