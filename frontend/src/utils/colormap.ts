import type { MeltPoolRegime } from "../types";

// Perceptually uniform Inferno colormap key stops (RGB 0..255)
const INFERNO_STOPS: [number, number, number][] = [
  [0, 0, 4],
  [22, 11, 57],
  [66, 10, 104],
  [106, 23, 110],
  [147, 38, 103],
  [188, 55, 84],
  [221, 81, 58],
  [243, 118, 27],
  [252, 165, 10],
  [246, 215, 70],
  [252, 255, 164],
];

export function sampleInferno(t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (INFERNO_STOPS.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c0 = INFERNO_STOPS[idx];
  const c1 = INFERNO_STOPS[Math.min(idx + 1, INFERNO_STOPS.length - 1)];
  return [
    Math.round(c0[0] + frac * (c1[0] - c0[0])),
    Math.round(c0[1] + frac * (c1[1] - c0[1])),
    Math.round(c0[2] + frac * (c1[2] - c0[2])),
  ];
}

export const REGIME_META: Record<
  MeltPoolRegime,
  { label: string; bg: string; text: string; border: string; hex: string; description: string }
> = {
  conduction: {
    label: "Conduction",
    bg: "bg-emerald-50",
    text: "text-emerald-700",
    border: "border-emerald-200",
    hex: "#059669",
    description: "Stable conduction melting window.",
  },
  transition: {
    label: "Transition",
    bg: "bg-amber-50",
    text: "text-amber-800",
    border: "border-amber-200",
    hex: "#d97706",
    description: "Deepening melt pool near vapor-depression onset.",
  },
  keyholing: {
    label: "Keyholing",
    bg: "bg-rose-50",
    text: "text-rose-700",
    border: "border-rose-200",
    hex: "#e11d48",
    description: "Elevated keyhole porosity risk.",
  },
  lack_of_fusion: {
    label: "Lack of Fusion",
    bg: "bg-sky-50",
    text: "text-sky-700",
    border: "border-sky-200",
    hex: "#0284c7",
    description: "Insufficient melt depth or hatch overlap.",
  },
  balling_risk: {
    label: "Balling Risk",
    bg: "bg-purple-50",
    text: "text-purple-700",
    border: "border-purple-200",
    hex: "#9333ea",
    description: "Elongated melt pool prone to breakup.",
  },
  no_melting: {
    label: "No Melting",
    bg: "bg-slate-100",
    text: "text-slate-600",
    border: "border-slate-200",
    hex: "#64748b",
    description: "Peak temperature below liquidus.",
  },
};

export function formatSci(val: number): string {
  if (!Number.isFinite(val) || val === 0) return "0";
  if (Math.abs(val) >= 1e4 || Math.abs(val) < 1e-2) {
    return val.toExponential(2);
  }
  return val.toFixed(1);
}
