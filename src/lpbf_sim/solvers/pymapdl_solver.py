"""ANSYS MAPDL / PyMAPDL mesoscale LPBF transient thermal solver and APDL deck generator.

Supports two execution modes:
1. Offline APDL generation (`export_apdl_only=True`): produces a complete, self-contained
   ANSYS APDL macro (`.mac`) + scan-path CSV for HPC batch submission, inspection, or CI.
2. Live PyMAPDL execution (`export_apdl_only=False`): drives a headless ANSYS MAPDL
   instance via `ansys-mapdl-core` (tested with ANSYS 2023 R1), solves the nonlinear
   moving-heat-source transient problem step-by-step with live progress callbacks,
   extracts true 3D nodal temperatures, builds XY top-surface & YZ cross-section slices,
   and saves optional VTK mesh output.
"""

from __future__ import annotations

import csv
import math
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
from scipy.interpolate import griddata

from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary, MaterialProperties
from lpbf_sim.results import (
    MeltPoolMetrics,
    SimulationResult,
    StructuralMetrics,
    ThermalField2D,
    TransientThermalFrame,
    classify_melt_pool_regime,
)
from lpbf_sim.scan_path import ScanPath, generate_scan_path
from lpbf_sim.solvers.base import BaseSolver

ProgressCallback = Callable[[float, str], None]
CancelCheck = Callable[[], bool]


