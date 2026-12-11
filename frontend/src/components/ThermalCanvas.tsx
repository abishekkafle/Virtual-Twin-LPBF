import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ThermalField2D } from "../types";
import { sampleInferno } from "../utils/colormap";

interface ThermalCanvasProps {
  field: ThermalField2D;
  solidusTempK: number;
  liquidusTempK: number;
  boilingTempK: number;
  preheatTempK: number;
  invertAxis2?: boolean;
  layerThicknessUm?: number;
}

interface HoverInfo {
  xUm: number;
  yUm: number;
  tempK: number;
  phase: string;
  px: number;
  py: number;
}

/** Draw smooth marching-squares contour segments at a scalar iso-level. */
function drawIsoContour(
  ctx: CanvasRenderingContext2D,
  temps: number[][],
  nx: number,
  ny: number,
  level: number,
  plotX: number,
  plotY: number,
  plotW: number,
  plotH: number,
  invertY: boolean
) {
  const toScreen = (ix: number, iy: number): [number, number] => {
    const sx = plotX + (ix / (nx - 1)) * plotW;
    const sy = invertY
      ? plotY + (iy / (ny - 1)) * plotH
      : plotY + (1 - iy / (ny - 1)) * plotH;
    return [sx, sy];
  };

  ctx.beginPath();
  for (let i = 0; i < nx - 1; i++) {
    for (let j = 0; j < ny - 1; j++) {
      const v00 = temps[i][j];
      const v10 = temps[i + 1][j];
      const v11 = temps[i + 1][j + 1];
      const v01 = temps[i][j + 1];

      const pts: [number, number][] = [];
      const interp = (a: number, b: number) => (level - a) / (b - a);

      if ((v00 < level) !== (v10 < level)) pts.push(toScreen(i + interp(v00, v10), j));
      if ((v10 < level) !== (v11 < level)) pts.push(toScreen(i + 1, j + interp(v10, v11)));
      if ((v11 < level) !== (v01 < level)) pts.push(toScreen(i + interp(v01, v11), j + 1));
      if ((v01 < level) !== (v00 < level)) pts.push(toScreen(i, j + interp(v00, v01)));

      if (pts.length >= 2) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
        if (pts.length === 4) {
          ctx.moveTo(pts[2][0], pts[2][1]);
          ctx.lineTo(pts[3][0], pts[3][1]);
        }
      }
    }
  }
  ctx.stroke();
}

