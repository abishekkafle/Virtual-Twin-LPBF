"""Pure-NumPy Binary & ASCII STL parser, overhang analyzer, and 2D Z-plane slicer.

Designed for zero heavy native dependencies (runs cleanly in GitHub CI and local workstations)
while slicing real CAD meshes into closed contour loops with even-odd hole support for
Concept Laser Mlab 200R scan-path generation and AI downskin overhang detection.
"""

from __future__ import annotations

import math
import struct
import threading
import uuid
from dataclasses import dataclass
from typing import Any

import numpy as np

from lpbf_sim.parts import LayerSlice, point_in_polygon

MAX_STL_BYTES = 25 * 1024 * 1024  # 25 MB safety limit
MAX_STL_TRIANGLES = 250_000


@dataclass(frozen=True)
class StlMeshRecord:
    """Validated, Z-grounded custom STL mesh centered at X=0, Y=0, Z>=0 (mm)."""

    stl_id: str
    filename: str
    name: str
    triangles: np.ndarray  # shape (N, 3, 3), float64, mm, grounded to z_min = 0, centered in XY
    normals: np.ndarray  # shape (N, 3), float64 unit normals
    size_x_mm: float
    size_y_mm: float
    size_z_mm: float
    triangle_count: int
    volume_mm3: float
    surface_area_mm2: float
    overhang_area_mm2: float
    overhang_area_pct: float
    scale_applied: float
    fits_50: bool
    fits_70: bool
    fits_100: bool

    def to_summary_dict(self) -> dict[str, Any]:
        return {
            "stl_id": self.stl_id,
            "filename": self.filename,
            "name": self.name,
            "footprint_x_mm": round(self.size_x_mm, 2),
            "footprint_y_mm": round(self.size_y_mm, 2),
            "height_mm": round(self.size_z_mm, 2),
            "triangle_count": self.triangle_count,
            "volume_mm3": round(self.volume_mm3, 2),
            "surface_area_mm2": round(self.surface_area_mm2, 2),
            "overhang_area_mm2": round(self.overhang_area_mm2, 2),
            "overhang_area_pct": round(self.overhang_area_pct, 1),
            "scale_applied": round(self.scale_applied, 4),
            "fits_modules": {
                "50x50x80": self.fits_50,
                "70x70x80": self.fits_70,
                "100x100x100": self.fits_100,
            },
        }


def _parse_binary_stl(data: bytes) -> np.ndarray:
    """Parse binary STL bytes into an (N, 3, 3) float64 vertex array."""
    if len(data) < 84:
        raise ValueError("STL file is too short to be valid.")
    tri_count = struct.unpack_from("<I", data, 80)[0]
    expected_len = 84 + tri_count * 50
    if tri_count == 0 or tri_count > MAX_STL_TRIANGLES or len(data) < expected_len:
        raise ValueError("Invalid binary STL triangle count or truncated file.")
    dt = np.dtype(
        [
            ("normal", "<f4", (3,)),
            ("v", "<f4", (3, 3)),
            ("attr", "<u2"),
        ]
    )
    arr = np.frombuffer(data, dtype=dt, count=tri_count, offset=84)
    return arr["v"].astype(np.float64, copy=True)


def _parse_ascii_stl(text: str) -> np.ndarray:
    """Parse ASCII STL text into an (N, 3, 3) float64 vertex array."""
    verts: list[tuple[float, float, float]] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line.lower().startswith("vertex "):
            parts = line.split()
            if len(parts) >= 4:
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
                if len(verts) > MAX_STL_TRIANGLES * 3:
                    raise ValueError(f"STL exceeds maximum {MAX_STL_TRIANGLES} triangles.")
    if len(verts) < 3 or len(verts) % 3 != 0:
        raise ValueError("ASCII STL contains no complete triangles.")
    return np.asarray(verts, dtype=np.float64).reshape(-1, 3, 3)


