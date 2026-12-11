"""Standardized LPBF simulation results and melt-pool regime classification."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any

import numpy as np


class MeltPoolRegime(str, Enum):
    """Process window classification based on melt-pool geometry and energy input."""

    NO_MELTING = "no_melting"
    LACK_OF_FUSION = "lack_of_fusion"
    CONDUCTION = "conduction"
    TRANSITION = "transition"
    KEYHOLING = "keyholing"
    BALLING_RISK = "balling_risk"


@dataclass
class MeltPoolMetrics:
    """Extracted steady-state or peak melt-pool geometric and thermal metrics."""

    width_um: float
    depth_um: float
    length_um: float
    peak_temp_k: float
    cooling_rate_k_s: float
    thermal_gradient_k_m: float
    volumetric_energy_density_j_mm3: float
    linear_energy_density_j_mm: float
    regime: MeltPoolRegime

    @property
    def depth_to_width_ratio(self) -> float:
        return self.depth_um / self.width_um if self.width_um > 0 else 0.0

    @property
    def length_to_width_ratio(self) -> float:
        return self.length_um / self.width_um if self.width_um > 0 else 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "width_um": round(self.width_um, 2),
            "depth_um": round(self.depth_um, 2),
            "length_um": round(self.length_um, 2),
            "depth_to_width_ratio": round(self.depth_to_width_ratio, 3),
            "length_to_width_ratio": round(self.length_to_width_ratio, 3),
            "peak_temp_k": round(self.peak_temp_k, 1),
            "cooling_rate_k_s": round(self.cooling_rate_k_s, 1),
            "thermal_gradient_k_m": round(self.thermal_gradient_k_m, 1),
            "ved_j_mm3": round(self.volumetric_energy_density_j_mm3, 2),
            "led_j_mm": round(self.linear_energy_density_j_mm, 4),
            "regime": self.regime.value,
        }


def classify_melt_pool_regime(
    width_um: float,
    depth_um: float,
    length_um: float,
    peak_temp_k: float,
    layer_thickness_um: float,
    hatch_spacing_um: float,
    liquidus_temp_k: float,
    boiling_temp_k: float,
    normalized_enthalpy: float | None = None,
) -> MeltPoolRegime:
    """Classify LPBF melt-pool operating regime using standard geometric & enthalpy criteria.

    Criteria follow established LPBF process-map heuristics (King et al., Rubenchik et al.):
    - No melting: T_max < T_liquidus or depth/width == 0
    - Lack of fusion: depth < 1.05 * layer_thickness or width < 1.0 * hatch_spacing
    - Keyholing: depth / width > 0.75 or normalized enthalpy > 10.0
    - Balling risk: length / width > 5.0 (Plateau-Rayleigh instability)
    - Transition: 0.50 < depth / width <= 0.75 or normalized enthalpy > 6.0
    - Conduction: stable nominal window
    """
    _ = boiling_temp_k  # retained in signature for FEA/vapor-recoil extensions
    if peak_temp_k < liquidus_temp_k or width_um <= 0.0 or depth_um <= 0.0:
        return MeltPoolRegime.NO_MELTING

    d_over_w = depth_um / width_um
    l_over_w = length_um / width_um

    if depth_um < 1.05 * layer_thickness_um or width_um < 1.0 * hatch_spacing_um:
        return MeltPoolRegime.LACK_OF_FUSION
    if d_over_w > 0.75 or (normalized_enthalpy is not None and normalized_enthalpy > 10.0):
        return MeltPoolRegime.KEYHOLING
    if l_over_w > 5.0:
        return MeltPoolRegime.BALLING_RISK
    if d_over_w > 0.50 or (normalized_enthalpy is not None and normalized_enthalpy > 6.0):
        return MeltPoolRegime.TRANSITION
    return MeltPoolRegime.CONDUCTION


@dataclass
class ThermalField2D:
    """2D gridded temperature slice (top surface XY or transverse YZ cross-section)."""

    axis1_um: np.ndarray
    axis2_um: np.ndarray
    temperature_k: np.ndarray
    axis1_label: str
    axis2_label: str
    plane_name: str


@dataclass
class TransientThermalFrame:
    """Single transient FEA time-step snapshot extracted from ANSYS MAPDL (/POST1)."""

    step_index: int
    time_ms: float
    laser_x_um: float
    laser_y_um: float
    laser_on: bool
    peak_temp_k: float
    top_surface_field: ThermalField2D


@dataclass
class StructuralMetrics:
    """Sequential SOLID185 elastoplastic residual stress and Z-warpage distortion metrics."""

    max_von_mises_mpa: float
    mean_consolidated_stress_mpa: float
    max_distortion_um: float
    max_upward_curl_um: float
    recoater_clearance_ratio: float
    recoater_collision_risk: str  # "low" | "moderate" | "high"

    def to_dict(self) -> dict[str, Any]:
        return {
            "max_von_mises_mpa": round(self.max_von_mises_mpa, 1),
            "mean_consolidated_stress_mpa": round(self.mean_consolidated_stress_mpa, 1),
            "max_distortion_um": round(self.max_distortion_um, 2),
            "max_upward_curl_um": round(self.max_upward_curl_um, 2),
            "recoater_clearance_ratio": round(self.recoater_clearance_ratio, 3),
            "recoater_collision_risk": self.recoater_collision_risk,
        }


@dataclass
class SimulationResult:
    """Unified output container returned by every LPBF solver backend."""

    case_name: str
    backend: str
    material_name: str
    metrics: MeltPoolMetrics | None = None
    structural_metrics: StructuralMetrics | None = None
    top_surface_field: ThermalField2D | None = None
    cross_section_field: ThermalField2D | None = None
    transient_frames: list[TransientThermalFrame] = field(default_factory=list)
    generated_files: list[Path] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    runtime_s: float = 0.0

    def summary_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "case_name": self.case_name,
            "backend": self.backend,
            "material": self.material_name,
            "runtime_s": round(self.runtime_s, 3),
            "generated_files": [str(p) for p in self.generated_files],
            "metadata": self.metadata,
        }
        if self.metrics is not None:
            payload["metrics"] = self.metrics.to_dict()
        if self.structural_metrics is not None:
            payload["structural_metrics"] = self.structural_metrics.to_dict()
        return payload
