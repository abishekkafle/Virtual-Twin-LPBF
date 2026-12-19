"""Parametric LPBF benchmark part geometries and 2D layer-by-layer slicing."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

PartGeometryId = Literal[
    "density_cube",
    "tensile_bar",
    "overhang_bridge",
    "hollow_cylinder",
    "single_pad",
    "custom_stl",
]


@dataclass(frozen=True)
class PartSpec:
    """Metadata and nominal envelope for a benchmark LPBF part."""

    id: PartGeometryId
    name: str
    description: str
    footprint_x_mm: float
    footprint_y_mm: float
    height_mm: float
    default_layers: int


@dataclass(frozen=True)
class SliceBox:
    """Axis-aligned rectangular region belonging to a sliced layer cross-section (mm)."""

    x_min: float
    x_max: float
    y_min: float
    y_max: float


@dataclass(frozen=True)
class LayerSlice:
    """Cross-section description of a part at a specific build layer (mm)."""

    layer_index: int
    z_mm: float
    contour_loops: tuple[tuple[tuple[float, float], ...], ...]
    # Normalized 0..1 height fraction for smooth 3D visual stacking
    z_fraction: float


PART_CATALOG: dict[PartGeometryId, PartSpec] = {
    "density_cube": PartSpec(
        id="density_cube",
        name="Density Cube",
        description="Standard 10×10 mm LPBF porosity and microstructure qualification coupon.",
        footprint_x_mm=10.0,
        footprint_y_mm=10.0,
        height_mm=10.0,
        default_layers=12,
    ),
    "tensile_bar": PartSpec(
        id="tensile_bar",
        name="ASTM Tensile Bar",
        description="Sub-size ASTM E8 horizontal tensile dogbone specimen for mechanical testing.",
        footprint_x_mm=24.0,
        footprint_y_mm=8.0,
        height_mm=4.0,
        default_layers=10,
    ),
    "overhang_bridge": PartSpec(
        id="overhang_bridge",
        name="Overhang Bridge",
        description=(
            "Unsupported arch/bridge artifact testing thermal warpage and downskin melting."
        ),
        footprint_x_mm=18.0,
        footprint_y_mm=8.0,
        height_mm=9.0,
        default_layers=14,
    ),
    "hollow_cylinder": PartSpec(
        id="hollow_cylinder",
        name="Thin-Wall Ring",
        description=(
            "Precision hollow thin-wall cylinder showcasing Mlab 200R fine-feature resolution."
        ),
        footprint_x_mm=12.0,
        footprint_y_mm=12.0,
        height_mm=10.0,
        default_layers=12,
    ),
    "single_pad": PartSpec(
        id="single_pad",
        name="Mesoscale Pad",
        description="Compact multi-track mesoscale pad for direct melt-pool and FEA calibration.",
        footprint_x_mm=3.0,
        footprint_y_mm=1.8,
        height_mm=0.25,
        default_layers=4,
    ),
}


def _rect_loop(x0: float, y0: float, x1: float, y1: float) -> tuple[tuple[float, float], ...]:
    return ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))


def _circle_loop(
    cx: float, cy: float, radius: float, segments: int = 36
) -> tuple[tuple[float, float], ...]:
    pts = [
        (
            cx + radius * math.cos(2.0 * math.pi * i / segments),
            cy + radius * math.sin(2.0 * math.pi * i / segments),
        )
        for i in range(segments)
    ]
    pts.append(pts[0])
    return tuple(pts)


def _dogbone_loop(
    cx: float, cy: float, length: float, grip_w: float
) -> tuple[tuple[float, float], ...]:
    """Symmetric ASTM-style horizontal tensile dogbone polygon centered at (cx, cy)."""
    hl = length * 0.5
    hg = grip_w * 0.5
    hn = grip_w * 0.27  # gauge neck half-width
    gl = length * 0.24  # gauge half-length
    tr = length * 0.31  # transition shoulder x
    pts = [
        (cx - hl, cy - hg),
        (cx - tr, cy - hg),
        (cx - gl, cy - hn),
        (cx + gl, cy - hn),
        (cx + tr, cy - hg),
        (cx + hl, cy - hg),
        (cx + hl, cy + hg),
        (cx + tr, cy + hg),
        (cx + gl, cy + hn),
        (cx - gl, cy + hn),
        (cx - tr, cy + hg),
        (cx - hl, cy + hg),
        (cx - hl, cy - hg),
    ]
    return tuple(pts)


def point_in_polygon(x: float, y: float, poly: tuple[tuple[float, float], ...]) -> bool:
    """Ray-casting point-in-polygon check."""
    inside = False
    n = len(poly) - 1
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[i + 1]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-15) + x1):
            inside = not inside
    return inside


def point_in_part_slice(
    part_id: PartGeometryId,
    x: float,
    y: float,
    cx: float,
    cy: float,
    z_frac: float,
    loops: tuple[tuple[tuple[float, float], ...], ...],
) -> bool:
    """Check whether (x, y) lies inside the solid material of a sliced layer."""
    if part_id == "custom_stl":
        # Even-odd parity supports arbitrary multi-island slices and internal holes/bores
        hits = sum(1 for loop in loops if point_in_polygon(x, y, loop))
        return (hits % 2) == 1
    if part_id == "hollow_cylinder":
        # Outer circle minus inner bore
        r_outer = PART_CATALOG[part_id].footprint_x_mm * 0.5
        r_inner = r_outer * 0.58
        dist = math.hypot(x - cx, y - cy)
        return r_inner <= dist <= r_outer
    if part_id == "overhang_bridge" and z_frac < 0.62:
        # Two separate support pillars below the bridge deck
        return any(point_in_polygon(x, y, loop) for loop in loops)
    return any(point_in_polygon(x, y, loop) for loop in loops)


def slice_part_layers(
    part_id: PartGeometryId,
    num_layers: int,
    layer_thickness_um: float,
    center_xy_mm: tuple[float, float] = (50.0, 50.0),
) -> list[LayerSlice]:
    """Slice a benchmark LPBF part into num_layers 2D cross-sections."""
    spec = PART_CATALOG[part_id]
    cx, cy = center_xy_mm
    t_mm = layer_thickness_um * 1e-3
    slices: list[LayerSlice] = []

    for idx in range(num_layers):
        z_frac = idx / max(1, num_layers - 1) if num_layers > 1 else 0.0
        z_mm = (idx + 1) * t_mm

        if part_id in ("density_cube", "single_pad"):
            hx = spec.footprint_x_mm * 0.5
            hy = spec.footprint_y_mm * 0.5
            loops = (_rect_loop(cx - hx, cy - hy, cx + hx, cy + hy),)

        elif part_id == "tensile_bar":
            loops = (_dogbone_loop(cx, cy, spec.footprint_x_mm, spec.footprint_y_mm),)

        elif part_id == "overhang_bridge":
            hx = spec.footprint_x_mm * 0.5
            hy = spec.footprint_y_mm * 0.5
            if z_frac < 0.62:
                # Left & right vertical pillars
                pillar_w = spec.footprint_x_mm * 0.24
                left = _rect_loop(cx - hx, cy - hy, cx - hx + pillar_w, cy + hy)
                right = _rect_loop(cx + hx - pillar_w, cy - hy, cx + hx, cy + hy)
                loops = (left, right)
            else:
                # Full spanning bridge top beam
                loops = (_rect_loop(cx - hx, cy - hy, cx + hx, cy + hy),)

        elif part_id == "hollow_cylinder":
            r_outer = spec.footprint_x_mm * 0.5
            r_inner = r_outer * 0.58
            loops = (_circle_loop(cx, cy, r_outer, 36), _circle_loop(cx, cy, r_inner, 28))

        else:
            hx = spec.footprint_x_mm * 0.5
            hy = spec.footprint_y_mm * 0.5
            loops = (_rect_loop(cx - hx, cy - hy, cx + hx, cy + hy),)

        slices.append(
            LayerSlice(
                layer_index=idx,
                z_mm=round(z_mm, 4),
                contour_loops=loops,
                z_fraction=round(z_frac, 4),
            )
        )

    return slices
