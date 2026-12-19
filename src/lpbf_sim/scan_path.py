"""Parametric LPBF laser scan-path generation and full-part slicing strategies.

Supports:
- Mesoscale single-track / raster paths (`generate_scan_path`) for FEA & APDL export
- Complete part-scale layer-by-layer slicing (`generate_part_experiment`) with:
  * Concept Laser patented Chessboard / Island (`island`) scanning
  * Rotated Bidirectional Meander (`meander` / `raster`)
  * Parallel Stripe (`stripe`) scanning
  * Perimeter Contour + Infill (`contour_hatch`)
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from lpbf_sim.ai_scanner import (
    classify_vector_overhang,
    compute_modulated_vector_power,
    optimize_thermal_sequence,
    plan_ai_mesoscale_tracks,
)
from lpbf_sim.config import SimulationConfig
from lpbf_sim.materials import MaterialLibrary
from lpbf_sim.parts import (
    PART_CATALOG,
    LayerSlice,
    PartGeometryId,
    PartSpec,
    point_in_part_slice,
    slice_part_layers,
)
from lpbf_sim.stl_slicer import (
    STL_REGISTRY,
    StlMeshRecord,
    build_sample_aerospace_bracket_stl,
    load_stl_mesh,
    slice_stl_mesh,
)


@dataclass(frozen=True)
class ScanSegment:
    """A single time-ordered laser vector or dwell segment in meters and seconds."""

    layer_index: int
    track_index: int
    start_xyz_m: tuple[float, float, float]
    end_xyz_m: tuple[float, float, float]
    start_time_s: float
    end_time_s: float
    laser_on: bool
    power_w: float
    vector_type: str = "infill"  # "contour" | "infill" | "dwell"
    island_id: int = 0

    @property
    def duration_s(self) -> float:
        return self.end_time_s - self.start_time_s

    @property
    def length_m(self) -> float:
        dx = self.end_xyz_m[0] - self.start_xyz_m[0]
        dy = self.end_xyz_m[1] - self.start_xyz_m[1]
        dz = self.end_xyz_m[2] - self.start_xyz_m[2]
        return math.sqrt(dx * dx + dy * dy + dz * dz)


@dataclass(frozen=True)
class ScanPath:
    """Complete multi-layer scan trajectory."""

    segments: tuple[ScanSegment, ...]

    @property
    def total_time_s(self) -> float:
        return self.segments[-1].end_time_s if self.segments else 0.0

    @property
    def active_segments(self) -> list[ScanSegment]:
        return [s for s in self.segments if s.laser_on]

    def position_at(self, time_s: float) -> tuple[tuple[float, float, float], bool, float, int]:
        """Return (xyz_m, laser_on, power_w, layer_index) at a given simulation time."""
        if not self.segments:
            return (0.0, 0.0, 0.0), False, 0.0, 0
        for seg in self.segments:
            if seg.start_time_s <= time_s <= seg.end_time_s:
                frac = 0.0 if seg.duration_s <= 0 else (time_s - seg.start_time_s) / seg.duration_s
                x = seg.start_xyz_m[0] + frac * (seg.end_xyz_m[0] - seg.start_xyz_m[0])
                y = seg.start_xyz_m[1] + frac * (seg.end_xyz_m[1] - seg.start_xyz_m[1])
                z = seg.start_xyz_m[2] + frac * (seg.end_xyz_m[2] - seg.start_xyz_m[2])
                return (x, y, z), seg.laser_on, seg.power_w, seg.layer_index
        last = self.segments[-1]
        return last.end_xyz_m, False, 0.0, last.layer_index

    def sample_trajectory(
        self, time_step_s: float, max_samples: int = 1200
    ) -> list[dict[str, float | bool | int]]:
        """Sample laser trajectory efficiently at time_step_s without exploding on long dwells."""
        if not self.segments or time_step_s <= 0:
            return []
        samples: list[dict[str, float | bool | int]] = []
        for seg in self.segments:
            if len(samples) >= max_samples:
                break
            dur = seg.duration_s
            if dur <= 0.0:
                continue
            if seg.laser_on:
                n_pts = max(2, int(math.ceil(dur / time_step_s)) + 1)
                n_pts = min(n_pts, max(2, max_samples - len(samples)))
                fracs = np.linspace(0.0, 1.0, n_pts)
                for frac in fracs:
                    f = float(frac)
                    samples.append(
                        {
                            "time_s": seg.start_time_s + f * dur,
                            "x_m": seg.start_xyz_m[0] + f * (seg.end_xyz_m[0] - seg.start_xyz_m[0]),
                            "y_m": seg.start_xyz_m[1] + f * (seg.end_xyz_m[1] - seg.start_xyz_m[1]),
                            "z_m": seg.start_xyz_m[2] + f * (seg.end_xyz_m[2] - seg.start_xyz_m[2]),
                            "laser_on": True,
                            "power_w": seg.power_w,
                            "layer_index": seg.layer_index,
                        }
                    )
            else:
                # For laser-off turnarounds and long inter-layer recoating dwells, emit end point
                samples.append(
                    {
                        "time_s": seg.end_time_s,
                        "x_m": seg.end_xyz_m[0],
                        "y_m": seg.end_xyz_m[1],
                        "z_m": seg.end_xyz_m[2],
                        "laser_on": False,
                        "power_w": 0.0,
                        "layer_index": seg.layer_index,
                    }
                )
        return samples


def _rotate_xy(x: float, y: float, cx: float, cy: float, angle_deg: float) -> tuple[float, float]:
    rad = math.radians(angle_deg)
    cos_a, sin_a = math.cos(rad), math.sin(rad)
    dx, dy = x - cx, y - cy
    return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a


def generate_scan_path(config: SimulationConfig) -> ScanPath:
    """Generate a centered mesoscale LPBF scan path on top of the substrate.

    Supports single_track, raster/meander (bidirectional), stripe (unidirectional),
    island (2x2 orthogonal Concept Laser chessboard sub-islands), and contour_hatch
    (perimeter contour followed by hatched infill) for real ANSYS MAPDL FEA execution.
    """
    segments: list[ScanSegment] = []
    scan = config.scan
    dom = config.domain
    proc = config.process
    laser = config.laser

    cx = 0.5 * dom.length_m
    cy = 0.5 * dom.width_m
    half_len = 0.5 * min(scan.track_length_m, 0.88 * dom.length_m)
    hatch = proc.hatch_spacing_m
    n_tracks = 1 if scan.strategy == "single_track" else max(2, scan.num_tracks)
    total_hatch_span = min((n_tracks - 1) * hatch, 0.78 * dom.width_m)

    current_time = 0.0
    dwell_s = scan.dwell_time_ms * 1e-3

    def _append_vector(
        layer: int,
        track_idx: int,
        p0_xy: tuple[float, float],
        p1_xy: tuple[float, float],
        z_top: float,
        angle: float,
        vec_type: str = "infill",
        island_id: int = 0,
        seg_power_w: float | None = None,
    ) -> None:
        nonlocal current_time
        x0, y0 = _rotate_xy(p0_xy[0], p0_xy[1], cx, cy, angle)
        x1, y1 = _rotate_xy(p1_xy[0], p1_xy[1], cx, cy, angle)
        x0 = float(np.clip(x0, 0.0, dom.length_m))
        x1 = float(np.clip(x1, 0.0, dom.length_m))
        y0 = float(np.clip(y0, 0.0, dom.width_m))
        y1 = float(np.clip(y1, 0.0, dom.width_m))
        dist = math.hypot(x1 - x0, y1 - y0)
        if dist < 1e-9:
            return
        seg_duration = dist / laser.scan_speed_m_s
        segments.append(
            ScanSegment(
                layer_index=layer,
                track_index=track_idx,
                start_xyz_m=(x0, y0, z_top),
                end_xyz_m=(x1, y1, z_top),
                start_time_s=current_time,
                end_time_s=current_time + seg_duration,
                laser_on=True,
                power_w=laser.power_w if seg_power_w is None else seg_power_w,
                vector_type=vec_type,
                island_id=island_id,
            )
        )
        current_time += seg_duration

    def _append_dwell(layer: int, track_idx: int, duration_s: float) -> None:
        nonlocal current_time
        if duration_s <= 0.0 or not segments:
            return
        last_xyz = segments[-1].end_xyz_m
        segments.append(
            ScanSegment(
                layer_index=layer,
                track_index=track_idx,
                start_xyz_m=last_xyz,
                end_xyz_m=last_xyz,
                start_time_s=current_time,
                end_time_s=current_time + duration_s,
                laser_on=False,
                power_w=0.0,
                vector_type="dwell",
            )
        )
        current_time += duration_s

    for layer in range(scan.num_layers):
        z_top = dom.substrate_height_m + (layer + 1) * proc.layer_thickness_m
        angle = 0.0 if scan.strategy == "single_track" else (layer * scan.layer_rotation_deg)

        if scan.strategy == "island":
            # Authentic 2x2 Concept Laser chessboard sub-islands with orthogonal 0/90 deg hatches
            isl_x = min(half_len, 0.36 * dom.length_m)
            isl_y = min(max(total_hatch_span * 0.5, 2.5 * hatch), 0.34 * dom.width_m)
            sub_tracks = max(2, min(4, n_tracks // 2 + 1))
            track_counter = 0
            quadrants = [
                (0, cx - 0.5 * isl_x, cy - 0.5 * isl_y, True),
                (1, cx + 0.5 * isl_x, cy + 0.5 * isl_y, True),
                (2, cx + 0.5 * isl_x, cy - 0.5 * isl_y, False),
                (3, cx - 0.5 * isl_x, cy + 0.5 * isl_y, False),
            ]
            for isl_id, qcx, qcy, horiz in quadrants:
                span = (sub_tracks - 1) * hatch
                for t in range(sub_tracks):
                    rev = t % 2 == 1
                    if horiz:
                        yl = qcy - 0.5 * span + t * hatch
                        p0 = (qcx + 0.48 * isl_x, yl) if rev else (qcx - 0.48 * isl_x, yl)
                        p1 = (qcx - 0.48 * isl_x, yl) if rev else (qcx + 0.48 * isl_x, yl)
                    else:
                        xl = qcx - 0.5 * span + t * hatch
                        p0 = (xl, qcy + 0.48 * isl_y) if rev else (xl, qcy - 0.48 * isl_y)
                        p1 = (xl, qcy - 0.48 * isl_y) if rev else (xl, qcy + 0.48 * isl_y)
                    _append_vector(
                        layer, track_counter, p0, p1, z_top, angle, "infill", island_id=isl_id
                    )
                    track_counter += 1
                    _append_dwell(layer, track_counter, dwell_s)
        elif scan.strategy == "ai_adaptive":
            ai_tracks, _ = plan_ai_mesoscale_tracks(config)
            for idx_rank, (orig_idx, x0, y0, x1, y1, p_mod, zone) in enumerate(ai_tracks):
                _append_vector(
                    layer,
                    idx_rank,
                    (x0, y0),
                    (x1, y1),
                    z_top,
                    angle,
                    vec_type=zone,
                    island_id=orig_idx + 1,
                    seg_power_w=p_mod,
                )
                if idx_rank < len(ai_tracks) - 1:
                    _append_dwell(layer, idx_rank, dwell_s)
        else:
            track_counter = 0
            if scan.strategy == "contour_hatch":
                # Perimeter contour rectangle before hatched infill
                hy = max(0.5 * total_hatch_span, hatch)
                corners = [
                    (cx - half_len, cy - hy),
                    (cx + half_len, cy - hy),
                    (cx + half_len, cy + hy),
                    (cx - half_len, cy + hy),
                ]
                for ci in range(4):
                    _append_vector(
                        layer,
                        track_counter,
                        corners[ci],
                        corners[(ci + 1) % 4],
                        z_top,
                        angle,
                        "contour",
                    )
                    track_counter += 1
                _append_dwell(layer, track_counter, dwell_s)

            for track in range(n_tracks):
                y_local = cy - 0.5 * total_hatch_span + track * hatch
                reverse = (
                    scan.strategy not in ("single_track", "stripe") and (track % 2 == 1)
                )
                x0_local = cx + half_len if reverse else cx - half_len
                x1_local = cx - half_len if reverse else cx + half_len
                _append_vector(
                    layer,
                    track_counter,
                    (x0_local, y_local),
                    (x1_local, y_local),
                    z_top,
                    angle,
                    "infill",
                )
                track_counter += 1
                if track < n_tracks - 1:
                    _append_dwell(layer, track_counter, dwell_s)

        if layer < scan.num_layers - 1 and scan.inter_layer_dwell_s > 0.0:
            _append_dwell(layer, max(0, n_tracks - 1), scan.inter_layer_dwell_s)

    return ScanPath(segments=tuple(segments))


def _clip_line_to_slice(
    part_id: PartGeometryId,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    cx: float,
    cy: float,
    slc: LayerSlice,
    samples: int = 84,
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Sample a scan line and return contiguous sub-segments lying inside the sliced part."""
    runs: list[tuple[tuple[float, float], tuple[float, float]]] = []
    in_run = False
    start_pt: tuple[float, float] = (x0, y0)
    prev_pt: tuple[float, float] = (x0, y0)

    for i in range(samples + 1):
        t = i / samples
        px = x0 + t * (x1 - x0)
        py = y0 + t * (y1 - y0)
        inside = point_in_part_slice(part_id, px, py, cx, cy, slc.z_fraction, slc.contour_loops)
        if inside and not in_run:
            start_pt = (px, py)
            in_run = True
        elif not inside and in_run:
            if math.hypot(prev_pt[0] - start_pt[0], prev_pt[1] - start_pt[1]) > 0.15:
                runs.append((start_pt, prev_pt))
            in_run = False
        prev_pt = (px, py)

    if in_run and math.hypot(prev_pt[0] - start_pt[0], prev_pt[1] - start_pt[1]) > 0.15:
        runs.append((start_pt, prev_pt))
    return runs