class PyMapdlSolver(BaseSolver):
    """ANSYS MAPDL transient thermal solver with moving Goldak/Gaussian heat source."""

    backend_name = "pymapdl"

    def _fidelity_mesh_and_steps(self, config: SimulationConfig) -> tuple[float, float, int]:
        """Return (fine_mesh_m, coarse_mesh_m, max_steps) tuned to selected fidelity preset."""
        preset = config.ansys.fidelity
        if preset == "fast":
            fine = 70e-6 if config.ansys.coupled_structural else 50e-6
            return (
                max(config.domain.fine_mesh_m, fine),
                max(config.domain.coarse_mesh_um * 1e-6, 160e-6),
                18,
            )
        if preset == "standard":
            return (
                max(config.domain.fine_mesh_m, 35e-6),
                max(config.domain.coarse_mesh_um * 1e-6, 110e-6),
                32,
            )
        return (
            config.domain.fine_mesh_m,
            config.domain.coarse_mesh_um * 1e-6,
            60,
        )

    def _effective_penetration_depth_m(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
    ) -> tuple[float, float]:
        """Return (effective_penetration_depth_m, normalized_enthalpy).

        Uses King et al. (2014) normalized enthalpy Delta_H / h_s to scale the Goldak
        optical/keyhole penetration depth in transition and keyhole regimes.
        """
        laser = config.laser
        proc = config.process
        r_beam = laser.beam_radius_m

        t_ref = 0.5 * (proc.preheat_temp_k + material.liquidus_temp_k)
        k_ref = material.conductivity(t_ref)
        cp_ref = material.specific_heat(t_ref) + material.latent_heat_j_kg / max(
            material.liquidus_temp_k - proc.preheat_temp_k, 100.0
        )
        rho = material.density_kg_m3
        alpha = k_ref / (rho * cp_ref)
        h_s = rho * cp_ref * max(material.melting_temp_k - proc.preheat_temp_k, 100.0)
        norm_enthalpy = (laser.absorptivity * laser.power_w) / (
            math.pi * h_s * math.sqrt(alpha * laser.scan_speed_m_s * (r_beam**3))
        )

        if laser.penetration_depth_um is not None:
            return laser.penetration_depth_um * 1e-6, norm_enthalpy

        b_base = max(1.5 * proc.layer_thickness_m, 0.75 * r_beam)
        if config.ansys.use_keyhole_scaling and norm_enthalpy > 3.5:
            scale = 1.0 + 0.28 * ((norm_enthalpy - 3.5) ** 0.75)
            b_eff = min(
                b_base * scale,
                6.0 * proc.layer_thickness_m,
                0.55 * config.domain.substrate_height_m,
            )
            return b_eff, norm_enthalpy
        return b_base, norm_enthalpy

    def _prep_apdl_lines(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        fine_mesh_m: float,
        coarse_mesh_m: float,
        include_clear: bool = True,
    ) -> list[str]:
        """Build APDL preprocessing & solution-setup lines (SI units)."""
        dom = config.domain
        proc = config.process
        laser = config.laser
        ansys_cfg = config.ansys

        r_beam = laser.beam_radius_m
        pen_depth, _ = self._effective_penetration_depth_m(config, material)
        a_axis = r_beam
        b_axis = pen_depth
        cf_axis = r_beam
        cr_axis = 2.0 * r_beam

        k_table = material.marangoni_conductivity_table(use_marangoni=ansys_cfg.use_marangoni_k)
        eff_cp_table = material.effective_specific_heat_table()
        htc_table = material.surface_effective_htc_table(
            h_conv_w_m2k=proc.convection_coeff_w_m2k,
            emissivity=proc.emissivity,
            ambient_temp_k=proc.ambient_temp_k,
            use_radiation=ansys_cfg.use_radiation_evaporation,
            use_evaporation=ansys_cfg.use_radiation_evaporation,
        )
        rho_powder = material.density_kg_m3 * (1.0 - proc.powder_porosity)
        n_layers_fea = max(1, min(config.scan.num_layers, 3))

        nx = max(12, min(60, int(round(dom.length_m / fine_mesh_m))))
        ny = max(10, min(40, int(round(dom.width_m / fine_mesh_m))))
        h_haz = min(120e-6, 0.35 * dom.substrate_height_m)
        h_base = dom.substrate_height_m - h_haz
        nz_base = max(3, min(8, int(round(h_base / coarse_mesh_m))))
        nz_haz = 4 if ansys_cfg.fidelity == "fast" else 6
        nz_lay = 2

        lines: list[str] = [
            "! ===========================================================================",
            f"! LPBF Mesoscale Transient Thermal Simulation: {config.name}",
            f"! Material: {material.name} | Heat Source: {laser.heat_source_model.upper()}",
            f"! Power: {laser.power_w:.1f} W | Speed: {laser.scan_speed_mm_s:.1f} mm/s | "
            f"Beam Dia: {laser.beam_diameter_um:.1f} um",
            "! Generated automatically by lpbf-sim (SI units: m, kg, s, K, W)",
            "! ===========================================================================",
        ]
        if include_clear:
            lines.append("/CLEAR,NOSTART")

        lines.extend(
            [
                f"/TITLE,LPBF_{config.name}",
                "/UNITS,SI",
                "/PREP7",
                "",
                "! --- 1. Geometric & Process Parameters (SI) ---",
                f"L_DOM = {dom.length_m:.6e}",
                f"W_DOM = {dom.width_m:.6e}",
                f"H_SUB = {dom.substrate_height_m:.6e}",
                f"H_HAZ = {h_haz:.6e}",
                f"H_BASE = {h_base:.6e}",
                f"T_LAY = {proc.layer_thickness_m:.6e}",
                f"N_LAY = {n_layers_fea}",
                "H_TOT = H_SUB + N_LAY*T_LAY",
                f"NX_DIV = {nx}",
                f"NY_DIV = {ny}",
                f"NZ_BASE = {nz_base}",
                f"NZ_HAZ = {nz_haz}",
                f"NZ_LAY = {nz_lay}",
                f"T_PREHEAT = {proc.preheat_temp_k:.2f}",
                f"T_AMB = {proc.ambient_temp_k:.2f}",
                f"T_LIQ = {material.liquidus_temp_k:.2f}",
                f"H_CONV = {proc.convection_coeff_w_m2k:.3f}",
                f"EMISS = {proc.emissivity:.3f}",
                f"P_LASER = {laser.power_w:.3f}",
                f"ETA_ABS = {laser.absorptivity:.4f}",
                f"R_BEAM = {r_beam:.6e}",
                f"A_GOLD = {a_axis:.6e}",
                f"B_GOLD = {b_axis:.6e}",
                f"CF_GOLD = {cf_axis:.6e}",
                f"CR_GOLD = {cr_axis:.6e}",
                "F_FRONT = 0.600",
                "F_REAR = 1.400",
                "PI_VAL = ACOS(-1)",
                "",
                "! --- 2. Element Type ---",
                f"ET,1,{ansys_cfg.element_type}",
                "",
                "! --- 3. Temperature-Dependent Solid Material (MAT 1) ---",
                f"MP,DENS,1,{material.density_kg_m3:.2f}",
                "MPTEMP",
            ]
        )

        for idx, (temp_k, _) in enumerate(k_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (_, k_val) in enumerate(k_table, start=1):
            lines.append(f"MPDATA,KXX,1,{idx},{k_val:.4f}")

        lines.append("MPTEMP")
        for idx, (temp_k, _) in enumerate(eff_cp_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (_, cp_val) in enumerate(eff_cp_table, start=1):
            lines.append(f"MPDATA,C,1,{idx},{cp_val:.2f}")

        lines.extend(
            [
                "",
                "! --- 4. Powder-Bed Effective Material (MAT 2) ---",
                f"MP,DENS,2,{rho_powder:.2f}",
                "MPTEMP",
            ]
        )
        for idx, (temp_k, _) in enumerate(k_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (temp_k, k_val) in enumerate(k_table, start=1):
            # Loose powder conducts poorly below solidus; once melted (>= liquidus),
            # coalesced liquid metal transitions to dense (Marangoni-enhanced) k_eff.
            k_eff = (
                k_val
                if temp_k >= material.liquidus_temp_k
                else material.powder_conductivity(temp_k, proc.powder_porosity)
            )
            lines.append(f"MPDATA,KXX,2,{idx},{k_eff:.4f}")
        lines.append("MPTEMP")
        for idx, (temp_k, _) in enumerate(eff_cp_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (_, cp_val) in enumerate(eff_cp_table, start=1):
            lines.append(f"MPDATA,C,2,{idx},{cp_val:.2f}")

        lines.extend(
            [
                "",
                "! --- 5. Domain Geometry (Graded Substrate + HAZ + Powder Layers) ---",
                "BLOCK,0,L_DOM,0,W_DOM,0,H_BASE",
                "BLOCK,0,L_DOM,0,W_DOM,H_BASE,H_SUB",
            ]
        )
        for layer_idx in range(n_layers_fea):
            z0 = dom.substrate_height_m + layer_idx * proc.layer_thickness_m
            z1 = z0 + proc.layer_thickness_m
            lines.append(f"BLOCK,0,L_DOM,0,W_DOM,{z0:.6e},{z1:.6e}")

        lines.extend(
            [
                "VGLUE,ALL",
                "",
                "! --- 6. Conformal Mapped Hexahedral Meshing (Fine Melt-Pool HAZ) ---",
                "LSEL,S,LENGTH,,L_DOM*0.99,L_DOM*1.01",
                "LESIZE,ALL,,,NX_DIV",
                "LSEL,S,LENGTH,,W_DOM*0.99,W_DOM*1.01",
                "LESIZE,ALL,,,NY_DIV",
                "LSEL,S,LENGTH,,H_BASE*0.99,H_BASE*1.01",
                "LESIZE,ALL,,,NZ_BASE",
                "LSEL,S,LENGTH,,H_HAZ*0.99,H_HAZ*1.01",
                "LESIZE,ALL,,,NZ_HAZ",
                "LSEL,S,LENGTH,,T_LAY*0.99,T_LAY*1.01",
                "LESIZE,ALL,,,NZ_LAY",
                "ALLSEL,ALL",
                "MSHAPE,0,3D",
                "MSHKEY,1",
                "VSEL,S,LOC,Z,0,H_SUB",
                "MAT,1",
                "VMESH,ALL",
                "VSEL,S,LOC,Z,H_SUB,H_TOT",
                "MAT,2",
                "VMESH,ALL",
                "ALLSEL,ALL",
                "FINISH",
                "",
                "! --- 7. Transient Thermal Solution Setup ---",
                "/SOLU",
                "ANTYPE,TRANS",
                "TRNOPT,FULL",
                "NROPT,FULL",
                "AUTOTS,ON",
                "KBC,1",
                "TOFFST,0",
                "STEF,5.670374419e-8",
                "IC,ALL,TEMP,T_PREHEAT",
                "NSEL,S,LOC,Z,0",
                "D,ALL,TEMP,T_PREHEAT",
                "ALLSEL,ALL",
            ]
        )

        if ansys_cfg.use_radiation_evaporation:
            lines.extend(
                [
                    "! Top-surface HTC table: convection + radiation + Langmuir evaporation",
                    f"*DIM,H_EFF_TBL,TABLE,{len(htc_table)},1,1,TEMP",
                ]
            )
            for idx, (t_row, h_row) in enumerate(htc_table, start=1):
                lines.append(f"H_EFF_TBL({idx},0) = {t_row:.2f}")
                lines.append(f"H_EFF_TBL({idx},1) = {h_row:.4f}")
            lines.extend(
                [
                    "NSEL,S,LOC,Z,H_TOT",
                    "SF,ALL,CONV,%H_EFF_TBL%,T_AMB",
                    "ALLSEL,ALL",
                ]
            )
        else:
            lines.extend(
                [
                    "NSEL,S,LOC,Z,H_TOT",
                    "SF,ALL,CONV,H_CONV,T_AMB",
                    "ALLSEL,ALL",
                ]
            )

        if ansys_cfg.use_birth_death:
            lines.extend(
                [
                    "ESEL,S,CENT,Z,H_SUB,H_TOT",
                    "EKILL,ALL",
                    "ALLSEL,ALL",
                ]
            )
        return lines

    def _step_apdl_lines(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        t_val: float,
        xl: float,
        yl: float,
        zl: float,
        laser_on: bool,
        layer_idx: int,
        prev_layer: int,
        fine_mesh_m: float,
        step_power_w: float | None = None,
    ) -> list[str]:
        """Build APDL lines for a single moving-laser transient load step."""
        dom = config.domain
        proc = config.process
        laser = config.laser
        eff_power_w = laser.power_w if step_power_w is None else max(0.0, step_power_w)
        r_beam = laser.beam_radius_m
        pen_depth, _ = self._effective_penetration_depth_m(config, material)
        a_axis = r_beam
        b_axis = pen_depth
        cf_axis = r_beam
        cr_axis = 2.0 * r_beam
        rad_cutoff = max(3.0 * r_beam, 2.2 * fine_mesh_m)
        z_cutoff = max(2.5 * pen_depth, 2.2 * proc.layer_thickness_m)

        q_coeff_front = (6.0 * math.sqrt(3.0) * 0.6 * laser.absorptivity * eff_power_w) / (
            a_axis * b_axis * cf_axis * math.pi * math.sqrt(math.pi)
        )
        q_coeff_rear = (6.0 * math.sqrt(3.0) * 1.4 * laser.absorptivity * eff_power_w) / (
            a_axis * b_axis * cr_axis * math.pi * math.sqrt(math.pi)
        )

        lines: list[str] = []
        if config.ansys.use_birth_death and layer_idx != prev_layer:
            z_lo = dom.substrate_height_m + layer_idx * proc.layer_thickness_m
            z_hi = z_lo + proc.layer_thickness_m
            conv_spec = "%H_EFF_TBL%" if config.ansys.use_radiation_evaporation else "H_CONV"
            lines.extend(
                [
                    f"ESEL,S,CENT,Z,{z_lo:.6e},{z_hi:.6e}",
                    "EALIVE,ALL",
                    "ALLSEL,ALL",
                    "SFDELE,ALL,CONV",
                    f"NSEL,S,LOC,Z,{z_hi:.6e}",
                    f"SF,ALL,CONV,{conv_spec},T_AMB",
                    "ALLSEL,ALL",
                ]
            )

        lines.append(f"TIME,{t_val:.6e}")
        lines.append("BFEDELE,ALL,HGEN")

        if laser_on:
            lines.extend(
                [
                    f"XL = {xl:.6e}",
                    f"YL = {yl:.6e}",
                    f"ZL = {zl:.6e}",
                    f"ESEL,S,CENT,X,XL-{rad_cutoff:.6e},XL+{rad_cutoff:.6e}",
                    f"ESEL,R,CENT,Y,YL-{rad_cutoff:.6e},YL+{rad_cutoff:.6e}",
                    f"ESEL,R,CENT,Z,ZL-{z_cutoff:.6e},ZL",
                    "*GET,E_CNT,ELEM,0,COUNT",
                    "*IF,E_CNT,GT,0,THEN",
                    "  E_CUR = 0",
                    "  *DO,I_EL,1,E_CNT",
                    "    E_CUR = ELNEXT(E_CUR)",
                    "    DX = CENTRX(E_CUR) - XL",
                    "    DY = CENTRY(E_CUR) - YL",
                    "    DZ = ZL - CENTRZ(E_CUR)",
                ]
            )
            if laser.heat_source_model == "goldak":
                goldak_f = (
                    f"      Q_VOL = {q_coeff_front:.6e}"
                    "*EXP(-3*(DX/CF_GOLD)**2-3*(DY/A_GOLD)**2-3*(DZ/B_GOLD)**2)"
                )
                goldak_r = (
                    f"      Q_VOL = {q_coeff_rear:.6e}"
                    "*EXP(-3*(DX/CR_GOLD)**2-3*(DY/A_GOLD)**2-3*(DZ/B_GOLD)**2)"
                )
                lines.extend(
                    [
                        "    *IF,DX,GE,0,THEN",
                        goldak_f,
                        "    *ELSE",
                        goldak_r,
                        "    *ENDIF",
                    ]
                )
            else:
                q_gauss = (2.0 * laser.absorptivity * eff_power_w) / (
                    math.pi * (r_beam**2) * pen_depth
                )
                lines.append(
                    f"    Q_VOL = {q_gauss:.6e}"
                    "*EXP(-2*(DX**2+DY**2)/(R_BEAM**2))*EXP(-DZ/B_GOLD)"
                )
            lines.extend(
                [
                    "    BFE,E_CUR,HGEN,,Q_VOL",
                    "  *ENDDO",
                    "*ENDIF",
                    "ALLSEL,ALL",
                ]
            )

        lines.append("SOLVE")

        if config.ansys.use_phase_consolidation:
            z_active_top = dom.substrate_height_m + (layer_idx + 1) * proc.layer_thickness_m
            lines.extend(
                [
                    "! Irreversible powder -> dense solid consolidation (MAT 2 -> MAT 1)",
                    "ESEL,S,MAT,,2",
                    f"ESEL,R,CENT,Z,H_SUB,{z_active_top:.6e}",
                    "*GET,P_CNT,ELEM,0,COUNT",
                    "*IF,P_CNT,GT,0,THEN",
                    "  NSLE,S",
                    "  NSEL,R,TEMP,,T_LIQ,1E9",
                    "  *GET,M_NCNT,NODE,0,COUNT",
                    "  *IF,M_NCNT,GT,0,THEN",
                    "    ESLN,S,0",
                    "    ESEL,R,MAT,,2",
                    f"    ESEL,R,CENT,Z,H_SUB,{z_active_top:.6e}",
                    "    MPCHG,1,ALL",
                    "  *ENDIF",
                    "*ENDIF",
                    "ALLSEL,ALL",
                ]
            )
        return lines

    def _structural_apdl_lines(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        peak_load_step: int,
        jobname: str = "file",
    ) -> list[str]:
        """Build sequential thermal-to-structural APDL block (ETCHG,TTS -> SOLID185)."""
        e_temps, e_vals = zip(*material.youngs_modulus_table, strict=True)
        lines: list[str] = [
            "",
            "! --- 10. Sequential Thermal-to-Structural Residual Stress & Warpage (SOLID185) ---",
            "FINISH",
            "/PREP7",
            "ALLSEL,ALL",
            "ETCHG,TTS",
            "DDELE,ALL,TEMP",
            "SFDELE,ALL,CONV",
            "BFEDELE,ALL,HGEN",
            "TREF,T_PREHEAT",
            f"MP,PRXY,1,{material.poisson_ratio:.4f}",
            "MP,REFT,1,T_PREHEAT",
            "MPTEMP",
        ]
        for idx, (temp_k, _) in enumerate(material.youngs_modulus_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (_, ex_val) in enumerate(material.youngs_modulus_table, start=1):
            lines.append(f"MPDATA,EX,1,{idx},{ex_val:.4e}")

        lines.append("MPTEMP")
        for idx, (temp_k, _) in enumerate(material.cte_table, start=1):
            lines.append(f"MPTEMP,{idx},{temp_k:.2f}")
        for idx, (_, cte_val) in enumerate(material.cte_table, start=1):
            lines.append(f"MPDATA,ALPX,1,{idx},{cte_val:.4e}")

        lines.append(f"TB,BISO,1,{len(material.yield_strength_table)}")
        for temp_k, sy_val in material.yield_strength_table:
            e_at_t = float(np.interp(temp_k, e_temps, e_vals))
            et_tangent = 0.02 * e_at_t
            lines.append(f"TBTEMP,{temp_k:.2f}")
            lines.append(f"TBDATA,1,{sy_val:.4e},{et_tangent:.4e}")

        lines.extend(
            [
                "! Loose unmelted powder (MAT 2) has compliant stiffness & zero thermal strain",
                "MP,EX,2,1.0e6",
                "MP,PRXY,2,0.25",
                "MP,ALPX,2,0.0",
                "FINISH",
                "/SOLU",
                "ANTYPE,STATIC",
                "NLGEOM,OFF",
                "AUTOTS,ON",
                "NSUBST,4,12,2",
                "OUTRES,ALL,LAST",
                "ESEL,S,MAT,,1",
                "EALIVE,ALL",
                "ALLSEL,ALL",
                "NSEL,S,LOC,Z,0",
                "D,ALL,ALL,0",
                "ALLSEL,ALL",
                "! Structural Step 1: Peak thermal load from .rth (plastic compression in HAZ)",
                f"LDREAD,TEMP,{peak_load_step},LAST,,,{jobname},rth",
                "TIME,1.0",
                "SOLVE",
                "! Structural Step 2: Cooldown to ambient (locked-in residual stress & Z-curl)",
                "BFDELE,ALL,TEMP",
                "BF,ALL,TEMP,T_AMB",
                "TIME,2.0",
                "SOLVE",
                "FINISH",
            ]
        )
        return lines

    def build_apdl_macro(
        self,
        config: SimulationConfig,
        material: MaterialProperties,
        scan_path: ScanPath,
    ) -> str:
        """Generate a complete, parametric ANSYS APDL (.mac) input deck in SI units."""
        dom = config.domain
        lines = self._prep_apdl_lines(
            config, material, dom.fine_mesh_m, dom.coarse_mesh_um * 1e-6
        )
        samples = scan_path.sample_trajectory(dom.time_step_s)
        lines.extend(["", f"! --- 8. Moving Laser Heat Source Stepping ({len(samples)} steps) ---"])

        prev_layer = -1
        for step_idx, sample in enumerate(samples, start=1):
            t_val = float(sample["time_s"])
            if t_val <= 0.0:
                continue
            layer_idx = min(int(sample["layer_index"]), 2)
            lines.extend(
                self._step_apdl_lines(
                    config,
                    material,
                    t_val,
                    float(sample["x_m"]),
                    float(sample["y_m"]),
                    float(sample["z_m"]),
                    bool(sample["laser_on"]),
                    layer_idx,
                    prev_layer,
                    dom.fine_mesh_m,
                    step_power_w=float(sample["power_w"]),
                )
            )
            prev_layer = layer_idx
            if step_idx >= 500:
                lines.append(
                    "! Truncated inline steps at 500; use PyMAPDL live mode for long runs."
                )
                break

        lines.extend(
            [
                "FINISH",
                "",
                "! --- 9. Post-Processing Summary ---",
                "/POST1",
                "SET,LAST",
                "NSORT,TEMP,,0",
                "*GET,T_MAX_FINAL,SORT,,MAX",
                "*GET,T_MIN_FINAL,SORT,,MIN",
                "ESEL,S,CENT,Z,H_SUB,H_TOT",
                "*GET,POW_TOT,ELEM,0,COUNT",
                "ESEL,R,MAT,,1",
                "*GET,CONS_ELEM,ELEM,0,COUNT",
                "ALLSEL,ALL",
                "*VWRITE,T_MAX_FINAL,T_MIN_FINAL,CONS_ELEM,POW_TOT",
                "(A,F12.2,F12.2,F10.0,F10.0)",
                "FINISH",
            ]
        )
        if config.ansys.coupled_structural:
            last_step = max(1, min(len(samples), 500))
            lines.extend(self._structural_apdl_lines(config, material, last_step))
        return "\n".join(lines) + "\n"

    def export_apdl_bundle(
        self,
        config: SimulationConfig,
        output_dir: Path,
    ) -> tuple[Path, Path]:
        """Write APDL `.mac` deck and sampled scan-path CSV to output_dir."""
        output_dir.mkdir(parents=True, exist_ok=True)
        material = MaterialLibrary.get(config.material)
        scan_path = generate_scan_path(config)

        apdl_text = self.build_apdl_macro(config, material, scan_path)
        mac_path = output_dir / f"{config.name}_mapdl.mac"
        mac_path.write_text(apdl_text, encoding="utf-8")

        traj_path = output_dir / f"{config.name}_scan_path.csv"
        samples = scan_path.sample_trajectory(config.domain.time_step_s)
        with traj_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(
                fh,
                fieldnames=["time_s", "x_m", "y_m", "z_m", "laser_on", "power_w", "layer_index"],
            )
            writer.writeheader()
            writer.writerows(samples)

        return mac_path, traj_path

    def _interpolate_top_slice_fast(
        self,
        coords_m: np.ndarray,
        temps_k: np.ndarray,
        config: SimulationConfig,
        z_top_m: float,
        grid_nx: int = 64,
        grid_ny: int = 44,
        plane_name: str = "ANSYS MAPDL — XY Top Surface",
    ) -> ThermalField2D | None:
        """Interpolate top-surface nodal temperatures onto a compact 2D XY grid."""
        if coords_m.shape[0] < 12:
            return None
        t_pre = config.process.preheat_temp_k
        x_m = coords_m[:, 0]
        y_m = coords_m[:, 1]
        z_m = coords_m[:, 2]
        z_tol = max(1.5 * config.process.layer_thickness_m, 25e-6)
        top_mask = np.abs(z_m - z_top_m) <= z_tol
        if np.count_nonzero(top_mask) < 6:
            z_max = float(np.max(z_m))
            top_mask = np.abs(z_m - z_max) <= max(z_tol, 50e-6)
        if np.count_nonzero(top_mask) < 6:
            return None
        tx = x_m[top_mask] * 1e6
        ty = y_m[top_mask] * 1e6
        tt = temps_k[top_mask]
        gx = np.linspace(float(tx.min()), float(tx.max()), grid_nx)
        gy = np.linspace(float(ty.min()), float(ty.max()), grid_ny)
        gx_grid, gy_grid = np.meshgrid(gx, gy, indexing="ij")
        t_xy = griddata(
            np.column_stack((tx, ty)),
            tt,
            (gx_grid, gy_grid),
            method="linear",
            fill_value=t_pre,
        )
        t_xy = np.nan_to_num(t_xy, nan=t_pre)
        return ThermalField2D(
            axis1_um=gx,
            axis2_um=gy,
            temperature_k=t_xy,
            axis1_label="Domain X (µm)",
            axis2_label="Domain Y (µm)",
            plane_name=plane_name,
        )

    def _interpolate_2d_slices(
        self,
        coords_m: np.ndarray,
        temps_k: np.ndarray,
        config: SimulationConfig,
        z_top_m: float,
    ) -> tuple[ThermalField2D | None, ThermalField2D | None]:
        """Interpolate irregular 3D MAPDL nodal temperatures onto clean XY and YZ 2D grids."""
        if coords_m.shape[0] < 12:
            return None, None

        t_pre = config.process.preheat_temp_k
        x_m = coords_m[:, 0]
        y_m = coords_m[:, 1]
        z_m = coords_m[:, 2]

        # 1) Top Surface XY Slice (nodes within 1.5 layer thicknesses of top surface)
        z_tol = max(1.5 * config.process.layer_thickness_m, 25e-6)
        top_mask = np.abs(z_m - z_top_m) <= z_tol
        if np.count_nonzero(top_mask) < 6:
            z_max = float(np.max(z_m))
            top_mask = np.abs(z_m - z_max) <= max(z_tol, 50e-6)

        top_field: ThermalField2D | None = None
        if np.count_nonzero(top_mask) >= 6:
            tx = x_m[top_mask] * 1e6
            ty = y_m[top_mask] * 1e6
            tt = temps_k[top_mask]
            gx = np.linspace(float(tx.min()), float(tx.max()), 96)
            gy = np.linspace(float(ty.min()), float(ty.max()), 64)
            gx_grid, gy_grid = np.meshgrid(gx, gy, indexing="ij")
            t_xy = griddata(
                np.column_stack((tx, ty)),
                tt,
                (gx_grid, gy_grid),
                method="linear",
                fill_value=t_pre,
            )
            t_xy = np.nan_to_num(t_xy, nan=t_pre)
            top_field = ThermalField2D(
                axis1_um=gx,
                axis2_um=gy,
                temperature_k=t_xy,
                axis1_label="Domain X (µm)",
                axis2_label="Domain Y (µm)",
                plane_name="ANSYS MAPDL — XY Top Surface",
            )

        # 2) Transverse YZ Cross-Section at X of peak temperature
        peak_idx = int(np.argmax(temps_k))
        x_peak_m = float(x_m[peak_idx])
        x_tol = max(2.2 * config.domain.fine_mesh_m, 90e-6)
        cs_mask = np.abs(x_m - x_peak_m) <= x_tol

        cs_field: ThermalField2D | None = None
        if np.count_nonzero(cs_mask) >= 6:
            cy = y_m[cs_mask] * 1e6
            cz_depth = np.maximum(0.0, (z_top_m - z_m[cs_mask]) * 1e6)
            ct = temps_k[cs_mask]
            gy_cs = np.linspace(float(cy.min()), float(cy.max()), 72)
            gz_cs = np.linspace(0.0, min(float(cz_depth.max()), 320.0), 48)
            if gz_cs[-1] > 1.0:
                gy_grid, gz_grid = np.meshgrid(gy_cs, gz_cs, indexing="ij")
                t_yz = griddata(
                    np.column_stack((cy, cz_depth)),
                    ct,
                    (gy_grid, gz_grid),
                    method="linear",
                    fill_value=t_pre,
                )
                t_yz = np.nan_to_num(t_yz, nan=t_pre)
                cs_field = ThermalField2D(
                    axis1_um=gy_cs,
                    axis2_um=gz_cs,
                    temperature_k=t_yz,
                    axis1_label="Domain Y (µm)",
                    axis2_label="Depth Z (µm)",
                    plane_name=f"ANSYS MAPDL — YZ Cross-Section (X = {x_peak_m * 1e6:.0f} µm)",
                )

        return top_field, cs_field

    def _extract_metrics_from_nodes(
        self,
        coords_m: np.ndarray,
        temps_k: np.ndarray,
        config: SimulationConfig,
        material: MaterialProperties,
        z_top_m: float,
    ) -> tuple[MeltPoolMetrics, ThermalField2D | None, ThermalField2D | None]:
        """Compute melt-pool dimensions and 2D thermal fields from MAPDL nodal temperatures."""
        peak_temp_k = float(np.max(temps_k)) if temps_k.size else config.process.preheat_temp_k
        molten_mask = temps_k >= material.liquidus_temp_k
        top_field, cs_field = self._interpolate_2d_slices(coords_m, temps_k, config, z_top_m)

        if np.any(molten_mask):
            molten_pts = coords_m[molten_mask]
            length_um = float((molten_pts[:, 0].max() - molten_pts[:, 0].min()) * 1e6)
            width_um = float((molten_pts[:, 1].max() - molten_pts[:, 1].min()) * 1e6)
            depth_um = float(max(0.0, z_top_m - molten_pts[:, 2].min()) * 1e6)

            # Refine melt-pool boundary via sub-element linear isotherm interpolation
            if top_field is not None:
                molten_xy = top_field.temperature_k >= material.liquidus_temp_k
                if np.any(molten_xy):
                    xi_idx, yi_idx = np.where(molten_xy)
                    length_um = max(
                        length_um,
                        float(
                            top_field.axis1_um[xi_idx.max()] - top_field.axis1_um[xi_idx.min()]
                        ),
                    )
                    width_um = max(
                        width_um,
                        float(
                            top_field.axis2_um[yi_idx.max()] - top_field.axis2_um[yi_idx.min()]
                        ),
                    )
            if cs_field is not None:
                molten_yz = cs_field.temperature_k >= material.liquidus_temp_k
                if np.any(molten_yz):
                    _, zi_idx = np.where(molten_yz)
                    depth_um = max(depth_um, float(cs_field.axis2_um[zi_idx.max()]))
        else:
            length_um = 0.0
            width_um = 0.0
            depth_um = 0.0

        char_len_m = max(0.5 * length_um * 1e-6, config.domain.fine_mesh_m)
        thermal_gradient_k_m = max(0.0, (peak_temp_k - material.liquidus_temp_k) / char_len_m)
        cooling_rate_k_s = thermal_gradient_k_m * config.laser.scan_speed_m_s

        _, norm_enthalpy = self._effective_penetration_depth_m(config, material)
        regime = classify_melt_pool_regime(
            width_um=width_um,
            depth_um=depth_um,
            length_um=length_um,
            peak_temp_k=peak_temp_k,
            layer_thickness_um=config.process.layer_thickness_um,
            hatch_spacing_um=config.process.hatch_spacing_um,
            liquidus_temp_k=material.liquidus_temp_k,
            boiling_temp_k=material.boiling_temp_k,
            normalized_enthalpy=norm_enthalpy,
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
        return metrics, top_field, cs_field

    def run(
        self,
        config: SimulationConfig,
        output_dir: Path,
        on_progress: ProgressCallback | None = None,
        cancel_check: CancelCheck | None = None,
    ) -> SimulationResult:
        t_start = time.perf_counter()
        material = MaterialLibrary.get(config.material)
        mac_path, traj_path = self.export_apdl_bundle(config, output_dir)

        if config.ansys.export_apdl_only:
            elapsed = time.perf_counter() - t_start
            pen_depth_m, norm_enthalpy = self._effective_penetration_depth_m(config, material)
            return SimulationResult(
                case_name=config.name,
                backend=self.backend_name,
                material_name=material.name,
                metrics=None,
                generated_files=[mac_path, traj_path],
                metadata={
                    "mode": "export_apdl_only",
                    "apdl_macro": str(mac_path),
                    "scan_path_csv": str(traj_path),
                    "element_type": config.ansys.element_type,
                    "phase_consolidation": config.ansys.use_phase_consolidation,
                    "radiation_evaporation": config.ansys.use_radiation_evaporation,
                    "marangoni_k": config.ansys.use_marangoni_k,
                    "keyhole_scaling": config.ansys.use_keyhole_scaling,
                    "effective_penetration_depth_um": round(pen_depth_m * 1e6, 2),
                    "normalized_enthalpy": round(norm_enthalpy, 2),
                },
                runtime_s=elapsed,
            )

        try:
            from ansys.mapdl.core import launch_mapdl
        except ImportError as exc:
            raise RuntimeError(
                "PyMAPDL ('ansys-mapdl-core') is not installed. Install with "
                "`pip install 'lpbf-sim[ansys]'` or set `ansys.export_apdl_only: true`."
            ) from exc

        def _report(pct: float, msg: str) -> None:
            if on_progress is not None:
                on_progress(pct, msg)

        _report(5.0, "Launching headless ANSYS MAPDL gRPC server...")
        run_location = tempfile.mkdtemp(prefix="lpbf_mapdl_")
        launch_kwargs: dict[str, Any] = {
            "run_location": run_location,
            "nproc": config.ansys.nproc,
            "override": True,
            "cleanup_on_exit": config.ansys.cleanup_on_exit,
        }
        if config.ansys.exec_file:
            launch_kwargs["exec_file"] = config.ansys.exec_file
        if config.ansys.additional_switches:
            launch_kwargs["additional_switches"] = config.ansys.additional_switches

        mapdl = launch_mapdl(**launch_kwargs)
        generated_files = [mac_path, traj_path]
        ansys_version = str(getattr(mapdl, "version", "unknown"))
        node_count = 0
        elem_count = 0
        powder_total_elems = 0
        consolidated_elems = 0
        structural_metrics: StructuralMetrics | None = None

        try:
            _report(15.0, f"Connected to ANSYS MAPDL {ansys_version}. Building 3D thermal mesh...")
            fine_m, coarse_m, max_steps = self._fidelity_mesh_and_steps(config)

            if hasattr(mapdl, "clear"):
                mapdl.clear()

            # Build preprocessing deck without /CLEAR (so /INPUT runs to completion!)
            prep_lines = self._prep_apdl_lines(
                config, material, fine_m, coarse_m, include_clear=False
            )
            prep_mac = Path(run_location) / "lpbf_prep.mac"
            prep_mac.write_text("\n".join(prep_lines) + "\n", encoding="utf-8")
            mapdl.input(str(prep_mac))

            coords_m = np.asarray(mapdl.mesh.nodes, dtype=np.float64)
            node_count = int(coords_m.shape[0])
            elem_count = int(getattr(mapdl.mesh, "n_elem", 0))
            if node_count == 0:
                raise RuntimeError("ANSYS MAPDL produced 0 mesh nodes. Check geometry/mesh setup.")
            _report(
                28.0,
                f"Meshed {node_count:,} nodes / {elem_count:,} elements. Stepping moving laser...",
            )

            # Build sampled active steps across the selected scan strategy
            scan_path = generate_scan_path(config)
            active_segs = scan_path.active_segments
            if active_segs:
                # Cover up to 4 active vectors so multi-track / island / contour patterns resolve
                max_seg_idx = min(len(active_segs) - 1, 3)
                t_end = active_segs[max_seg_idx].end_time_s
                times = np.linspace(t_end / max_steps, t_end, max_steps)
            else:
                times = np.linspace(1e-4, 2e-3, max_steps)

            step_records: list[tuple[int, float, float, float, bool]] = []
            active_powers: list[float] = []
            prev_layer = -1
            for idx, t_val in enumerate(times, start=1):
                if cancel_check is not None and cancel_check():
                    raise RuntimeError("ANSYS MAPDL job cancelled by user.")

                (xl, yl, zl), laser_on, step_power_w, l_idx = scan_path.position_at(float(t_val))
                if laser_on and step_power_w > 0.0:
                    active_powers.append(float(step_power_w))
                l_idx_clamped = min(l_idx, 2)
                step_lines = self._step_apdl_lines(
                    config,
                    material,
                    float(t_val),
                    xl,
                    yl,
                    zl,
                    laser_on,
                    l_idx_clamped,
                    prev_layer,
                    fine_m,
                    step_power_w=step_power_w,
                )
                prev_layer = l_idx_clamped
                step_mac = Path(run_location) / f"step_{idx:03d}.mac"
                step_mac.write_text("\n".join(step_lines) + "\n", encoding="utf-8")
                mapdl.input(str(step_mac))
                step_records.append((idx, float(t_val), xl, yl, laser_on))

                pct = 28.0 + (idx / len(times)) * 56.0
                _report(
                    pct,
                    f"Solved transient load step {idx}/{len(times)} (t = {t_val * 1e3:.3f} ms)",
                )

            _report(86.0, "Extracting transient 3D nodal thermal history (SET,1..N)...")
            mapdl.finish()
            mapdl.post1()
            coords_m = np.asarray(mapdl.mesh.nodes, dtype=np.float64)

            n_layers_fea = max(1, min(config.scan.num_layers, 3))
            z_top_m = (
                config.domain.substrate_height_m + n_layers_fea * config.process.layer_thickness_m
            )

            transient_frames: list[TransientThermalFrame] = []
            best_temps_k: np.ndarray | None = None
            best_peak_k = -1.0
            best_step_idx = len(step_records) if step_records else 1
            for step_idx, t_val, xl, yl, laser_on in step_records:
                try:
                    mapdl.set(step_idx, "LAST")
                    temps_step = np.asarray(
                        mapdl.post_processing.nodal_temperature(), dtype=np.float64
                    )
                    step_peak = (
                        float(np.max(temps_step))
                        if temps_step.size
                        else config.process.preheat_temp_k
                    )
                    if laser_on and step_peak >= best_peak_k:
                        best_peak_k = step_peak
                        best_temps_k = temps_step
                        best_step_idx = step_idx
                    frame_field = self._interpolate_top_slice_fast(
                        coords_m,
                        temps_step,
                        config,
                        z_top_m,
                        plane_name=(
                            f"ANSYS MAPDL — Step {step_idx}/{len(step_records)} "
                            f"(t = {t_val * 1e3:.3f} ms)"
                        ),
                    )
                    if frame_field is not None:
                        transient_frames.append(
                            TransientThermalFrame(
                                step_index=step_idx,
                                time_ms=round(t_val * 1e3, 4),
                                laser_x_um=round(xl * 1e6, 2),
                                laser_y_um=round(yl * 1e6, 2),
                                laser_on=laser_on,
                                peak_temp_k=round(step_peak, 1),
                                top_surface_field=frame_field,
                            )
                        )
                except Exception:
                    continue

            _report(94.0, "Computing final melt-pool metrics & consolidation telemetry...")
            mapdl.set("LAST")
            temps_last = np.asarray(mapdl.post_processing.nodal_temperature(), dtype=np.float64)
            temps_k = best_temps_k if best_temps_k is not None else temps_last

            if (
                config.ansys.use_phase_consolidation
                and hasattr(mapdl, "esel")
                and hasattr(mapdl, "get_value")
            ):
                try:
                    mapdl.esel("S", "CENT", "Z", config.domain.substrate_height_m, z_top_m)
                    powder_total_elems = int(round(float(mapdl.get_value("ELEM", 0, "COUNT"))))
                    mapdl.esel("R", "MAT", "", 1)
                    consolidated_elems = int(round(float(mapdl.get_value("ELEM", 0, "COUNT"))))
                    mapdl.allsel("ALL")
                except Exception:
                    pass

            metrics, top_field, cs_field = self._extract_metrics_from_nodes(
                coords_m, temps_k, config, material, z_top_m
            )

            eqv_mpa_arr: np.ndarray | None = None
            uz_um_arr: np.ndarray | None = None
            if config.ansys.coupled_structural:
                _report(
                    95.0,
                    "Running sequential SOLID185 solve (residual stress & warpage)...",
                )
                jobname = str(getattr(mapdl, "jobname", "file") or "file")
                struct_lines = self._structural_apdl_lines(
                    config, material, peak_load_step=best_step_idx, jobname=jobname
                )
                struct_mac = Path(run_location) / "lpbf_structural.mac"
                struct_mac.write_text("\n".join(struct_lines) + "\n", encoding="utf-8")
                mapdl.input(str(struct_mac))

                mapdl.post1()
                mapdl.set("LAST")
                all_nnums = np.asarray(getattr(mapdl.mesh, "nnum", []), dtype=np.int64)
                uz_raw = np.asarray(
                    mapdl.post_processing.nodal_displacement("Z"), dtype=np.float64
                )
                eqv_raw = np.asarray(
                    mapdl.post_processing.nodal_eqv_stress(), dtype=np.float64
                )
                uz_um_arr = uz_raw * 1e6
                eqv_mpa_arr = eqv_raw * 1e-6

                # Restrict stress & distortion metrics to consolidated/substrate solid (MAT 1)
                solid_mask = np.ones(eqv_mpa_arr.shape[0], dtype=bool)
                if all_nnums.size == eqv_mpa_arr.size and hasattr(mapdl, "esel"):
                    try:
                        mapdl.esel("S", "MAT", "", 1)
                        mapdl.nsle("S")
                        solid_nnums = np.asarray(getattr(mapdl.mesh, "nnum", []), dtype=np.int64)
                        mapdl.allsel("ALL")
                        if solid_nnums.size > 0:
                            solid_mask = np.isin(all_nnums, solid_nnums)
                    except Exception:
                        pass

                solid_eqv = eqv_mpa_arr[solid_mask] if np.any(solid_mask) else eqv_mpa_arr
                solid_uz = uz_um_arr[solid_mask] if np.any(solid_mask) else uz_um_arr
                max_vm_mpa = float(np.max(solid_eqv)) if solid_eqv.size else 0.0
                mean_vm_mpa = (
                    float(np.mean(solid_eqv[solid_eqv > 1.0]))
                    if np.any(solid_eqv > 1.0)
                    else 0.0
                )
                max_dist_um = float(np.max(np.abs(solid_uz))) if solid_uz.size else 0.0
                max_curl_um = float(max(0.0, np.max(solid_uz))) if solid_uz.size else 0.0
                clearance_ratio = max_curl_um / max(config.process.layer_thickness_um, 1.0)
                if clearance_ratio >= 0.85:
                    risk = "high"
                elif clearance_ratio >= 0.45:
                    risk = "moderate"
                else:
                    risk = "low"
                structural_metrics = StructuralMetrics(
                    max_von_mises_mpa=max_vm_mpa,
                    mean_consolidated_stress_mpa=mean_vm_mpa,
                    max_distortion_um=max_dist_um,
                    max_upward_curl_um=max_curl_um,
                    recoater_clearance_ratio=clearance_ratio,
                    recoater_collision_risk=risk,
                )

            try:
                vtk_path = output_dir / f"{config.name}_mapdl_result.vtk"
                grid = mapdl.mesh.grid
                grid["Temperature_K"] = temps_k
                if eqv_mpa_arr is not None and eqv_mpa_arr.size == temps_k.size:
                    grid["VonMises_MPa"] = eqv_mpa_arr
                if uz_um_arr is not None and uz_um_arr.size == temps_k.size:
                    grid["UZ_um"] = uz_um_arr
                grid.save(str(vtk_path))
                generated_files.append(vtk_path)
            except Exception:
                pass
            _report(100.0, "ANSYS MAPDL FEA solve complete.")
        finally:
            mapdl.exit()

        elapsed = time.perf_counter() - t_start
        pen_depth_m, norm_enthalpy = self._effective_penetration_depth_m(config, material)
        consolidated_pct = (
            round(100.0 * consolidated_elems / powder_total_elems, 2)
            if powder_total_elems > 0
            else 0.0
        )
        top_temp_std_k = (
            round(float(np.std(top_field.temperature_k)), 2) if top_field is not None else 0.0
        )
        active_peaks = [f.peak_temp_k for f in transient_frames if f.laser_on]
        step_peak_std_k = round(float(np.std(active_peaks)), 2) if len(active_peaks) > 1 else 0.0
        return SimulationResult(
            case_name=config.name,
            backend=self.backend_name,
            material_name=material.name,
            metrics=metrics,
            structural_metrics=structural_metrics,
            top_surface_field=top_field,
            cross_section_field=cs_field,
            transient_frames=transient_frames,
            generated_files=generated_files,
            metadata={
                "mode": "live_pymapdl",
                "ansys_version": ansys_version,
                "fidelity": config.ansys.fidelity,
                "scan_strategy": config.scan.strategy,
                "coupled_structural": config.ansys.coupled_structural,
                "transient_frame_count": len(transient_frames),
                "node_count": node_count,
                "element_count": elem_count,
                "phase_consolidation": config.ansys.use_phase_consolidation,
                "radiation_evaporation": config.ansys.use_radiation_evaporation,
                "marangoni_k": config.ansys.use_marangoni_k,
                "keyhole_scaling": config.ansys.use_keyhole_scaling,
                "effective_penetration_depth_um": round(pen_depth_m * 1e6, 2),
                "normalized_enthalpy": round(norm_enthalpy, 2),
                "powder_elements_total": powder_total_elems,
                "consolidated_elements": consolidated_elems,
                "consolidated_fraction_pct": consolidated_pct,
                "top_surface_temp_std_k": top_temp_std_k,
                "step_peak_temp_std_k": step_peak_std_k,
                "mean_active_power_w": (
                    round(float(np.mean(active_powers)), 2)
                    if active_powers
                    else config.laser.power_w
                ),
                "min_active_power_w": (
                    round(float(min(active_powers)), 2) if active_powers else config.laser.power_w
                ),
                "max_active_power_w": (
                    round(float(max(active_powers)), 2) if active_powers else config.laser.power_w
                ),
                "apdl_macro": str(mac_path),
                "nproc": config.ansys.nproc,
                "element_type": config.ansys.element_type,
            },
            runtime_s=elapsed,
        )