def parse_stl_bytes(data: bytes) -> np.ndarray:
    """Auto-detect Binary vs. ASCII STL and return (N, 3, 3) vertex array."""
    if not data:
        raise ValueError("Uploaded STL file is empty.")
    if len(data) > MAX_STL_BYTES:
        raise ValueError(f"STL file exceeds {MAX_STL_BYTES // (1024 * 1024)} MB limit.")

    # Binary STL check: exact size match (84 + 50 * N) is the most reliable indicator,
    # because some binary STLs start with the ASCII bytes "solid ".
    if len(data) >= 84:
        tri_count = struct.unpack_from("<I", data, 80)[0]
        if tri_count > 0 and len(data) == 84 + tri_count * 50:
            return _parse_binary_stl(data)

    # Try ASCII STL if it looks like UTF-8/ASCII text starting with "solid"
    head = data[:256].lstrip()
    if head.lower().startswith(b"solid"):
        try:
            text = data.decode("utf-8", errors="strict")
            if "facet" in text.lower() and "vertex" in text.lower():
                return _parse_ascii_stl(text)
        except UnicodeDecodeError:
            pass

    # Fallback to binary parser (handles trailing padding bytes)
    return _parse_binary_stl(data)


def _compute_normals_and_metrics(
    tris: np.ndarray,
    overhang_angle_deg: float = 45.0,
) -> tuple[np.ndarray, float, float, float]:
    """Compute unit normals, volume (mm^3), surface area (mm^2), and downskin overhang area."""
    v0 = tris[:, 0, :]
    v1 = tris[:, 1, :]
    v2 = tris[:, 2, :]
    cross = np.cross(v1 - v0, v2 - v0)
    dbl_areas = np.linalg.norm(cross, axis=1)
    areas = 0.5 * dbl_areas
    safe_norm = np.where(dbl_areas > 1e-12, dbl_areas, 1.0)[:, None]
    normals = cross / safe_norm

    # Signed tetrahedron volume sum (abs handles inverted winding cleanly)
    signed_vol = float(np.sum(np.einsum("ij,ij->i", v0, cross)) / 6.0)
    volume_mm3 = abs(signed_vol)
    surface_area_mm2 = float(np.sum(areas))

    # Downskin overhangs: downward-facing triangles above build plate (z > 0.25 mm)
    # whose angle from vertical exceeds overhang_angle_deg (i.e. nz < -cos(angle))
    z_centroids = (v0[:, 2] + v1[:, 2] + v2[:, 2]) / 3.0
    nz_thresh = -math.cos(math.radians(overhang_angle_deg))
    # If mesh normals are inverted (signed_vol < 0), flip normal sign for overhang detection
    nz_oriented = -normals[:, 2] if signed_vol < 0.0 else normals[:, 2]
    overhang_mask = (z_centroids > 0.25) & (nz_oriented < nz_thresh)
    overhang_area_mm2 = float(np.sum(areas[overhang_mask]))
    return normals, volume_mm3, surface_area_mm2, overhang_area_mm2


def _rotate_triangles(
    tris: np.ndarray, rot_x_deg: float = 0.0, rot_y_deg: float = 0.0, rot_z_deg: float = 0.0
) -> np.ndarray:
    """Apply XYZ Euler rotation in degrees to (N, 3, 3) vertices."""
    if abs(rot_x_deg) < 1e-6 and abs(rot_y_deg) < 1e-6 and abs(rot_z_deg) < 1e-6:
        return tris
    rx, ry, rz = map(math.radians, (rot_x_deg, rot_y_deg, rot_z_deg))
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    mx = np.array([[1.0, 0.0, 0.0], [0.0, cx, -sx], [0.0, sx, cx]])
    my = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]])
    mz = np.array([[cz, -sz, 0.0], [sz, cz, 0.0], [0.0, 0.0, 1.0]])
    rot = mz @ my @ mx
    return np.einsum("ij,nkj->nki", rot, tris)


