import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Flame,
  Play,
  Sliders,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { api } from "../api";
import type {
  AnsysJobDTO,
  AnsysJobResultDTO,
  BayesianObjectiveMode,
  BayesianOptResponseDTO,
  FastABCompareDTO,
  ScanStrategy,
  SimulationConfig,
} from "../types";

interface AiLabDrawerProps {
  config: SimulationConfig;
  ansysAvailable: boolean;
  onApplyRecipe: (patch: {
    power_w?: number;
    scan_speed_mm_s?: number;
    hatch_spacing_um?: number;
    strategy?: ScanStrategy;
    coupled_structural?: boolean;
  }) => void;
  onInspectFeaResult: (res: AnsysJobResultDTO) => void;
  onOpenExperiment: () => void;
}

type AiTab = "adaptive" | "bayesian";

const OBJECTIVES: { id: BayesianObjectiveMode; label: string; hint: string }[] = [
  { id: "balanced_density", label: "Balanced Dense", hint: "High density + build rate" },
  { id: "max_productivity", label: "Max Build Rate", hint: "Fastest dense window" },
  { id: "low_stress", label: "Low Stress", hint: "Low VED & thermal gradient" },
];

export const AiLabDrawer: React.FC<AiLabDrawerProps> = ({
  config,
  ansysAvailable,
  onApplyRecipe,
  onInspectFeaResult,
  onOpenExperiment,
}) => {
  const [tab, setTab] = useState<AiTab>("adaptive");

  // Tab 1: AI Adaptive Scan & A/B Comparison state
  const [baselineStrategy, setBaselineStrategy] = useState<"meander" | "island" | "stripe">(
    "meander"
  );
  const [abResult, setAbResult] = useState<FastABCompareDTO | null>(null);
  const [abLoading, setAbLoading] = useState(false);
  const [abError, setAbError] = useState<string | null>(null);

  // Live ANSYS A/B Job state
  const [includeStructural, setIncludeStructural] = useState<boolean>(true);
  const [abJob, setAbJob] = useState<AnsysJobDTO | null>(null);

  // Tab 2: Gaussian Process Bayesian Optimizer state
  const [objective, setObjective] = useState<BayesianObjectiveMode>("balanced_density");
  const [boResult, setBoResult] = useState<BayesianOptResponseDTO | null>(null);
  const [boLoading, setBoLoading] = useState(false);
  const [boError, setBoError] = useState<string | null>(null);

  // Run fast analytical A/B benchmark when tab 1 opens or baseline/part/material changes
  useEffect(() => {
    let active = true;
    setAbLoading(true);
    setAbError(null);
    void (async () => {
      try {
        const res = await api.runFastABCompare(config, baselineStrategy);
        if (active) setAbResult(res);
      } catch (err) {
        if (active) setAbError(err instanceof Error ? err.message : "A/B comparison failed");
      } finally {
        if (active) setAbLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    baselineStrategy,
    config.material,
    config.scan.part_geometry,
    config.laser.power_w,
    config.laser.scan_speed_mm_s,
    config.process.hatch_spacing_um,
    config.process.layer_thickness_um,
  ]);

  // Poll live ANSYS A/B job
  useEffect(() => {
    if (!abJob || (abJob.status !== "queued" && abJob.status !== "running")) return;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const fresh = await api.getAnsysJob(abJob.job_id);
          setAbJob(fresh);
        } catch {
          // ignore transient poll error
        }
      })();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [abJob]);

  const handleLaunchAnsysAB = async () => {
    const jobCfg: SimulationConfig = {
      ...config,
      ansys: {
        ...config.ansys,
        fidelity: "fast",
        coupled_structural: includeStructural,
        export_apdl_only: false,
      },
    };
    try {
      const job = await api.submitAnsysABJob(jobCfg, baselineStrategy);
      setAbJob(job);
    } catch (err) {
      setAbJob({
        job_id: "err",
        backend: "pymapdl_ab",
        case_name: "ab_err",
        material: config.material,
        fidelity: "fast",
        status: "failed",
        progress_pct: 0,
        message: "Failed to submit ANSYS A/B benchmark.",
        logs: [],
        elapsed_s: 0,
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  };

  const handleRunBayesian = async () => {
    setBoLoading(true);
    setBoError(null);
    try {
      const res = await api.runBayesianOptimize(config, objective, 6, 10);
      setBoResult(res);
    } catch (err) {
      setBoError(err instanceof Error ? err.message : "Bayesian optimizer failed");
    } finally {
      setBoLoading(false);
    }
  };

  const isAiActive = config.scan.strategy === "ai_adaptive";
  const abJobRunning = abJob?.status === "queued" || abJob?.status === "running";

  return (
    <div className="space-y-4 text-xs">
      {/* Segmented Tab Switcher */}
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1">
        <button
          onClick={() => setTab("adaptive")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition ${
            tab === "adaptive"
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-orange-600" />
          AI Adaptive Scan
        </button>
        <button
          onClick={() => setTab("bayesian")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition ${
            tab === "bayesian"
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <TrendingUp className="h-3.5 w-3.5 text-sky-600" />
          Bayesian Optimizer
        </button>
      </div>

      {tab === "adaptive" && (
        <div className="space-y-3.5">
          {/* Status & Activation Banner */}
          <div className="rounded-xl border border-slate-200/90 bg-slate-50/90 p-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-900">
                  Physics-Informed AI Scan Controller
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  Detects layer-to-layer downskin overhangs, sequences islands by 2D Gaussian
                  thermal cooling separation, and modulates per-vector laser power.
                </p>
              </div>
              {isAiActive ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3 w-3" />
                  Active
                </span>
              ) : (
                <button
                  onClick={() => onApplyRecipe({ strategy: "ai_adaptive" })}
                  className="shrink-0 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                >
                  Enable AI
                </button>
              )}
            </div>

            {isAiActive && (
              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2">
                <span className="text-[11px] text-slate-600">
                  3D laser beam &amp; 2D layer viewer color-code live power modulation.
                </span>
                <button
                  onClick={onOpenExperiment}
                  className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  Inspect Layers
                </button>
              </div>
            )}
          </div>

          {/* Instant Physics A/B Benchmark */}
          <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                A/B Strategy Benchmark
              </span>
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-slate-500">vs.</span>
                <select
                  value={baselineStrategy}
                  onChange={(e) =>
                    setBaselineStrategy(e.target.value as "meander" | "island" | "stripe")
                  }
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-800"
                >
                  <option value="meander">Meander</option>
                  <option value="island">CL Island</option>
                  <option value="stripe">Stripe</option>
                </select>
              </div>
            </div>

            {abError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700">
                {abError}
              </div>
            )}

            {abResult && (
              <>
                <div className="grid grid-cols-3 gap-1.5 tabular-nums">
                  <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/70 p-2">
                    <div className="text-[10px] text-emerald-700">Hotspot Cut</div>
                    <div className="mt-0.5 text-sm font-bold text-emerald-900">
                      -{abResult.improvements.hotspot_reduction_pct.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-sky-200/80 bg-sky-50/70 p-2">
                    <div className="text-[10px] text-sky-700">Uniformity Gain</div>
                    <div className="mt-0.5 text-sm font-bold text-sky-900">
                      +{abResult.improvements.uniformity_gain_pct.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-orange-200/80 bg-orange-50/70 p-2">
                    <div className="text-[10px] text-orange-700">Overhang Vecs</div>
                    <div className="mt-0.5 text-sm font-bold text-orange-900">
                      {abResult.improvements.overhang_vectors_protected}
                    </div>
                  </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full text-left text-[11px] tabular-nums">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Metric</th>
                        <th className="px-2 py-1.5 font-medium capitalize">{baselineStrategy}</th>
                        <th className="px-2 py-1.5 font-semibold text-orange-700">AI Adaptive</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="px-2.5 py-1.5 text-slate-600">Mean Power</td>
                        <td className="px-2 py-1.5 text-slate-700">
                          {abResult.baseline.mean_power_w.toFixed(1)} W
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-slate-900">
                          {abResult.ai_adaptive.mean_power_w.toFixed(1)} W
                          <span className="ml-1 text-[10px] font-normal text-slate-400">
                            ({abResult.ai_adaptive.min_power_w.toFixed(0)}-
                            {abResult.ai_adaptive.max_power_w.toFixed(0)})
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2.5 py-1.5 text-slate-600">Peak Residual Preheat</td>
                        <td className="px-2 py-1.5 text-slate-700">
                          +{abResult.baseline.peak_preheat_residual_k.toFixed(0)} K
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-emerald-700">
                          +{abResult.ai_adaptive.peak_preheat_residual_k.toFixed(0)} K
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2.5 py-1.5 text-slate-600">Preheat Std Dev (σ)</td>
                        <td className="px-2 py-1.5 text-slate-700">
                          ±{abResult.baseline.preheat_std_k.toFixed(1)} K
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-sky-700">
                          ±{abResult.ai_adaptive.preheat_std_k.toFixed(1)} K
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2.5 py-1.5 text-slate-600">Melt Pool (W × D)</td>
                        <td className="px-2 py-1.5 text-slate-700">
                          {abResult.baseline.melt_pool_width_um.toFixed(0)} ×{" "}
                          {abResult.baseline.melt_pool_depth_um.toFixed(0)} µm
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-slate-900">
                          {abResult.ai_adaptive.melt_pool_width_um.toFixed(0)} ×{" "}
                          {abResult.ai_adaptive.melt_pool_depth_um.toFixed(0)} µm
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2.5 py-1.5 text-slate-600">Laser Energy</td>
                        <td className="px-2 py-1.5 text-slate-700">
                          {abResult.baseline.estimated_energy_kj.toFixed(2)} kJ
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-slate-900">
                          {abResult.ai_adaptive.estimated_energy_kj.toFixed(2)} kJ
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {abLoading && !abResult && (
              <div className="py-3 text-center text-[11px] text-slate-400">
                Evaluating thermal superposition &amp; downskin overhang map...
              </div>
            )}
          </div>

          {/* Live ANSYS 2023 R1 MAPDL A/B Verification */}
          <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                <Cpu className="h-3.5 w-3.5 text-slate-700" />
                Live ANSYS 2023 R1 A/B Verification
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  ansysAvailable
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-slate-100 text-slate-500"
                }`}
              >
                {ansysAvailable ? "MAPDL Ready" : "Offline"}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              Runs two consecutive nonlinear SOLID70 transient FEA solves on identical mesh:
              standard <strong className="text-slate-700">{baselineStrategy}</strong> vs.{" "}
              <strong className="text-slate-700">AI Adaptive</strong> with per-track modulated
              HGEN heat flux.
            </p>

            <label className="flex items-center gap-2 text-[11px] text-slate-700">
              <input
                type="checkbox"
                checked={includeStructural}
                onChange={(e) => setIncludeStructural(e.target.checked)}
                className="rounded border-slate-300"
              />
              Include SOLID185 Residual Stress &amp; Z-Curl comparison
            </label>

            <button
              disabled={!ansysAvailable || abJobRunning}
              onClick={() => void handleLaunchAnsysAB()}
              className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                !ansysAvailable || abJobRunning
                  ? "cursor-not-allowed bg-slate-200 text-slate-400"
                  : "bg-slate-900 text-white hover:bg-slate-800"
              }`}
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {abJobRunning
                ? `Running ANSYS A/B (${abJob?.progress_pct.toFixed(0)}%)...`
                : "Run Live ANSYS MAPDL A/B Benchmark"}
            </button>

            {abJob && (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/90 p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-700">{abJob.message}</span>
                  <span className="tabular-nums text-slate-500">{abJob.elapsed_s.toFixed(1)}s</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full transition-all duration-300 ${
                      abJob.status === "failed"
                        ? "bg-rose-500"
                        : abJob.status === "completed"
                          ? "bg-emerald-600"
                          : "bg-orange-500"
                    }`}
                    style={{ width: `${Math.max(4, abJob.progress_pct)}%` }}
                  />
                </div>

                {abJob.error && (
                  <div className="text-[11px] text-rose-600">{abJob.error}</div>
                )}

                {abJob.status === "completed" && abJob.result?.deltas && (
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-2 gap-1.5 tabular-nums">
                      <div className="rounded-lg border border-slate-200 bg-white p-2">
                        <div className="text-[10px] text-slate-500">Peak Temp Shift</div>
                        <div className="text-xs font-bold text-slate-900">
                          {abJob.result.deltas.peak_temp_delta_k > 0 ? "+" : ""}
                          {abJob.result.deltas.peak_temp_delta_k.toFixed(1)} K
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white p-2">
                        <div className="text-[10px] text-slate-500">Top Temp Std Cut</div>
                        <div className="text-xs font-bold text-emerald-700">
                          {abJob.result.deltas.temp_std_reduction_pct >= 0 ? "-" : "+"}
                          {Math.abs(abJob.result.deltas.temp_std_reduction_pct).toFixed(1)}%
                        </div>
                      </div>
                      {abJob.result.deltas.stress_reduction_pct !== undefined && (
                        <div className="rounded-lg border border-slate-200 bg-white p-2">
                          <div className="text-[10px] text-slate-500">von Mises Stress</div>
                          <div className="text-xs font-bold text-emerald-700">
                            {abJob.result.deltas.ai_von_mises_mpa?.toFixed(0)} MPa (
                            {abJob.result.deltas.stress_reduction_pct >= 0 ? "-" : "+"}
                            {Math.abs(abJob.result.deltas.stress_reduction_pct).toFixed(1)}%)
                          </div>
                        </div>
                      )}
                      {abJob.result.deltas.warpage_reduction_pct !== undefined && (
                        <div className="rounded-lg border border-slate-200 bg-white p-2">
                          <div className="text-[10px] text-slate-500">Z-Curl Warpage</div>
                          <div className="text-xs font-bold text-sky-700">
                            {abJob.result.deltas.ai_curl_um?.toFixed(2)} µm (
                            {abJob.result.deltas.warpage_reduction_pct >= 0 ? "-" : "+"}
                            {Math.abs(abJob.result.deltas.warpage_reduction_pct).toFixed(1)}%)
                          </div>
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => abJob.result && onInspectFeaResult(abJob.result)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-orange-300 bg-orange-50 px-2.5 py-1.5 text-[11px] font-semibold text-orange-800 hover:bg-orange-100"
                    >
                      <Flame className="h-3.5 w-3.5" />
                      Project AI ANSYS Thermal Field onto 3D Bed
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "bayesian" && (
        <div className="space-y-3.5">
          {/* Objective Selection */}
          <div className="space-y-2 rounded-xl border border-slate-200/90 bg-slate-50/90 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                GP Surrogate Objective ({config.material})
              </span>
              <span className="text-[10.5px] text-slate-500">Mlab 200R 70-200 W</span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {OBJECTIVES.map((obj) => (
                <button
                  key={obj.id}
                  onClick={() => setObjective(obj.id)}
                  className={`rounded-lg border px-2 py-1.5 text-left transition ${
                    objective === obj.id
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
                  }`}
                >
                  <div className="text-[11px] font-semibold leading-tight">{obj.label}</div>
                  <div
                    className={`mt-0.5 text-[9.5px] leading-tight ${
                      objective === obj.id ? "text-slate-300" : "text-slate-400"
                    }`}
                  >
                    {obj.hint}
                  </div>
                </button>
              ))}
            </div>

            <button
              disabled={boLoading}
              onClick={() => void handleRunBayesian()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:bg-slate-300"
            >
              <Activity className="h-3.5 w-3.5" />
              {boLoading
                ? "Running Matérn-5/2 GP + Expected Improvement..."
                : "Run Bayesian Process Optimizer (16 evals)"}
            </button>
          </div>

          {boError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700">
              {boError}
            </div>
          )}

          {boResult && (
            <>
              {/* Optimal Recipe Card */}
              <div className="space-y-2.5 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-slate-900">
                    Optimal Mlab 200R Recipe
                  </div>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 tabular-nums">
                    {boResult.total_evaluations} evals · {boResult.runtime_s.toFixed(2)}s
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 tabular-nums">
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <div className="text-[10px] text-slate-500">Power</div>
                    <div className="text-sm font-bold text-slate-900">
                      {boResult.best_recipe.power_w.toFixed(0)} W
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <div className="text-[10px] text-slate-500">Scan Speed</div>
                    <div className="text-sm font-bold text-slate-900">
                      {boResult.best_recipe.scan_speed_mm_s.toFixed(0)} mm/s
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <div className="text-[10px] text-slate-500">Hatch</div>
                    <div className="text-sm font-bold text-slate-900">
                      {boResult.best_recipe.hatch_spacing_um.toFixed(0)} µm
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
                  <div className="rounded-lg bg-white/80 px-2 py-1.5">
                    <span className="text-slate-500">Density: </span>
                    <strong className="text-emerald-700">
                      {boResult.best_recipe.relative_density_pct.toFixed(2)}%
                    </strong>
                  </div>
                  <div className="rounded-lg bg-white/80 px-2 py-1.5">
                    <span className="text-slate-500">Rate: </span>
                    <strong className="text-slate-900">
                      {boResult.best_recipe.build_rate_mm3_s.toFixed(2)} mm³/s
                    </strong>
                  </div>
                  <div className="rounded-lg bg-white/80 px-2 py-1.5">
                    <span className="text-slate-500">LoF: </span>
                    <strong className="text-slate-900">
                      {boResult.best_recipe.tang_lof_index.toFixed(2)}
                    </strong>
                  </div>
                </div>

                <button
                  onClick={() =>
                    onApplyRecipe({
                      power_w: Math.round(boResult.best_recipe.power_w / 5) * 5,
                      scan_speed_mm_s: Math.round(boResult.best_recipe.scan_speed_mm_s / 50) * 50,
                      hatch_spacing_um: Math.round(boResult.best_recipe.hatch_spacing_um),
                      strategy: boResult.best_recipe.recommended_strategy,
                    })
                  }
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-600"
                >
                  <Sliders className="h-3.5 w-3.5" />
                  Apply Optimal Recipe + AI Scan to Mlab 200R
                </button>
              </div>

              {/* SVG Convergence Curve */}
              <ConvergenceChart iterations={boResult.iterations} />

              {/* SVG Power vs. Speed Exploration Map */}
              <ExplorationScatter
                iterations={boResult.iterations}
                bestPower={boResult.best_recipe.power_w}
                bestSpeed={boResult.best_recipe.scan_speed_mm_s}
                bounds={boResult.bounds}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
};

const ConvergenceChart: React.FC<{
  iterations: BayesianOptResponseDTO["iterations"];
}> = ({ iterations }) => {
  if (iterations.length < 2) return null;
  const w = 340;
  const h = 118;
  const padL = 32;
  const padR = 12;
  const padT = 14;
  const padB = 22;

  const scores = iterations.map((it) => it.best_score_so_far);
  const rawScores = iterations.map((it) => it.score);
  const minY = Math.min(...scores, ...rawScores);
  const maxY = Math.max(...scores, ...rawScores);
  const spanY = Math.max(1e-3, maxY - minY);

  const px = (i: number) => padL + (i / (iterations.length - 1)) * (w - padL - padR);
  const py = (val: number) => h - padB - ((val - minY) / spanY) * (h - padT - padB);

  const linePts = iterations.map((it, i) => `${px(i).toFixed(1)},${py(it.best_score_so_far).toFixed(1)}`).join(" ");

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-2.5">
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-800">GP Convergence (Best Objective)</span>
        <span className="text-[10px] text-slate-400">Gray: LHS init · Blue: GP-EI</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full">
        <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="#e2e8f0" />
        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#e2e8f0" />
        <polyline
          fill="none"
          stroke="#0284c7"
          strokeWidth={2}
          strokeLinejoin="round"
          points={linePts}
        />
        {iterations.map((it, i) => (
          <circle
            key={it.iteration}
            cx={px(i)}
            cy={py(it.score)}
            r={3}
            fill={it.phase === "init_lhs" ? "#94a3b8" : "#ea580c"}
            opacity={0.85}
          />
        ))}
        <text x={padL} y={h - 6} fontSize={9} fill="#64748b">
          Iter 1
        </text>
        <text x={w - padR - 26} y={h - 6} fontSize={9} fill="#64748b">
          Iter {iterations.length}
        </text>
        <text x={4} y={padT + 4} fontSize={9} fill="#64748b">
          {maxY.toFixed(0)}
        </text>
        <text x={4} y={h - padB} fontSize={9} fill="#64748b">
          {minY.toFixed(0)}
        </text>
      </svg>
    </div>
  );
};

const ExplorationScatter: React.FC<{
  iterations: BayesianOptResponseDTO["iterations"];
  bestPower: number;
  bestSpeed: number;
  bounds: BayesianOptResponseDTO["bounds"];
}> = ({ iterations, bestPower, bestSpeed, bounds }) => {
  const w = 340;
  const h = 124;
  const padL = 36;
  const padR = 14;
  const padT = 14;
  const padB = 22;

  const [vMin, vMax] = bounds.scan_speed_mm_s;
  const [pMin, pMax] = bounds.power_w;
  const px = (v: number) => padL + ((v - vMin) / Math.max(1, vMax - vMin)) * (w - padL - padR);
  const py = (p: number) => h - padB - ((p - pMin) / Math.max(1, pMax - pMin)) * (h - padT - padB);

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-2.5">
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-800">Explored P-v Process Space</span>
        <span className="text-[10px] text-slate-400">Emerald ring = Optimum</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full">
        <rect
          x={padL}
          y={padT}
          width={w - padL - padR}
          height={h - padT - padB}
          fill="#f8fafc"
          stroke="#e2e8f0"
          rx={4}
        />
        {iterations.map((it) => {
          const dense = it.relative_density_pct >= 99.0 && it.tang_lof_index <= 1.05;
          return (
            <circle
              key={it.iteration}
              cx={px(it.scan_speed_mm_s)}
              cy={py(it.power_w)}
              r={it.phase === "gp_ei" ? 4.2 : 3.2}
              fill={dense ? "#10b981" : it.regime === "keyholing" ? "#ef4444" : "#f59e0b"}
              opacity={0.82}
            />
          );
        })}
        <circle
          cx={px(bestSpeed)}
          cy={py(bestPower)}
          r={6.5}
          fill="none"
          stroke="#047857"
          strokeWidth={2}
        />
        <text x={padL} y={h - 6} fontSize={9} fill="#64748b">
          {vMin} mm/s
        </text>
        <text x={w - padR - 46} y={h - 6} fontSize={9} fill="#64748b">
          {vMax} mm/s
        </text>
        <text x={4} y={padT + 6} fontSize={9} fill="#64748b">
          {pMax}W
        </text>
        <text x={6} y={h - padB} fontSize={9} fill="#64748b">
          {pMin}W
        </text>
      </svg>
    </div>
  );
};
