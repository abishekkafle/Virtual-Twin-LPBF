import React, { useMemo, useState } from "react";
import { Download, Play } from "lucide-react";
import { api } from "../api";
import type { DOEResponse, DOERow, SimulationConfig } from "../types";
import { REGIME_META } from "../utils/colormap";

interface DoeProcessMapProps {
  baseConfig: SimulationConfig;
  materials: string[];
  onInspectPoint: (powerW: number, speedMmS: number, material: string) => void;
}

export const DoeProcessMap: React.FC<DoeProcessMapProps> = ({
  baseConfig,
  materials,
  onInspectPoint,
}) => {
  const [material, setMaterial] = useState(baseConfig.material);
  const [powerMin, setPowerMin] = useState(60);
  const [powerMax, setPowerMax] = useState(200);
  const [speedMin, setSpeedMin] = useState(400);
  const [speedMax, setSpeedMax] = useState(1400);
  const [steps, setSteps] = useState(5);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doeData, setDoeData] = useState<DOEResponse | null>(null);

  const handleRun = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.runDOE({
        name: `${material.toLowerCase().replace(/[^a-z0-9]/g, "")}_process_map`,
        base_config: { ...baseConfig, backend: "analytical", material },
        power_min_w: powerMin,
        power_max_w: powerMax,
        power_steps: steps,
        speed_min_mm_s: speedMin,
        speed_max_mm_s: speedMax,
        speed_steps: steps,
      });
      setDoeData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run sweep.");
    } finally {
      setLoading(false);
    }
  };

  const rowLookup = useMemo(() => {
    const map = new Map<string, DOERow>();
    doeData?.rows.forEach((r) => map.set(`${r.power_w}_${r.scan_speed_mm_s}`, r));
    return map;
  }, [doeData]);

  const downloadCSV = () => {
    if (!doeData || doeData.rows.length === 0) return;
    const headers = Object.keys(doeData.rows[0]);
    const csv = [
      headers.join(","),
      ...doeData.rows.map((r) =>
        headers.map((h) => String((r as unknown as Record<string, unknown>)[h])).join(",")
      ),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doeData.name}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 text-xs">
        <label className="col-span-2 flex flex-col gap-1 text-slate-600">
          Material
          <select
            value={material}
            onChange={(e) => setMaterial(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900"
          >
            {materials.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-slate-600">
          Power (W)
          <div className="flex gap-1.5">
            <input
              type="number"
              value={powerMin}
              onChange={(e) => setPowerMin(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 tabular-nums text-slate-900"
            />
            <input
              type="number"
              value={powerMax}
              onChange={(e) => setPowerMax(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 tabular-nums text-slate-900"
            />
          </div>
        </label>
        <label className="flex flex-col gap-1 text-slate-600">
          Speed (mm/s)
          <div className="flex gap-1.5">
            <input
              type="number"
              value={speedMin}
              onChange={(e) => setSpeedMin(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 tabular-nums text-slate-900"
            />
            <input
              type="number"
              value={speedMax}
              onChange={(e) => setSpeedMax(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 tabular-nums text-slate-900"
            />
          </div>
        </label>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-slate-600">
          Grid
          <select
            value={steps}
            onChange={(e) => setSteps(Number(e.target.value))}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
          >
            {[4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n} × {n}
              </option>
            ))}
          </select>
        </label>

        <div className="flex gap-2">
          {doeData && (
            <button
              onClick={downloadCSV}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          )}
          <button
            onClick={handleRun}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Play className="h-3 w-3 fill-current" />
            {loading ? "Running..." : "Run Sweep"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {doeData && (
        <div className="space-y-2.5">
          <p className="text-[11px] text-slate-500">
            Click any cell to apply its power and speed directly to the Mlab 200R.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-1 text-center text-[11px] tabular-nums">
              <thead>
                <tr>
                  <th className="px-1 py-1 text-left font-medium text-slate-500">P \ v</th>
                  {doeData.speeds_mm_s.map((v) => (
                    <th key={v} className="px-1 py-1 font-medium text-slate-600">
                      {v.toFixed(0)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...doeData.powers_w].reverse().map((p) => (
                  <tr key={p}>
                    <td className="px-1 py-1 text-left font-medium text-slate-700">
                      {p.toFixed(0)}W
                    </td>
                    {doeData.speeds_mm_s.map((v) => {
                      const row = rowLookup.get(`${p}_${v}`);
                      if (!row) return <td key={v} />;
                      const meta = REGIME_META[row.regime];
                      return (
                        <td key={v}>
                          <button
                            onClick={() => onInspectPoint(p, v, doeData.material)}
                            title={`${p} W, ${v} mm/s • W=${row.width_um}µm, D=${row.depth_um}µm • ${meta.label}`}
                            className={`flex w-full flex-col items-center rounded-md border px-1 py-1.5 transition hover:brightness-95 ${meta.bg} ${meta.border}`}
                          >
                            <span className={`font-semibold ${meta.text}`}>
                              {row.depth_to_width_ratio.toFixed(2)}
                            </span>
                            <span className="text-[9.5px] text-slate-500">
                              {row.depth_um.toFixed(0)}µm
                            </span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
