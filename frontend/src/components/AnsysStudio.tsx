import React, { useEffect, useState } from "react";
import { Check, CheckCircle2, Copy, Download, Eye, Loader2, Play, Square } from "lucide-react";
import { api } from "../api";
import type {
  AnsysJobDTO,
  AnsysJobResultDTO,
  EnvironmentReport,
  ExportAPDLResponse,
  SimulationConfig,
} from "../types";

interface AnsysStudioProps {
  config: SimulationConfig;
  environment: EnvironmentReport | null;
  activeJob: AnsysJobDTO | null;
  onConfigChange: (next: SimulationConfig) => void;
  onJobSubmit: (backend: "pymapdl" | "pyadditive") => void;
  onJobCancel: () => void;
  onInspectFeaResult: (res: AnsysJobResultDTO) => void;
}

export const AnsysStudio: React.FC<AnsysStudioProps> = ({
  config,
  environment,
  activeJob,
  onConfigChange,
  onJobSubmit,
  onJobCancel,
  onInspectFeaResult,
}) => {
  const [bundle, setBundle] = useState<ExportAPDLResponse | null>(null);
  const [tab, setTab] = useState<"apdl" | "additive">("apdl");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.exportAPDL(config);
        setBundle(res);
      } catch {
        // ignore transient error
      }
    })();
  }, [config]);

  const codeText =
    tab === "apdl"
      ? bundle?.apdl_macro ?? ""
      : JSON.stringify(bundle?.additive_manifest ?? {}, null, 2);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(codeText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = (content: string, filename: string) => {
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const ansysRoots = environment ? Object.keys(environment.ansys_roots) : [];
  const hasMapdl = Boolean(environment?.packages["ansys-mapdl-core"]);
  const hasAdditive = Boolean(
    environment?.packages["ansys-additive-core"] ||
      (environment?.additive_installs?.length ?? 0) > 0
  );
  const jobRunning = activeJob?.status === "queued" || activeJob?.status === "running";
  const fidelity = config.ansys.fidelity ?? "fast";

  return (
    <div className="space-y-4 text-xs">
      {/* Live Local ANSYS Status & Execution Panel */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/90 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-slate-900">Live ANSYS 2023 R1 Solver</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {ansysRoots.length > 0 ? ansysRoots.join(", ") : "No local AWP_ROOT"} · PyMAPDL{" "}
              <strong className={hasMapdl ? "text-emerald-700" : "text-slate-400"}>
                {hasMapdl ? "Ready" : "Missing"}
              </strong>{" "}
              · PyAdditive{" "}
              <strong className={hasAdditive ? "text-emerald-700" : "text-slate-400"}>
                {hasAdditive ? "Ready" : "Missing"}
              </strong>
            </div>
          </div>
        </div>

        {/* Fidelity Preset */}
        <div className="space-y-1">
          <span className="text-[11px] text-slate-500">FEA Mesh & Time-Step Fidelity</span>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ["fast", "Fast (~18s)"],
                ["standard", "Standard"],
                ["fine", "Fine"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                disabled={jobRunning}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    ansys: { ...config.ansys, fidelity: id },
                  })
                }
                className={`rounded-lg border py-1.5 text-[11px] font-medium transition ${fidelity === id
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Sequential SOLID185 Residual Stress & Warpage Toggle */}
        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-700">
          <span>
            <strong className="font-medium text-slate-900">Coupled SOLID185 Structural</strong>{" "}
            <span className="text-slate-400">· Residual Stress &amp; Z-Curl</span>
          </span>
          <input
            type="checkbox"
            disabled={jobRunning}
            checked={Boolean(config.ansys.coupled_structural)}
            onChange={(e) =>
              onConfigChange({
                ...config,
                ansys: { ...config.ansys, coupled_structural: e.target.checked },
              })
            }
            className="h-3.5 w-3.5 accent-orange-600"
          />
        </label>

        {/* Launch / Cancel Buttons */}
        <div className="flex gap-2">
          {!jobRunning ? (
            <>
              <button
                onClick={() => onJobSubmit("pymapdl")}
                disabled={!hasMapdl}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-orange-500 disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Run Live MAPDL FEA
              </button>
              <button
                onClick={() => onJobSubmit("pyadditive")}
                disabled={!hasAdditive}
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                title="Run live local ANSYS Additive Science (ThermalSolver / gRPC)"
              >
                PyAdditive
              </button>
            </>
          ) : (
            <button
              onClick={onJobCancel}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              <Square className="h-3 w-3 fill-current" />
              Cancel Running FEA Job
            </button>
          )}
        </div>

        {/* Live Job Progress & Logs */}
        {activeJob && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-slate-800">
                {jobRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                ) : activeJob.status === "completed" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : null}
                <span className="capitalize">{activeJob.status}</span>
                <span className="text-slate-400">·</span>
                <span className="tabular-nums text-slate-500">{activeJob.elapsed_s.toFixed(1)}s</span>
              </div>
              <span className="tabular-nums font-semibold text-slate-700">
                {activeJob.progress_pct.toFixed(0)}%
              </span>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full transition-all duration-300 ${activeJob.status === "failed"
                    ? "bg-rose-500"
                    : activeJob.status === "completed"
                      ? "bg-emerald-500"
                      : "bg-orange-500"
                  }`}
                style={{ width: `${Math.min(100, activeJob.progress_pct)}%` }}
              />
            </div>

            <p className="text-[11px] text-slate-600">{activeJob.message}</p>

            {activeJob.error && (
              <div className="rounded-md bg-rose-50 p-2 text-[11px] text-rose-700">
                {activeJob.error}
              </div>
            )}

            {activeJob.logs.length > 0 && (
              <pre className="max-h-28 overflow-auto rounded-md bg-slate-950 p-2 text-[10px] leading-relaxed text-slate-300">
                {activeJob.logs.slice(-8).join("\n")}
              </pre>
            )}

            {activeJob.status === "completed" && activeJob.result && (
              <div className="space-y-2 border-t border-slate-100 pt-2">
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-600 tabular-nums">
                  {typeof activeJob.result.metadata.node_count === "number" && (
                    <span>
                      <strong>{activeJob.result.metadata.node_count.toLocaleString()}</strong> nodes
                    </span>
                  )}
                  {typeof activeJob.result.metadata.consolidated_elements === "number" &&
                    activeJob.result.metadata.consolidated_elements > 0 && (
                      <span>
                        ·{" "}
                        <strong>
                          {activeJob.result.metadata.consolidated_elements.toLocaleString()}
                        </strong>{" "}
                        solidified ({String(activeJob.result.metadata.consolidated_fraction_pct ?? 0)}
                        %)
                      </span>
                    )}
                  {activeJob.result.metrics && (
                    <>
                      <span>· W {activeJob.result.metrics.width_um.toFixed(1)} µm</span>
                      <span>· D {activeJob.result.metrics.depth_um.toFixed(1)} µm</span>
                      <span>· T_max {activeJob.result.metrics.peak_temp_k.toFixed(0)} K</span>
                    </>
                  )}
                  {typeof activeJob.result.metadata.normalized_enthalpy === "number" && (
                    <span>· ΔH/h_s {activeJob.result.metadata.normalized_enthalpy.toFixed(1)}</span>
                  )}
                  {Array.isArray(activeJob.result.transient_frames) &&
                    activeJob.result.transient_frames.length > 0 && (
                      <span>· {activeJob.result.transient_frames.length} FEA frames</span>
                    )}
                </div>
                {activeJob.result.structural_metrics && (
                  <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-[11px] tabular-nums text-slate-700">
                    <span>
                      σ_vM{" "}
                      <strong>
                        {activeJob.result.structural_metrics.max_von_mises_mpa.toFixed(0)} MPa
                      </strong>{" "}
                      · Z-curl{" "}
                      <strong>
                        {activeJob.result.structural_metrics.max_upward_curl_um.toFixed(1)} µm
                      </strong>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                        activeJob.result.structural_metrics.recoater_collision_risk === "high"
                          ? "bg-rose-100 text-rose-700"
                          : activeJob.result.structural_metrics.recoater_collision_risk === "moderate"
                            ? "bg-amber-100 text-amber-700"
                            : "bg-emerald-100 text-emerald-700"
                      }`}
                    >
                      Recoater: {activeJob.result.structural_metrics.recoater_collision_risk}
                    </span>
                  </div>
                )}
                <button
                  onClick={() => onInspectFeaResult(activeJob.result!)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Play Real ANSYS Transient Field on 3D Bed
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Element, Heat-Source & Additive Mode Controls */}
      <div className="grid grid-cols-3 gap-2">
        <label className="flex flex-col gap-1 text-slate-600">
          Element
          <select
            value={config.ansys.element_type}
            onChange={(e) =>
              onConfigChange({
                ...config,
                ansys: { ...config.ansys, element_type: e.target.value as "SOLID70" | "SOLID278" },
              })
            }
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-900"
          >
            <option value="SOLID70">SOLID70</option>
            <option value="SOLID278">SOLID278</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-slate-600">
          Heat Source
          <select
            value={config.laser.heat_source_model}
            onChange={(e) =>
              onConfigChange({
                ...config,
                laser: {
                  ...config.laser,
                  heat_source_model: e.target.value as "goldak" | "gaussian",
                },
              })
            }
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-900"
          >
            <option value="goldak">Goldak</option>
            <option value="gaussian">Gaussian</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-slate-600">
          Additive
          <select
            value={config.additive.simulation_type}
            onChange={(e) =>
              onConfigChange({
                ...config,
                additive: {
                  ...config.additive,
                  simulation_type: e.target.value as "single_bead" | "porosity" | "microstructure",
                },
              })
            }
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-900"
          >
            <option value="single_bead">Single Bead</option>
            <option value="porosity">Porosity</option>
            <option value="microstructure">Microstruct.</option>
          </select>
        </label>
      </div>

      {/* Offline APDL / PyAdditive Deck Preview */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
          <button
            onClick={() => setTab("apdl")}
            className={`rounded-md px-2.5 py-1 font-medium ${tab === "apdl" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"
              }`}
          >
            APDL (.mac)
          </button>
          <button
            onClick={() => setTab("additive")}
            className={`rounded-md px-2.5 py-1 font-medium ${tab === "additive" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"
              }`}
          >
            PyAdditive (.json)
          </button>
        </div>

        <div className="flex gap-1.5">
          <button
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copied ? "Copied" : "Copy"}
          </button>
          {bundle && (
            <button
              onClick={() =>
                handleDownload(
                  tab === "apdl" ? bundle.apdl_macro : codeText,
                  tab === "apdl" ? bundle.filename : `${config.name}_pyadditive.json`
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </button>
          )}
        </div>
      </div>

      <pre className="max-h-[260px] overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 text-[10.5px] leading-relaxed text-slate-200">
        {codeText || "Generating deck..."}
      </pre>
    </div>
  );
};
