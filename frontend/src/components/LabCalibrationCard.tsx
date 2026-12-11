import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, FlaskConical, Loader2 } from "lucide-react";
import { api } from "../api";
import type { CalibrationResponseDTO, PorosityDTO, SimulationConfig } from "../types";

interface LabCalibrationCardProps {
  config: SimulationConfig;
  porosity: PorosityDTO | null;
  onApplyAbsorptivity: (absorptivity: number) => void;
}

export const LabCalibrationCard: React.FC<LabCalibrationCardProps> = ({
  config,
  porosity,
  onApplyAbsorptivity,
}) => {
  const [calOpen, setCalOpen] = useState(false);
  const [measW, setMeasW] = useState<string>("115");
  const [measD, setMeasD] = useState<string>("62");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CalibrationResponseDTO | null>(null);
  const [applied, setApplied] = useState(false);

  const handleCalibrate = async () => {
    const w = Number(measW);
    const d = Number(measD);
    if (!Number.isFinite(w) || !Number.isFinite(d) || w <= 0 || d <= 0) {
      setError("Enter positive metallographic width & depth (µm).");
      return;
    }
    setBusy(true);
    setError(null);
    setApplied(false);
    try {
      const res = await api.calibrateLabModel(config, w, d);
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Calibration failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Mechanistic Porosity (Tang et al., 2017 + Keyhole Instability) */}
      {porosity && (
        <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800">
              Mechanistic Density (Tang et al.)
            </span>
            <span className="tabular-nums text-sm font-semibold text-slate-900">
              {porosity.relative_density_pct.toFixed(2)}%
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
            <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
              <div className="text-slate-400">Tang LoF</div>
              <div
                className={`font-semibold ${
                  porosity.tang_lof_index <= 1.0 ? "text-emerald-700" : "text-amber-700"
                }`}
              >
                {porosity.tang_lof_index.toFixed(2)}{" "}
                <span className="font-normal text-slate-400">
                  {porosity.tang_lof_index <= 1.0 ? "≤1" : ">1"}
                </span>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
              <div className="text-slate-400">LoF / KH</div>
              <div className="font-semibold text-slate-800">
                {porosity.lof_porosity_pct.toFixed(2)}% / {porosity.keyhole_porosity_pct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
              <div className="text-slate-400">Overlap d</div>
              <div className="font-semibold text-slate-800">
                {porosity.overlap_depth_um.toFixed(0)} µm
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Lab Mlab 200R Metallography Calibration */}
      <div className="rounded-xl border border-slate-200/80 bg-slate-50/80">
        <button
          onClick={() => setCalOpen((o) => !o)}
          className="flex w-full items-center justify-between px-3 py-2.5 text-left font-medium text-slate-700 hover:text-slate-900"
        >
          <span className="inline-flex items-center gap-1.5">
            <FlaskConical className="h-3.5 w-3.5 text-slate-500" />
            Lab Mlab 200R Calibration
          </span>
          {calOpen ? (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>

        {calOpen && (
          <div className="space-y-2.5 border-t border-slate-200/70 p-3">
            <p className="text-[11px] leading-relaxed text-slate-500">
              Enter optical metallography melt-pool cross-section dimensions from your Mlab 200R
              single-track coupon to fit effective absorptivity <em>A</em>.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-slate-600">
                Measured W (µm)
                <input
                  type="number"
                  min={10}
                  max={1000}
                  step={1}
                  value={measW}
                  onChange={(e) => setMeasW(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-slate-600">
                Measured D (µm)
                <input
                  type="number"
                  min={5}
                  max={1000}
                  step={1}
                  value={measD}
                  onChange={(e) => setMeasD(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 tabular-nums"
                />
              </label>
            </div>

            <button
              onClick={() => void handleCalibrate()}
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? "Fitting Absorptivity..." : "Fit Absorptivity A"}
            </button>

            {error && <div className="text-[11px] text-rose-600">{error}</div>}

            {result && (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Fitted Absorptivity A</span>
                  <span className="font-semibold text-slate-900">
                    {result.baseline_absorptivity.toFixed(3)} →{" "}
                    <span className="text-orange-600">{result.fitted_absorptivity.toFixed(3)}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Predicted W / D</span>
                  <span>
                    {result.calibrated_width_um.toFixed(1)} / {result.calibrated_depth_um.toFixed(1)}{" "}
                    µm (RMSE {result.rmse_pct.toFixed(1)}%)
                  </span>
                </div>
                <button
                  onClick={() => {
                    onApplyAbsorptivity(result.fitted_absorptivity);
                    setApplied(true);
                  }}
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1.5 font-medium text-orange-700 hover:bg-orange-100"
                >
                  {applied && <Check className="h-3.5 w-3.5" />}
                  {applied
                    ? "Applied to Twin & ANSYS"
                    : `Apply A = ${result.fitted_absorptivity.toFixed(3)} to Twin & ANSYS`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
