import React, { useEffect, useRef, useState } from "react";
import { Box, CheckCircle2, Eye, Play, RotateCw, Sparkles, Upload } from "lucide-react";
import type { ExperimentPlanDTO, ProcessStage, ScanStrategy } from "../types";
import type { LiveProcessTelemetry } from "./Mlab200RLabWebXR";

interface ExperimentDrawerProps {
  experiment: ExperimentPlanDTO;
  telemetry: LiveProcessTelemetry;
  playbackSpeed: number;
  depowderPreview: boolean;
  stlUploading?: boolean;
  onPlaybackSpeedChange: (speed: number) => void;
  onDepowderPreviewChange: (enabled: boolean) => void;
  onJumpToStage: (stage: "PURGE" | "PREHEAT" | "BUILD" | "COOLDOWN" | "DEPOWDER") => void;
  onJumpToLayer: (layerIndex: number) => void;
  onUploadStlFile?: (file: File) => void;
  onLoadSampleStl?: () => void;
  onRotateStl?: (axis: "x" | "y" | "z") => void;
  onSelectStrategy?: (strategy: ScanStrategy) => void;
}

const STAGES: { id: "PURGE" | "PREHEAT" | "BUILD" | "COOLDOWN" | "DEPOWDER"; label: string }[] = [
  { id: "PURGE", label: "1. Purge" },
  { id: "PREHEAT", label: "2. Preheat" },
  { id: "BUILD", label: "3. Build" },
  { id: "COOLDOWN", label: "4. Cool" },
  { id: "DEPOWDER", label: "5. Depowder" },
];

const ISLAND_PALETTE = [
  "#ea580c",
  "#0284c7",
  "#059669",
  "#7c3aed",
  "#d97706",
  "#db2777",
  "#0d9488",
  "#4f46e5",
];

function stageRank(st: ProcessStage): number {
  switch (st) {
    case "PURGE":
      return 0;
    case "PREHEAT":
      return 1;
    case "BUILD":
      return 2;
    case "COOLDOWN":
      return 3;
    case "DEPOWDER":
      return 4;
    case "COMPLETE":
      return 5;
    default:
      return -1;
  }
}