def generate_part_experiment(config: SimulationConfig) -> dict[str, Any]:
    """Slice the selected 3D benchmark part and generate complete layer-by-layer scan strategies.

    Returns a rich dictionary ready for both 3D WebXR rendering and the 2D Layer Strategy Inspector.
    """
    part_id: PartGeometryId = config.scan.part_geometry
    num_layers = max(1, min(24, config.scan.num_layers))
    stl_record: StlMeshRecord | None = None
    if part_id == "custom_stl":
        stl_record = STL_REGISTRY.get(config.scan.custom_stl_id) or STL_REGISTRY.latest()
        if stl_record is None:
            stl_record = STL_REGISTRY.add(
                load_stl_mesh(
                    build_sample_aerospace_bracket_stl(),
                    filename="aerospace_bracket.stl",
                )
            )
        spec = PartSpec(
            id="custom_stl",
            name=stl_record.name,
            description=(
                f"Uploaded STL mesh ({stl_record.triangle_count:,} triangles, "
                f"{stl_record.overhang_area_pct:.1f}% downskin overhang area)."
            ),
            footprint_x_mm=max(1.0, round(stl_record.size_x_mm, 2)),
            footprint_y_mm=max(1.0, round(stl_record.size_y_mm, 2)),
            height_mm=max(0.5, round(stl_record.size_z_mm, 2)),
            default_layers=14,
        )
    else:
        spec = PART_CATALOG[part_id]

    strategy = config.scan.strategy
    if strategy == "single_track":
        strategy = "meander"

    # Center part inside a normalized build-plate envelope (mm)
    plate_size_mm = max(spec.footprint_x_mm, spec.footprint_y_mm) * 1.35
    cx = plate_size_mm * 0.5
    cy = plate_size_mm * 0.5

    if part_id == "custom_stl" and stl_record is not None:
        slices = slice_stl_mesh(stl_record, num_layers=num_layers, center_xy_mm=(cx, cy))
    else:
        slices = slice_part_layers(
            part_id=part_id,
            num_layers=num_layers,
            layer_thickness_um=config.process.layer_thickness_um,
            center_xy_mm=(cx, cy),
        )

    # Visual hatch spacing scaled cleanly so complete part infill is crisp and legible in 3D/SVG
    # while keeping real physics metrics computed from config.process.hatch_spacing_um.
    real_hatch_mm = config.process.hatch_spacing_um * 1e-3
    visual_hatch_mm = max(real_hatch_mm, max(spec.footprint_x_mm, spec.footprint_y_mm) / 14.0)

    speed_mm_s = config.laser.scan_speed_mm_s
    power_w = config.laser.power_w
    rotation_step = config.scan.layer_rotation_deg
    material = MaterialLibrary.get(config.material)
    t_ref = 0.5 * (config.process.preheat_temp_k + material.liquidus_temp_k)
    alpha_mm2_s = (
        material.conductivity(t_ref) / (material.density_kg_m3 * material.specific_heat(t_ref))
    ) * 1e6
    temp_budget_k = max(material.liquidus_temp_k - config.process.preheat_temp_k, 400.0)

    layers_out: list[dict[str, Any]] = []
    total_vectors = 0
    total_scan_length_mm = 0.0
    total_island_count = 0

    ai_all_powers: list[float] = []
    ai_overhang_vectors = 0
    ai_short_edge_vectors = 0
    ai_preheat_comp_vectors = 0
    ai_hotspot_reductions: list[float] = []
    ai_uniformity_gains: list[float] = []
    ai_base_peaks: list[float] = []
    ai_opt_peaks: list[float] = []
    ai_base_stds: list[float] = []
    ai_opt_stds: list[float] = []

    for slc in slices:
        layer_idx = slc.layer_index
        prev_slc = slices[layer_idx - 1] if layer_idx > 0 else None
        angle_deg = (layer_idx * rotation_step) % 180.0
        vectors: list[dict[str, Any]] = []
        vec_idx = 0

        # 1) Optional Perimeter Contour Border Scan (standard on Concept Laser Mlab 200R)
        if config.scan.include_contour or strategy == "contour_hatch":
            for loop in slc.contour_loops:
                for k in range(len(loop) - 1):
                    p0, p1 = loop[k], loop[k + 1]
                    seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                    if seg_len < 0.05:
                        continue
                    if strategy == "ai_adaptive":
                        ovh = classify_vector_overhang(
                            part_id, p0[0], p0[1], p1[0], p1[1], cx, cy, prev_slc
                        )
                        p_mod, p_fac, zone = compute_modulated_vector_power(
                            nominal_power_w=power_w,
                            overhang_fraction=ovh,
                            vector_length_mm=seg_len,
                            predicted_preheat_k=0.0,
                            liquidus_minus_preheat_k=temp_budget_k,
                            is_contour=True,
                        )
                        ai_all_powers.append(p_mod)
                        if ovh >= 0.35:
                            ai_overhang_vectors += 1
                        vec_dict: dict[str, Any] = {
                            "index": vec_idx,
                            "x0_mm": round(p0[0], 3),
                            "y0_mm": round(p0[1], 3),
                            "x1_mm": round(p1[0], 3),
                            "y1_mm": round(p1[1], 3),
                            "vector_type": "contour",
                            "island_id": 0,
                            "length_mm": round(seg_len, 3),
                            "power_w": p_mod,
                            "power_factor": p_fac,
                            "overhang_fraction": round(ovh, 2),
                            "zone": zone,
                        }
                    else:
                        vec_dict = {
                            "index": vec_idx,
                            "x0_mm": round(p0[0], 3),
                            "y0_mm": round(p0[1], 3),
                            "x1_mm": round(p1[0], 3),
                            "y1_mm": round(p1[1], 3),
                            "vector_type": "contour",
                            "island_id": 0,
                            "length_mm": round(seg_len, 3),
                            "power_w": round(power_w, 2),
                            "power_factor": 1.0,
                            "zone": "contour",
                        }
                    vectors.append(vec_dict)
                    vec_idx += 1
                    total_scan_length_mm += seg_len

        # 2) Infill Strategy Generation
        span = math.hypot(spec.footprint_x_mm, spec.footprint_y_mm) * 0.55

        if strategy == "ai_adaptive":
            # Physics-Informed AI Adaptive Scan Strategy:
            # 1. Partition into shifted micro-islands
            # 2. Sequence islands via 2D decaying Gaussian thermal-superposition lookahead
            # 3. Modulate per-vector laser power for overhangs, short edges & local preheat
            max_span = max(spec.footprint_x_mm, spec.footprint_y_mm)
            island_mm = max(2.2, min(config.scan.island_size_mm, max_span / 2.6))
            nx_isl = max(2, math.ceil(spec.footprint_x_mm / island_mm))
            ny_isl = max(2, math.ceil(spec.footprint_y_mm / island_mm))
            x_origin = cx - (nx_isl * island_mm) * 0.5
            y_origin = cy - (ny_isl * island_mm) * 0.5
            shift = ((layer_idx % 3) - 1) * (island_mm * 0.18)

            candidate_islands: list[
                tuple[tuple[float, float], list[tuple[tuple[float, float], tuple[float, float]]]]
            ] = []
            for iy in range(ny_isl):
                for ix in range(nx_isl):
                    bx0 = x_origin + ix * island_mm + shift
                    by0 = y_origin + iy * island_mm + shift
                    icx, icy = bx0 + 0.5 * island_mm, by0 + 0.5 * island_mm
                    isl_angle = (angle_deg + (90.0 if (ix + iy) % 2 == 1 else 0.0)) % 180.0
                    n_lines = max(2, int(round(island_mm / visual_hatch_mm)))
                    isl_segs: list[tuple[tuple[float, float], tuple[float, float]]] = []
                    for line_i in range(n_lines):
                        offset = -island_mm * 0.45 + (line_i + 0.5) * (island_mm * 0.9 / n_lines)
                        reverse = line_i % 2 == 1
                        lx0 = icx + (island_mm * 0.5 if reverse else -island_mm * 0.5)
                        lx1 = icx + (-island_mm * 0.5 if reverse else island_mm * 0.5)
                        ly = icy + offset
                        rx0, ry0 = _rotate_xy(lx0, ly, icx, icy, isl_angle)
                        rx1, ry1 = _rotate_xy(lx1, ly, icx, icy, isl_angle)
                        isl_segs.extend(
                            _clip_line_to_slice(part_id, rx0, ry0, rx1, ry1, cx, cy, slc, 36)
                        )
                    if isl_segs:
                        candidate_islands.append(((icx, icy), isl_segs))

            centers_xy = [item[0] for item in candidate_islands]
            opt_order, opt_preheats, th_stats = optimize_thermal_sequence(
                centers_xy_mm=centers_xy,
                thermal_diffusivity_mm2_s=alpha_mm2_s,
                nominal_dt_s=max(0.004, (island_mm * 3.0) / max(speed_mm_s, 100.0)),
                characteristic_rise_k=175.0,
                sigma0_mm=max(1.8, island_mm * 0.85),
            )
            if len(candidate_islands) > 1:
                ai_hotspot_reductions.append(th_stats.hotspot_reduction_pct)
                ai_uniformity_gains.append(th_stats.uniformity_gain_pct)
                ai_base_peaks.append(th_stats.baseline_peak_preheat_k)
                ai_opt_peaks.append(th_stats.ai_peak_preheat_k)
                ai_base_stds.append(th_stats.baseline_preheat_std_k)
                ai_opt_stds.append(th_stats.ai_preheat_std_k)

            short_thresh = max(1.6, island_mm * 0.55)
            for visit_rank, isl_idx in enumerate(opt_order, start=1):
                _, isl_segs = candidate_islands[isl_idx]
                local_preheat_k = opt_preheats[visit_rank - 1]
                for p0, p1 in isl_segs:
                    seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                    ovh = classify_vector_overhang(
                        part_id, p0[0], p0[1], p1[0], p1[1], cx, cy, prev_slc
                    )
                    p_mod, p_fac, zone = compute_modulated_vector_power(
                        nominal_power_w=power_w,
                        overhang_fraction=ovh,
                        vector_length_mm=seg_len,
                        predicted_preheat_k=local_preheat_k,
                        liquidus_minus_preheat_k=temp_budget_k,
                        short_vector_threshold_mm=short_thresh,
                        is_contour=False,
                    )
                    ai_all_powers.append(p_mod)
                    if zone == "overhang":
                        ai_overhang_vectors += 1
                    elif zone == "edge_short":
                        ai_short_edge_vectors += 1
                    elif zone == "preheat_comp":
                        ai_preheat_comp_vectors += 1
                    vectors.append(
                        {
                            "index": vec_idx,
                            "x0_mm": round(p0[0], 3),
                            "y0_mm": round(p0[1], 3),
                            "x1_mm": round(p1[0], 3),
                            "y1_mm": round(p1[1], 3),
                            "vector_type": "infill",
                            "island_id": visit_rank,
                            "length_mm": round(seg_len, 3),
                            "power_w": p_mod,
                            "power_factor": p_fac,
                            "overhang_fraction": round(ovh, 2),
                            "predicted_preheat_k": round(local_preheat_k, 1),
                            "zone": zone,
                        }
                    )
                    vec_idx += 1
                    total_scan_length_mm += seg_len
            total_island_count += len(candidate_islands)

        elif strategy == "island":
            # Concept Laser patented LaserCUSING® Chessboard Island Scanning!
            max_span = max(spec.footprint_x_mm, spec.footprint_y_mm)
            island_mm = max(2.5, min(config.scan.island_size_mm, max_span / 2.2))
            nx_isl = max(2, math.ceil(spec.footprint_x_mm / island_mm))
            ny_isl = max(2, math.ceil(spec.footprint_y_mm / island_mm))
            x_origin = cx - (nx_isl * island_mm) * 0.5
            y_origin = cy - (ny_isl * island_mm) * 0.5
            # Shift island grid each layer by 1 mm (Concept Laser inter-layer shift!)
            shift = ((layer_idx % 3) - 1) * (island_mm * 0.18)

            # Checkerboard order: even-parity islands first, then odd-parity islands
            island_coords = [
                (ix, iy)
                for parity in (0, 1)
                for iy in range(ny_isl)
                for ix in range(nx_isl)
                if (ix + iy) % 2 == parity
            ]

            island_counter = 0
            for ix, iy in island_coords:
                bx0 = x_origin + ix * island_mm + shift
                bx1 = bx0 + island_mm
                by0 = y_origin + iy * island_mm + shift
                by1 = by0 + island_mm
                icx, icy = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
                # Alternate 0° / 90° between adjacent checkerboard islands + layer rotation
                isl_angle = (angle_deg + (90.0 if (ix + iy) % 2 == 1 else 0.0)) % 180.0
                n_lines = max(2, int(round(island_mm / visual_hatch_mm)))
                added_for_island = False
                for line_i in range(n_lines):
                    offset = -island_mm * 0.45 + (line_i + 0.5) * (island_mm * 0.9 / n_lines)
                    reverse = line_i % 2 == 1
                    lx0 = icx + (island_mm * 0.5 if reverse else -island_mm * 0.5)
                    lx1 = icx + (-island_mm * 0.5 if reverse else island_mm * 0.5)
                    ly = icy + offset
                    rx0, ry0 = _rotate_xy(lx0, ly, icx, icy, isl_angle)
                    rx1, ry1 = _rotate_xy(lx1, ly, icx, icy, isl_angle)
                    clipped = _clip_line_to_slice(part_id, rx0, ry0, rx1, ry1, cx, cy, slc, 36)
                    for p0, p1 in clipped:
                        seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                        vectors.append(
                            {
                                "index": vec_idx,
                                "x0_mm": round(p0[0], 3),
                                "y0_mm": round(p0[1], 3),
                                "x1_mm": round(p1[0], 3),
                                "y1_mm": round(p1[1], 3),
                                "vector_type": "infill",
                                "island_id": island_counter + 1,
                                "length_mm": round(seg_len, 3),
                            }
                        )
                        vec_idx += 1
                        total_scan_length_mm += seg_len
                        added_for_island = True
                if added_for_island:
                    island_counter += 1
            total_island_count += island_counter

        elif strategy == "stripe":
            # Parallel Stripes (typically 2-3 stripes across part width)
            num_stripes = 3
            stripe_len = (2.0 * span) / num_stripes
            n_lines = max(4, int(round((2.0 * span) / visual_hatch_mm)))
            for s_idx in range(num_stripes):
                sx_start = -span + s_idx * stripe_len
                sx_end = sx_start + stripe_len
                for line_i in range(n_lines):
                    y_off = -span + (line_i + 0.5) * ((2.0 * span) / n_lines)
                    reverse = line_i % 2 == 1
                    lx0 = cx + (sx_end if reverse else sx_start)
                    lx1 = cx + (sx_start if reverse else sx_end)
                    ly = cy + y_off
                    rx0, ry0 = _rotate_xy(lx0, ly, cx, cy, angle_deg)
                    rx1, ry1 = _rotate_xy(lx1, ly, cx, cy, angle_deg)
                    clipped = _clip_line_to_slice(part_id, rx0, ry0, rx1, ry1, cx, cy, slc, 48)
                    for p0, p1 in clipped:
                        seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                        vectors.append(
                            {
                                "index": vec_idx,
                                "x0_mm": round(p0[0], 3),
                                "y0_mm": round(p0[1], 3),
                                "x1_mm": round(p1[0], 3),
                                "y1_mm": round(p1[1], 3),
                                "vector_type": "infill",
                                "island_id": s_idx + 1,
                                "length_mm": round(seg_len, 3),
                            }
                        )
                        vec_idx += 1
                        total_scan_length_mm += seg_len

        else:
            # Bidirectional Rotated Meander / Raster / Contour+Hatch
            n_lines = max(5, int(round((2.0 * span) / visual_hatch_mm)))
            for line_i in range(n_lines):
                y_off = -span + (line_i + 0.5) * ((2.0 * span) / n_lines)
                reverse = line_i % 2 == 1
                lx0 = cx + (span if reverse else -span)
                lx1 = cx + (-span if reverse else span)
                ly = cy + y_off
                rx0, ry0 = _rotate_xy(lx0, ly, cx, cy, angle_deg)
                rx1, ry1 = _rotate_xy(lx1, ly, cx, cy, angle_deg)
                clipped = _clip_line_to_slice(part_id, rx0, ry0, rx1, ry1, cx, cy, slc, 64)
                for p0, p1 in clipped:
                    seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                    vectors.append(
                        {
                            "index": vec_idx,
                            "x0_mm": round(p0[0], 3),
                            "y0_mm": round(p0[1], 3),
                            "x1_mm": round(p1[0], 3),
                            "y1_mm": round(p1[1], 3),
                            "vector_type": "infill",
                            "island_id": 1,
                            "length_mm": round(seg_len, 3),
                        }
                    )
                    vec_idx += 1
                    total_scan_length_mm += seg_len

        total_vectors += len(vectors)
        layers_out.append(
            {
                "layer_index": layer_idx,
                "z_mm": slc.z_mm,
                "z_fraction": slc.z_fraction,
                "rotation_deg": round(angle_deg, 1),
                "contour_loops": [
                    [[round(pt[0], 3), round(pt[1], 3)] for pt in loop]
                    for loop in slc.contour_loops
                ],
                "vector_count": len(vectors),
                "vectors": vectors,
            }
        )

    # Real-world EOS M 300-4 physical build-time estimate (scaled by hatch density & laser count)
    density_scale = max(1.0, visual_hatch_mm / max(real_hatch_mm, 0.02))
    real_scan_length_mm = total_scan_length_mm * density_scale
    num_lasers = config.laser.num_lasers
    # Multi-laser overlap efficiency factor (~1.0x for 1 laser, ~1.85x for 2, ~3.4x for quad)
    multi_laser_speedup = {1: 1.0, 2: 1.85, 4: 3.4}.get(num_lasers, 1.0)
    lasing_time_s = (real_scan_length_mm / max(speed_mm_s, 1.0)) / multi_laser_speedup
    recoat_time_s = num_layers * 6.5  # High-speed bidirectional EOS M 300-4 recoater
    purge_and_preheat_s = 180.0
    total_build_time_s = purge_and_preheat_s + lasing_time_s + recoat_time_s
    effective_mean_power_w = (
        float(np.mean(ai_all_powers)) if (strategy == "ai_adaptive" and ai_all_powers) else power_w
    )
    total_energy_kj = (
        effective_mean_power_w * (real_scan_length_mm / max(speed_mm_s, 1.0))
    ) / 1000.0

    ai_summary: dict[str, Any] | None = None
    if strategy == "ai_adaptive":
        ai_summary = {
            "enabled": True,
            "nominal_power_w": round(power_w, 2),
            "mean_power_w": round(effective_mean_power_w, 2),
            "min_power_w": round(min(ai_all_powers), 2) if ai_all_powers else round(power_w, 2),
            "max_power_w": round(max(ai_all_powers), 2) if ai_all_powers else round(power_w, 2),
            "overhang_vector_count": ai_overhang_vectors,
            "overhang_vector_pct": round(
                100.0 * ai_overhang_vectors / max(1, total_vectors), 1
            ),
            "short_edge_vector_count": ai_short_edge_vectors,
            "preheat_comp_vector_count": ai_preheat_comp_vectors,
            "hotspot_reduction_pct": (
                round(float(np.mean(ai_hotspot_reductions)), 1) if ai_hotspot_reductions else 0.0
            ),
            "uniformity_gain_pct": (
                round(float(np.mean(ai_uniformity_gains)), 1) if ai_uniformity_gains else 0.0
            ),
            "baseline_peak_preheat_k": (
                round(float(np.mean(ai_base_peaks)), 1) if ai_base_peaks else 0.0
            ),
            "ai_peak_preheat_k": round(float(np.mean(ai_opt_peaks)), 1) if ai_opt_peaks else 0.0,
            "baseline_preheat_std_k": (
                round(float(np.mean(ai_base_stds)), 1) if ai_base_stds else 0.0
            ),
            "ai_preheat_std_k": round(float(np.mean(ai_opt_stds)), 1) if ai_opt_stds else 0.0,
        }

    return {
        "part": {
            "id": spec.id,
            "name": spec.name,
            "description": spec.description,
            "footprint_x_mm": spec.footprint_x_mm,
            "footprint_y_mm": spec.footprint_y_mm,
            "height_mm": spec.height_mm,
            "plate_size_mm": round(plate_size_mm, 2),
            "stl_summary": stl_record.to_summary_dict() if stl_record is not None else None,
        },
        "strategy": strategy,
        "num_lasers": num_lasers,
        "include_contour": config.scan.include_contour or strategy == "contour_hatch",
        "layer_rotation_deg": rotation_step,
        "num_layers": num_layers,
        "total_vectors": total_vectors,
        "total_islands": total_island_count,
        "visual_scan_length_mm": round(total_scan_length_mm, 2),
        "estimated_real_scan_length_m": round(real_scan_length_mm / 1000.0, 2),
        "estimated_lasing_time_s": round(lasing_time_s, 2),
        "estimated_total_build_time_min": round(total_build_time_s / 60.0, 2),
        "estimated_energy_kj": round(total_energy_kj, 3),
        "ai_summary": ai_summary,
        "layers": layers_out,
    }