export const ThermalCanvas: React.FC<ThermalCanvasProps> = ({
  field,
  solidusTempK,
  liquidusTempK,
  boilingTempK,
  preheatTempK,
  invertAxis2 = false,
  layerThicknessUm,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);

  const width = 560;
  const height = 340;
  const pad = { top: 18, right: 76, bottom: 44, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const { vmin, vmax } = useMemo(() => {
    let maxVal = preheatTempK + 100;
    for (const row of field.temperature_k) {
      for (const val of row) {
        if (val > maxVal) maxVal = val;
      }
    }
    return {
      vmin: preheatTempK,
      vmax: Math.min(maxVal, boilingTempK * 1.15),
    };
  }, [field.temperature_k, preheatTempK, boilingTempK]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const nx = field.axis1_um.length;
    const ny = field.axis2_um.length;
    if (nx < 2 || ny < 2) return;

    // 1. Render offscreen heatmap ImageData for smooth bilinear upscaling
    const off = document.createElement("canvas");
    off.width = nx;
    off.height = ny;
    const offCtx = off.getContext("2d");
    if (!offCtx) return;
    const img = offCtx.createImageData(nx, ny);
    const data = img.data;

    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const t = field.temperature_k[i][j];
        const norm = (t - vmin) / Math.max(vmax - vmin, 1);
        const [r, g, b] = sampleInferno(norm);
        const py = invertAxis2 ? j : ny - 1 - j;
        const idx = (py * nx + i) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    offCtx.putImageData(img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(off, pad.left, pad.top, plotW, plotH);

    // 2. Solidus (dashed cyan) & Liquidus (solid white) isotherm contours
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    drawIsoContour(
      ctx,
      field.temperature_k,
      nx,
      ny,
      solidusTempK,
      pad.left,
      pad.top,
      plotW,
      plotH,
      invertAxis2
    );

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.0;
    ctx.setLineDash([]);
    drawIsoContour(
      ctx,
      field.temperature_k,
      nx,
      ny,
      liquidusTempK,
      pad.left,
      pad.top,
      plotW,
      plotH,
      invertAxis2
    );

    // Optional powder layer thickness reference line (YZ cross-section)
    if (layerThicknessUm !== undefined && invertAxis2) {
      const zMin = field.axis2_um[0];
      const zMax = field.axis2_um[ny - 1];
      if (layerThicknessUm >= zMin && layerThicknessUm <= zMax) {
        const frac = (layerThicknessUm - zMin) / (zMax - zMin);
        const ly = pad.top + frac * plotH;
        ctx.strokeStyle = "rgba(56, 189, 248, 0.9)";
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left, ly);
        ctx.lineTo(pad.left + plotW, ly);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(9, 13, 22, 0.8)";
        ctx.fillRect(pad.left + plotW - 118, ly - 17, 112, 14);
        ctx.fillStyle = "#38bdf8";
        ctx.font = "500 10px 'JetBrains Mono', monospace";
        ctx.textAlign = "right";
        ctx.fillText(`Layer: ${layerThicknessUm.toFixed(0)} µm`, pad.left + plotW - 10, ly - 6);
      }
    }
    ctx.restore();

    // 3. Plot border & axis ticks (light minimalist styling)
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    ctx.fillStyle = "#475569";
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    const xTicks = 5;
    for (let k = 0; k <= xTicks; k++) {
      const f = k / xTicks;
      const sx = pad.left + f * plotW;
      const val = field.axis1_um[0] + f * (field.axis1_um[nx - 1] - field.axis1_um[0]);
      ctx.textAlign = "center";
      ctx.fillText(val.toFixed(0), sx, pad.top + plotH + 16);
      ctx.beginPath();
      ctx.moveTo(sx, pad.top + plotH);
      ctx.lineTo(sx, pad.top + plotH + 4);
      ctx.stroke();
    }

    const yTicks = 5;
    for (let k = 0; k <= yTicks; k++) {
      const f = k / yTicks;
      const sy = pad.top + f * plotH;
      const val = invertAxis2
        ? field.axis2_um[0] + f * (field.axis2_um[ny - 1] - field.axis2_um[0])
        : field.axis2_um[ny - 1] - f * (field.axis2_um[ny - 1] - field.axis2_um[0]);
      ctx.textAlign = "right";
      ctx.fillText(val.toFixed(0), pad.left - 8, sy + 4);
      ctx.beginPath();
      ctx.moveTo(pad.left - 4, sy);
      ctx.lineTo(pad.left, sy);
      ctx.stroke();
    }

    // Axis titles
    ctx.fillStyle = "#334155";
    ctx.font = "500 11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(field.axis1_label, pad.left + plotW / 2, height - 8);

    ctx.save();
    ctx.translate(15, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(field.axis2_label, 0, 0);
    ctx.restore();

    // 4. Colorbar on the right
    const cbX = pad.left + plotW + 14;
    const cbW = 12;
    for (let py = 0; py < plotH; py++) {
      const norm = 1 - py / (plotH - 1);
      const [r, g, b] = sampleInferno(norm);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, pad.top + py, cbW, 1.5);
    }
    ctx.strokeStyle = "#cbd5e1";
    ctx.strokeRect(cbX, pad.top, cbW, plotH);

    ctx.fillStyle = "#475569";
    ctx.font = "10px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    for (let k = 0; k <= 4; k++) {
      const f = k / 4;
      const val = vmax - f * (vmax - vmin);
      ctx.fillText(`${val.toFixed(0)}K`, cbX + cbW + 5, pad.top + f * plotH + 3.5);
    }
  }, [
    field,
    vmin,
    vmax,
    solidusTempK,
    liquidusTempK,
    invertAxis2,
    layerThicknessUm,
    plotW,
    plotH,
    pad.left,
    pad.top,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = width / rect.width;
    const scaleY = height / rect.height;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;

    if (cx < pad.left || cx > pad.left + plotW || cy < pad.top || cy > pad.top + plotH) {
      setHover(null);
      return;
    }

    const fx = (cx - pad.left) / plotW;
    const fy = (cy - pad.top) / plotH;
    const nx = field.axis1_um.length;
    const ny = field.axis2_um.length;
    const ix = Math.min(nx - 1, Math.max(0, Math.round(fx * (nx - 1))));
    const iy = invertAxis2
      ? Math.min(ny - 1, Math.max(0, Math.round(fy * (ny - 1))))
      : Math.min(ny - 1, Math.max(0, Math.round((1 - fy) * (ny - 1))));

    const tempK = field.temperature_k[ix][iy];
    const phase =
      tempK >= boilingTempK
        ? "Superheated / Vapor"
        : tempK >= liquidusTempK
          ? "Liquid Melt Pool"
          : tempK >= solidusTempK
            ? "Mushy Zone"
            : "Solid";

    setHover({
      xUm: field.axis1_um[ix],
      yUm: field.axis2_um[iy],
      tempK,
      phase,
      px: e.clientX - rect.left,
      py: e.clientY - rect.top,
    });
  };

  return (
    <div className="relative flex flex-col rounded-xl border border-slate-200/80 bg-white p-3">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-slate-900">{field.plane_name}</h3>
        <div className="flex items-center gap-2.5 text-[11px] text-slate-500 tabular-nums">
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-3 bg-slate-900" />
            T<sub>liq</sub> {liquidusTempK.toFixed(0)} K
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-3 border-t border-dashed border-sky-500" />
            T<sub>sol</sub> {solidusTempK.toFixed(0)} K
          </span>
        </div>
      </div>

      <div className="relative w-full">
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHover(null)}
          style={{ width: "100%", height: "auto", aspectRatio: `${width} / ${height}` }}
          className="block cursor-crosshair rounded-lg bg-white"
        />

        {hover && (
          <div
            className="pointer-events-none absolute z-20 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur tabular-nums"
            style={{
              left: Math.min(hover.px + 12, 260),
              top: Math.max(6, hover.py - 48),
            }}
          >
            <div className="font-semibold text-slate-900">
              {hover.tempK.toFixed(0)} K{" "}
              <span className="font-normal text-slate-500">({hover.phase})</span>
            </div>
            <div className="text-slate-600">
              {hover.xUm.toFixed(1)} µm, {hover.yUm.toFixed(1)} µm
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