def load_stl_mesh(
    data: bytes,
    filename: str = "custom_part.stl",
    auto_fit_module: str | None = "100x100x100",
    scale_factor: float = 1.0,
    rot_x_deg: float = 0.0,
    rot_y_deg: float = 0.0,
    rot_z_deg: float = 0.0,
) -> StlMeshRecord:
    """Parse, orient, optionally auto-fit, ground to Z=0, and analyze an STL mesh."""
    tris = parse_stl_bytes(data)
    if not np.all(np.isfinite(tris)):
        raise ValueError("STL mesh contains NaN or infinite vertex coordinates.")

    tris = _rotate_triangles(tris, rot_x_deg=rot_x_deg, rot_y_deg=rot_y_deg, rot_z_deg=rot_z_deg)

    # Filter degenerate zero-area triangles
    v0, v1, v2 = tris[:, 0, :], tris[:, 1, :], tris[:, 2, :]
    areas2 = np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)
    tris = tris[areas2 > 1e-12]
    if tris.shape[0] < 4:
        raise ValueError("STL mesh has fewer than 4 non-degenerate triangles.")

    mins = tris.reshape(-1, 3).min(axis=0)
    maxs = tris.reshape(-1, 3).max(axis=0)
    dims = maxs - mins
    if float(np.max(dims)) <= 1e-6:
        raise ValueError("STL mesh has zero bounding volume.")

    # Apply manual scale or auto-fit inside Mlab 200R build envelope if oversized / tiny meters
    applied_scale = max(1e-4, float(scale_factor))
    if auto_fit_module:
        limits_map = {
            "50x50x80": (44.0, 44.0, 72.0),
            "70x70x80": (62.0, 62.0, 72.0),
            "100x100x100": (86.0, 86.0, 88.0),
        }
        lim_x, lim_y, lim_z = limits_map.get(auto_fit_module, (86.0, 86.0, 88.0))
        scaled_dims = dims * applied_scale
        if (
            scaled_dims[0] > lim_x
            or scaled_dims[1] > lim_y
            or scaled_dims[2] > lim_z
            or float(np.max(scaled_dims)) < 2.0
        ):
            fit_scale = min(
                lim_x / max(float(dims[0]), 1e-6),
                lim_y / max(float(dims[1]), 1e-6),
                lim_z / max(float(dims[2]), 1e-6),
            )
            # If tiny (likely modeled in meters), scale up cleanly to ~28 mm characteristic size
            if float(np.max(scaled_dims)) < 2.0:
                applied_scale = min(fit_scale, 28.0 / max(float(np.max(dims)), 1e-6))
            else:
                applied_scale = fit_scale

    tris = tris * applied_scale
    mins = tris.reshape(-1, 3).min(axis=0)
    maxs = tris.reshape(-1, 3).max(axis=0)
    dims = maxs - mins

    # Center XY at (0, 0) and rest base cleanly on build plate Z = 0
    center_xy = 0.5 * (mins[:2] + maxs[:2])
    offset = np.array([center_xy[0], center_xy[1], mins[2]], dtype=np.float64)
    tris = tris - offset[None, None, :]

    normals, vol_mm3, area_mm2, ovh_area_mm2 = _compute_normals_and_metrics(tris)
    ovh_pct = (100.0 * ovh_area_mm2 / max(area_mm2, 1e-6)) if area_mm2 > 0 else 0.0

    sx, sy, sz = float(dims[0]), float(dims[1]), float(dims[2])
    stem = filename.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    clean_name = stem[:-4] if stem.lower().endswith(".stl") else stem
    clean_name = clean_name.replace("_", " ").replace("-", " ").strip() or "Custom CAD Part"

    return StlMeshRecord(
        stl_id=uuid.uuid4().hex[:10],
        filename=stem,
        name=clean_name,
        triangles=tris,
        normals=normals,
        size_x_mm=sx,
        size_y_mm=sy,
        size_z_mm=sz,
        triangle_count=int(tris.shape[0]),
        volume_mm3=vol_mm3,
        surface_area_mm2=area_mm2,
        overhang_area_mm2=ovh_area_mm2,
        overhang_area_pct=ovh_pct,
        scale_applied=applied_scale,
        fits_50=(sx <= 50.0 and sy <= 50.0 and sz <= 80.0),
        fits_70=(sx <= 70.0 and sy <= 70.0 and sz <= 80.0),
        fits_100=(sx <= 100.0 and sy <= 100.0 and sz <= 100.0),
    )