export const ExperimentDrawer: React.FC<ExperimentDrawerProps> = ({
  experiment,
  telemetry,
  playbackSpeed,
  depowderPreview,
  stlUploading = false,
  onPlaybackSpeedChange,
  onDepowderPreviewChange,
  onJumpToStage,
  onJumpToLayer,
  onUploadStlFile,
  onLoadSampleStl,
  onRotateStl,
  onSelectStrategy,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inspectLayerIdx, setInspectLayerIdx] = useState<number>(0);
  const [followLiveLayer, setFollowLiveLayer] = useState<boolean>(true);

  useEffect(() => {
    if (followLiveLayer && telemetry.stage === "BUILD") {
      setInspectLayerIdx(Math.max(0, Math.min(experiment.layers.length - 1, telemetry.currentLayer - 1)));
    }
  }, [followLiveLayer, telemetry.stage, telemetry.currentLayer, experiment.layers.length]);

  useEffect(() => {
    setInspectLayerIdx((prev) => Math.min(prev, Math.max(0, experiment.layers.length - 1)));
  }, [experiment.layers.length]);

  const layer = experiment.layers[inspectLayerIdx] ?? experiment.layers[0];
  const plateMm = experiment.part.plate_size_mm;
  const activeRank = stageRank(telemetry.stage);

  // SVG mapping helpers
  const svgSize = 280;
  const pad = 18;
  const drawSize = svgSize - pad * 2;
  const sx = (xMm: number) => pad + (xMm / plateMm) * drawSize;
  const sy = (yMm: number) => pad + (1 - yMm / plateMm) * drawSize;

  return (
    <div className="space-y-4 text-xs">
      {/* Part Identity */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">{experiment.part.name}</h3>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
            {experiment.part.footprint_x_mm} × {experiment.part.footprint_y_mm} ×{" "}
            {experiment.part.height_mm} mm
          </span>
        </div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
          {experiment.part.description}
        </p>
      </div>

      {/* Custom .STL CAD Upload & Real 3D Slicer Card */}
      <div className="space-y-2 rounded-xl border border-slate-200/80 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Box className="h-3.5 w-3.5 text-orange-600" />
            Custom .STL CAD Slicer
          </span>
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".stl"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && onUploadStlFile) onUploadStlFile(f);
                e.currentTarget.value = "";
              }}
            />
            <button
              disabled={stlUploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:bg-slate-300"
            >
              <Upload className="h-3 w-3" />
              {stlUploading ? "Slicing..." : "Upload .STL"}
            </button>
            {onLoadSampleStl && (
              <button
                disabled={stlUploading}
                onClick={onLoadSampleStl}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                title="Load built-in Aerospace Overhang Bracket STL with internal bore"
              >
                Sample CAD
              </button>
            )}
          </div>
        </div>

        {experiment.part.stl_summary ? (
          <div className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/90 p-2.5">
            <div className="grid grid-cols-3 gap-1.5 text-[10.5px] tabular-nums">
              <div className="rounded-md bg-white px-2 py-1">
                <div className="text-slate-400">Triangles</div>
                <div className="font-semibold text-slate-900">
                  {experiment.part.stl_summary.triangle_count.toLocaleString()}
                </div>
              </div>
              <div className="rounded-md bg-white px-2 py-1">
                <div className="text-slate-400">Volume</div>
                <div className="font-semibold text-slate-900">
                  {experiment.part.stl_summary.volume_mm3.toFixed(0)} mm³
                </div>
              </div>
              <div className="rounded-md bg-white px-2 py-1">
                <div className="text-slate-400">Overhangs</div>
                <div
                  className={`font-semibold ${
                    experiment.part.stl_summary.overhang_area_pct > 2
                      ? "text-orange-600"
                      : "text-emerald-700"
                  }`}
                >
                  {experiment.part.stl_summary.overhang_area_pct.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 text-[10px]">
                {(["50x50x80", "70x70x80", "100x100x100"] as const).map((mod) => {
                  const fits = experiment.part.stl_summary?.fits_modules[mod];
                  return (
                    <span
                      key={mod}
                      className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 font-medium ${
                        fits
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-slate-200 bg-white text-slate-400 line-through"
                      }`}
                    >
                      {fits && <CheckCircle2 className="h-2.5 w-2.5" />}
                      {mod.split("x")[0]}mm
                    </span>
                  );
                })}
              </div>

              {onRotateStl && (
                <div className="flex items-center gap-1">
                  {(["x", "y", "z"] as const).map((axis) => (
                    <button
                      key={axis}
                      onClick={() => onRotateStl(axis)}
                      className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100"
                      title={`Rotate STL +90 deg around ${axis.toUpperCase()}`}
                    >
                      <RotateCw className="h-2.5 w-2.5" />
                      {axis.toUpperCase()}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {experiment.part.stl_summary.overhang_area_pct > 1.5 &&
              experiment.strategy !== "ai_adaptive" &&
              onSelectStrategy && (
                <button
                  onClick={() => onSelectStrategy("ai_adaptive")}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-800 hover:bg-orange-100"
                >
                  <Sparkles className="h-3 w-3" />
                  Downskin overhangs detected — Switch to AI Adaptive Scan
                </button>
              )}
          </div>
        ) : (
          <p className="text-[10.5px] text-slate-400">
            Drop any binary or ASCII <strong>.stl</strong> CAD file onto the 3D Mlab 200R or click{" "}
            <strong>Sample CAD</strong> to slice real geometry with overhang detection.
          </p>
        )}
      </div>

      {/* Interactive 5-Stage Process Stepper */}
      <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Process Stages (Click to Jump)
          </span>
          <span className="tabular-nums text-[11px] font-medium text-slate-600">
            O₂ {telemetry.o2Ppm} ppm · {telemetry.plateTempC.toFixed(0)} °C
          </span>
        </div>

        <div className="grid grid-cols-5 gap-1">
          {STAGES.map((s, idx) => {
            const isCurrent = telemetry.stage === s.id;
            const isDone = activeRank > idx;
            return (
              <button
                key={s.id}
                onClick={() => onJumpToStage(s.id)}
                className={`rounded-lg border px-1 py-1.5 text-center text-[10.5px] font-medium transition ${
                  isCurrent
                    ? "border-slate-900 bg-slate-900 text-white"
                    : isDone
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        {/* Playback Speed + Complete Part Reveal Toggle */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5 tabular-nums">
            {[1, 2, 4, 8].map((sp) => (
              <button
                key={sp}
                onClick={() => onPlaybackSpeedChange(sp)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  playbackSpeed === sp
                    ? "bg-slate-900 text-white"
                    : "text-slate-500 hover:text-slate-900"
                }`}
              >
                {sp}×
              </button>
            ))}
          </div>

          <button
            onClick={() => onDepowderPreviewChange(!depowderPreview)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              depowderPreview
                ? "border-orange-300 bg-orange-50 text-orange-700"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            {depowderPreview ? "Hide Powder: ON" : "Reveal Full 3D Part"}
          </button>
        </div>
      </div>

      {/* Complete Layer-by-Layer Scan Strategy Viewer */}
      {layer && (
        <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-slate-900">
                Scan Strategy — Layer {layer.layer_index + 1} / {experiment.num_layers}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {experiment.strategy === "ai_adaptive"
                  ? "AI Adaptive Thermal + Overhang Control"
                  : experiment.strategy === "island"
                  ? "Concept Laser Chessboard Islands"
                  : experiment.strategy === "stripe"
                  ? "Parallel Stripes"
                  : experiment.strategy === "contour_hatch"
                  ? "Contour + Rotated Infill"
                  : "Bidirectional Meander"}{" "}
                · Rot {layer.rotation_deg.toFixed(0)}° · {layer.vector_count} vectors
              </div>
            </div>
            <button
              onClick={() => {
                setFollowLiveLayer(true);
                onJumpToLayer(layer.layer_index);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
              title="Run 3D laser from this exact layer"
            >
              <Play className="h-3 w-3 fill-current" />
              Expose
            </button>
          </div>

          {/* Layer Scrubber */}
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] text-slate-500 tabular-nums">L1</span>
            <input
              type="range"
              min={0}
              max={Math.max(0, experiment.layers.length - 1)}
              step={1}
              value={inspectLayerIdx}
              onChange={(e) => {
                setFollowLiveLayer(false);
                setInspectLayerIdx(Number(e.target.value));
              }}
              className="flex-1"
            />
            <span className="text-[11px] text-slate-500 tabular-nums">
              L{experiment.layers.length}
            </span>
          </div>

          {/* Sliced Cross-Section & Vector Strategy SVG */}
          <svg
            viewBox={`0 0 ${svgSize} ${svgSize}`}
            className="mx-auto w-full max-w-[290px] rounded-lg border border-slate-200 bg-slate-50"
          >
            {/* Subtle build plate footprint */}
            <rect
              x={pad}
              y={pad}
              width={drawSize}
              height={drawSize}
              fill="#ffffff"
              stroke="#e2e8f0"
              rx={4}
            />

            {/* Part Slice Silhouette Fill (evenodd rule cuts internal CAD holes cleanly!) */}
            {layer.contour_loops.length > 0 && (
              <path
                d={layer.contour_loops
                  .filter((loop) => loop.length >= 3)
                  .map(
                    (loop) =>
                      "M " +
                      loop.map(([x, y]) => `${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`).join(" L ") +
                      " Z"
                  )
                  .join(" ")}
                fill="#f1f5f9"
                fillRule="evenodd"
                stroke="#cbd5e1"
                strokeWidth={1}
              />
            )}

            {/* Every Scan Vector Color-Coded by AI Power Zone or Contour vs Island/Stripe */}
            {layer.vectors.map((v, i) => {
              const isLiveLayer =
                telemetry.stage === "BUILD" && telemetry.currentLayer - 1 === layer.layer_index;
              const isLiveCursor = isLiveLayer && telemetry.vectorIndex === i + 1;
              let strokeColor: string;
              if (isLiveCursor) {
                strokeColor = "#ea580c";
              } else if (experiment.strategy === "ai_adaptive") {
                if (v.zone === "overhang" || (v.power_factor !== undefined && v.power_factor <= 0.8)) {
                  strokeColor = "#0284c7"; // Cool blue: attenuated overhang power
                } else if (
                  v.zone === "edge_short" ||
                  v.zone === "preheat_comp" ||
                  (v.power_factor !== undefined && v.power_factor < 0.94)
                ) {
                  strokeColor = "#0d9488"; // Teal: thermal / short-vector compensation
                } else if (v.vector_type === "contour") {
                  strokeColor = "#6366f1";
                } else {
                  strokeColor = "#ea580c"; // Nominal full-power core
                }
              } else {
                strokeColor =
                  v.vector_type === "contour"
                    ? "#0284c7"
                    : ISLAND_PALETTE[(Math.max(1, v.island_id) - 1) % ISLAND_PALETTE.length];
              }

              return (
                <line
                  key={v.index}
                  x1={sx(v.x0_mm)}
                  y1={sy(v.y0_mm)}
                  x2={sx(v.x1_mm)}
                  y2={sy(v.y1_mm)}
                  stroke={strokeColor}
                  strokeWidth={isLiveCursor ? 2.6 : v.vector_type === "contour" ? 1.8 : 1.25}
                  strokeLinecap="round"
                  opacity={isLiveLayer && telemetry.vectorIndex > 0 && i >= telemetry.vectorIndex ? 0.25 : 0.92}
                >
                  {v.power_w !== undefined && (
                    <title>
                      {`Vector #${v.index + 1} (${v.zone ?? v.vector_type}): ${v.power_w.toFixed(1)} W (${Math.round((v.power_factor ?? 1) * 100)}%)`}
                    </title>
                  )}
                </line>
              );
            })}
          </svg>

          {experiment.strategy === "ai_adaptive" ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-center gap-3 text-[10.5px] text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <span className="h-0.5 w-3 bg-sky-600" />
                  Overhang Attenuated
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-0.5 w-3 bg-teal-600" />
                  Thermal / Edge Trim
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-0.5 w-3 bg-orange-600" />
                  Full Core Power
                </span>
              </div>
              {experiment.ai_summary && (
                <div className="flex items-center justify-between rounded-lg border border-sky-200/80 bg-sky-50/70 px-2.5 py-1.5 text-[10.5px] text-sky-900 tabular-nums">
                  <span>
                    Power: <strong>{experiment.ai_summary.min_power_w.toFixed(0)}-
                    {experiment.ai_summary.max_power_w.toFixed(0)} W</strong>
                  </span>
                  <span>
                    Hotspots: <strong>-{experiment.ai_summary.hotspot_reduction_pct.toFixed(0)}%</strong>
                  </span>
                  <span>
                    Overhang: <strong>{experiment.ai_summary.overhang_vector_count} vecs</strong>
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-center gap-3 text-[10.5px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-3 bg-sky-600" />
                Contour Border
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-3 bg-orange-600" />
                Infill / Islands (color = scan order)
              </span>
            </div>
          )}
        </div>
      )}

      {/* Quantitative Experiment Report */}
      <div className="grid grid-cols-2 gap-2 tabular-nums">
        {[
          [
            "Predicted Density",
            experiment.predicted_relative_density_pct
              ? `${experiment.predicted_relative_density_pct.toFixed(1)}%`
              : "—",
          ],
          ["Est. Build Time", `${experiment.estimated_total_build_time_min.toFixed(1)} min`],
          ["Total Scan Path", `${experiment.estimated_real_scan_length_m.toFixed(2)} m`],
          ["Laser Energy", `${experiment.estimated_energy_kj.toFixed(2)} kJ`],
          ["Total Vectors", `${experiment.total_vectors}`],
          [
            experiment.strategy === "island" ? "Total Islands" : "Layer Rotation",
            experiment.strategy === "island"
              ? `${experiment.total_islands}`
              : `${experiment.layer_rotation_deg}° / layer`,
          ],
        ].map(([label, val]) => (
          <div key={label} className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-2.5">
            <div className="text-[11px] text-slate-500">{label}</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-900">{val}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