def _intersect_triangles_with_z(
    tris: np.ndarray,
    z_plane: float,
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Vectorized triangle-plane intersection returning 2D line segments at z = z_plane."""
    z = tris[:, :, 2]  # shape (N, 3)
    z_min = z.min(axis=1)
    z_max = z.max(axis=1)
    # Strict crossing (avoid double-counting coplanar edges by nudging exact vertex hits)
    mask = (z_min < z_plane) & (z_max > z_plane)
    if not np.any(mask):
        return []

    cand = tris[mask]  # (M, 3, 3)
    zc = cand[:, :, 2]
    # Perturb vertices lying exactly on z_plane by tiny deterministic epsilon
    zc = np.where(np.abs(zc - z_plane) < 1e-9, z_plane + 1e-7, zc)
    above = zc > z_plane  # (M, 3)

    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
    edges = ((0, 1), (1, 2), (2, 0))
    for i in range(cand.shape[0]):
        pts: list[tuple[float, float]] = []
        tri = cand[i]
        zi = zc[i]
        ai = above[i]
        for a, b in edges:
            if ai[a] != ai[b]:
                t = (z_plane - zi[a]) / (zi[b] - zi[a])
                px = float(tri[a, 0] + t * (tri[b, 0] - tri[a, 0]))
                py = float(tri[a, 1] + t * (tri[b, 1] - tri[a, 1]))
                pts.append((px, py))
        if len(pts) == 2 and math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) > 1e-5:
            segments.append((pts[0], pts[1]))
    return segments


def _simplify_closed_loop(
    pts: list[tuple[float, float]],
    tol_mm: float = 0.03,
) -> tuple[tuple[float, float], ...]:
    """Remove near-collinear redundant vertices along a closed 2D polygon loop."""
    if len(pts) <= 4:
        if pts and pts[0] != pts[-1]:
            pts = [*pts, pts[0]]
        return tuple(pts)

    ring = pts[:-1] if pts[0] == pts[-1] else list(pts)
    cleaned: list[tuple[float, float]] = []
    n = len(ring)
    for i in range(n):
        p_prev = ring[(i - 1) % n]
        p_curr = ring[i]
        p_next = ring[(i + 1) % n]
        vx1, vy1 = p_curr[0] - p_prev[0], p_curr[1] - p_prev[1]
        vx2, vy2 = p_next[0] - p_curr[0], p_next[1] - p_curr[1]
        len1 = math.hypot(vx1, vy1)
        len2 = math.hypot(vx2, vy2)
        if len1 < 1e-5 or len2 < 1e-5:
            continue
        # Perpendicular height of triangle (p_prev, p_curr, p_next)
        base = math.hypot(p_next[0] - p_prev[0], p_next[1] - p_prev[1])
        cross = abs(vx1 * vy2 - vy1 * vx2)
        if base > 1e-6 and (cross / base) < tol_mm and len(ring) > 12:
            continue
        cleaned.append(p_curr)

    if len(cleaned) < 3:
        cleaned = ring
    cleaned.append(cleaned[0])
    return tuple(cleaned)


def _chain_segments_to_loops(
    segments: list[tuple[tuple[float, float], tuple[float, float]]],
    cx_mm: float,
    cy_mm: float,
    snap_tol_mm: float = 0.02,
) -> tuple[tuple[tuple[float, float], ...], ...]:
    """Stitch unordered 2D intersection segments into closed, offset polygon loops."""
    if not segments:
        return ()

    inv_tol = 1.0 / max(snap_tol_mm, 1e-4)

    def _key(pt: tuple[float, float]) -> tuple[int, int]:
        return (int(round(pt[0] * inv_tol)), int(round(pt[1] * inv_tol)))

    # Build adjacency list from quantized endpoint -> list of (seg_idx, other_pt)
    adj: dict[tuple[int, int], list[tuple[int, tuple[float, float]]]] = {}
    for s_idx, (p0, p1) in enumerate(segments):
        k0, k1 = _key(p0), _key(p1)
        if k0 == k1:
            continue
        adj.setdefault(k0, []).append((s_idx, p1))
        adj.setdefault(k1, []).append((s_idx, p0))

    used = [False] * len(segments)
    loops: list[tuple[tuple[float, float], ...]] = []

    for s_idx, (p0, p1) in enumerate(segments):
        if used[s_idx]:
            continue
        used[s_idx] = True
        chain: list[tuple[float, float]] = [p0, p1]
        start_k = _key(p0)

        # Follow connected neighbors forward
        while True:
            cur_pt = chain[-1]
            cur_k = _key(cur_pt)
            if cur_k == start_k and len(chain) >= 4:
                break
            nxt_found = False
            for cand_idx, other_pt in adj.get(cur_k, ()):
                if not used[cand_idx]:
                    used[cand_idx] = True
                    chain.append(other_pt)
                    nxt_found = True
                    break
            if not nxt_found:
                break

        # If open chain, also extend backward from chain[0]
        if _key(chain[-1]) != _key(chain[0]):
            chain.reverse()
            while True:
                cur_pt = chain[-1]
                cur_k = _key(cur_pt)
                nxt_found = False
                for cand_idx, other_pt in adj.get(cur_k, ()):
                    if not used[cand_idx]:
                        used[cand_idx] = True
                        chain.append(other_pt)
                        nxt_found = True
                        break
                if not nxt_found:
                    break

        if len(chain) >= 3:
            shifted = [(pt[0] + cx_mm, pt[1] + cy_mm) for pt in chain]
            simp = _simplify_closed_loop(shifted)
            if len(simp) >= 4:
                # Filter microscopic noise loops
                area = abs(_polygon_signed_area(simp))
                if area > 0.02:
                    loops.append(simp)

    # Sort outer loops (larger area) first so Three.js & SVG draw holes cleanly on top
    loops.sort(key=lambda lp: abs(_polygon_signed_area(lp)), reverse=True)
    return tuple(loops)


def _polygon_signed_area(loop: tuple[tuple[float, float], ...]) -> float:
    area = 0.0
    for i in range(len(loop) - 1):
        x1, y1 = loop[i]
        x2, y2 = loop[i + 1]
        area += x1 * y2 - x2 * y1
    return 0.5 * area


def slice_stl_mesh(
    record: StlMeshRecord,
    num_layers: int,
    center_xy_mm: tuple[float, float],
) -> list[LayerSlice]:
    """Slice a custom STL mesh into num_layers evenly distributed Z cross-sections."""
    cx, cy = center_xy_mm
    n_layers = max(1, min(24, num_layers))
    z_height = max(record.size_z_mm, 0.2)
    slices: list[LayerSlice] = []

    for idx in range(n_layers):
        # Sample interior of each layer band so Z=0 and Z=H coplanar caps never produce empty slices
        z_frac = (idx + 0.5) / n_layers
        z_plane = z_frac * z_height
        segs = _intersect_triangles_with_z(record.triangles, z_plane)
        loops = _chain_segments_to_loops(segs, cx_mm=cx, cy_mm=cy)

        # If a narrow geometric pinch produces an empty slice, retry with tiny vertical jitter
        if not loops:
            for jitter in (0.015 * z_height / n_layers, -0.015 * z_height / n_layers):
                segs = _intersect_triangles_with_z(
                    record.triangles, max(1e-4, min(z_height - 1e-4, z_plane + jitter))
                )
                loops = _chain_segments_to_loops(segs, cx_mm=cx, cy_mm=cy)
                if loops:
                    break

        slices.append(
            LayerSlice(
                layer_index=idx,
                z_mm=round(z_plane, 4),
                contour_loops=loops,
                z_fraction=round(idx / max(1, n_layers - 1) if n_layers > 1 else 0.0, 4),
            )
        )
    return slices


def point_in_stl_slice(
    x: float,
    y: float,
    loops: tuple[tuple[tuple[float, float], ...], ...],
) -> bool:
    """Even-odd point-in-slice check supporting arbitrary outer islands and internal holes."""
    if not loops:
        return False
    hits = 0
    for loop in loops:
        if point_in_polygon(x, y, loop):
            hits += 1
    return (hits % 2) == 1


def build_sample_aerospace_bracket_stl() -> bytes:
    """Generate a real binary STL of an LPBF aerospace topology-style mounting bracket.

    Features a base flange with mounting holes, angled gusset legs, and an upper
    cantilevered overhang lug with a central weight-relief bore (great test for
    both hole-aware slicing and AI downskin overhang detection!).
    """
    pt3 = tuple[float, float, float]
    tris: list[tuple[pt3, pt3, pt3]] = []

    def _add_box(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> None:
        p = [
            (x0, y0, z0),
            (x1, y0, z0),
            (x1, y1, z0),
            (x0, y1, z0),
            (x0, y0, z1),
            (x1, y0, z1),
            (x1, y1, z1),
            (x0, y1, z1),
        ]
        faces = [
            (0, 2, 1), (0, 3, 2),  # bottom (-z)
            (4, 5, 6), (4, 6, 7),  # top (+z)
            (0, 1, 5), (0, 5, 4),  # front (-y)
            (2, 3, 7), (2, 7, 6),  # back (+y)
            (0, 4, 7), (0, 7, 3),  # left (-x)
            (1, 2, 6), (1, 6, 5),  # right (+x)
        ]
        for a, b, c in faces:
            tris.append((p[a], p[b], p[c]))

    def _add_hollow_cyl(
        cx: float, cy: float, z0: float, z1: float, r_out: float, r_in: float, segs: int = 24
    ) -> None:
        for i in range(segs):
            a0 = 2.0 * math.pi * i / segs
            a1 = 2.0 * math.pi * ((i + 1) % segs) / segs
            c0, s0 = math.cos(a0), math.sin(a0)
            c1, s1 = math.cos(a1), math.sin(a1)
            ob0 = (cx + r_out * c0, cy + r_out * s0, z0)
            ob1 = (cx + r_out * c1, cy + r_out * s1, z0)
            ot0 = (cx + r_out * c0, cy + r_out * s0, z1)
            ot1 = (cx + r_out * c1, cy + r_out * s1, z1)
            ib0 = (cx + r_in * c0, cy + r_in * s0, z0)
            ib1 = (cx + r_in * c1, cy + r_in * s1, z0)
            it0 = (cx + r_in * c0, cy + r_in * s0, z1)
            it1 = (cx + r_in * c1, cy + r_in * s1, z1)
            # Outer wall
            tris.append((ob0, ob1, ot1))
            tris.append((ob0, ot1, ot0))
            # Inner bore wall (inward normal)
            tris.append((ib0, it1, ib1))
            tris.append((ib0, it0, it1))
            # Top & bottom annulus caps
            tris.append((ot0, ot1, it1))
            tris.append((ot0, it1, it0))
            tris.append((ob0, ib1, ob1))
            tris.append((ob0, ib0, ib1))

    # 1) Twin base feet with space between them (26 x 14 mm footprint)
    _add_box(-13.0, -5.5, -7.0, 7.0, 0.0, 3.2)
    _add_box(5.5, 13.0, -7.0, 7.0, 0.0, 3.2)
    # 2) Twin vertical stanchion columns
    _add_box(-11.0, -6.0, -5.5, 5.5, 3.2, 10.5)
    _add_box(6.0, 11.0, -5.5, 5.5, 3.2, 10.5)
    # 3) Spanning upper overhang flange (creates real unsupported downskin region at Z=10.5 mm!)
    _add_box(-12.0, 12.0, -6.0, 6.0, 10.5, 13.8)
    # 4) Central hollow bearing boss on top of flange (creates circular outer + inner bore hole!)
    _add_hollow_cyl(0.0, 0.0, 13.8, 19.0, r_out=5.4, r_in=2.7, segs=28)

    header = b"Virtual Twin LPBF Sample Aerospace Bracket (mm)".ljust(80, b"\x00")
    out = bytearray(header)
    out.extend(struct.pack("<I", len(tris)))
    for v0, v1, v2 in tris:
        ux, uy, uz = v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]
        vx, vy, vz = v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        out.extend(
            struct.pack(
                "<12fH",
                nx / ln,
                ny / ln,
                nz / ln,
                v0[0],
                v0[1],
                v0[2],
                v1[0],
                v1[1],
                v1[2],
                v2[0],
                v2[1],
                v2[2],
                0,
            )
        )
    return bytes(out)


class CustomStlRegistry:
    """Thread-safe in-memory store for uploaded custom STL CAD models."""

    def __init__(self, max_items: int = 16) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, StlMeshRecord] = {}
        self._order: list[str] = []
        self._max_items = max_items

    def add(self, record: StlMeshRecord) -> StlMeshRecord:
        with self._lock:
            self._items[record.stl_id] = record
            self._order.append(record.stl_id)
            while len(self._order) > self._max_items:
                old_id = self._order.pop(0)
                self._items.pop(old_id, None)
            return record

    def get(self, stl_id: str | None) -> StlMeshRecord | None:
        if not stl_id:
            return None
        with self._lock:
            return self._items.get(stl_id)

    def latest(self) -> StlMeshRecord | None:
        with self._lock:
            if not self._order:
                return None
            return self._items.get(self._order[-1])

    def list_summaries(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                self._items[sid].to_summary_dict()
                for sid in reversed(self._order)
                if sid in self._items
            ]


# Global registry shared by FastAPI endpoints and scan-path planner
STL_REGISTRY = CustomStlRegistry()
