import React, { useEffect, useState } from "react";
import {
  Award,
  CheckCircle2,
  Compass,
  Download,
  Eye,
  Flame,
  GripVertical,
  Play,
  RotateCcw,
  Shuffle,
  Sparkles,
  Wrench,
} from "lucide-react";
import type {
  AnsysJobResultDTO,
  MeltPoolMetrics,
  PartGeometryId,
  PorosityDTO,
  ScanStrategy,
  SimulationConfig,
} from "../types";
import type { CameraPresetId, LearnPinId, LiveProcessTelemetry } from "./Mlab200RLabWebXR";
import { MeltPoolPhysicsDiagram } from "./MeltPoolPhysicsDiagram";

export interface LearnStationSpec {
  id: LearnPinId;
  stepNum: number;
  title: string;
  tag: string;
  camera: CameraPresetId;
  summary: string;
  equation: string;
  keyFact: string;
}

export const LEARN_STATIONS: LearnStationSpec[] = [
  {
    id: "argon",
    stepNum: 1,
    title: "Argon 5.0 Purge & Chamber Atmosphere",
    tag: "Safety & Chemistry",
    camera: "gas_rack",
    summary:
      "Reactive Ti-6Al-4V powder oxidizes rapidly above 600 °C and is combustible in air. Before lasing, the Mlab 200R floods the chamber with Argon 5.0 until O₂ drops below 100 ppm.",
    equation: "O₂ < 100 ppm  |  Laminar Ar cross-flow sweeps spatter & vapor plume downwind",
    keyFact: "Click 'Run Live Purge' below to watch O₂ plunge from 20,900 ppm → 72 ppm in the chamber.",
  },
  {
    id: "optics",
    stepNum: 2,
    title: "200 W Yb-Fiber Laser & XY Galvo Mirrors",
    tag: "Optical Train",
    camera: "optics",
    summary:
      "A 1070 nm Yb-fiber laser delivers up to 200 W into a collimator, bounces off dual servo-driven XY galvanometer mirrors, and focuses through an F-theta lens to a ~75 µm spot.",
    equation: "I(r) = (2·A·P) / (π·r_b²) · exp(-2r² / r_b²)",
    keyFact: "Watch the X and Y galvo mirrors inside the cutaway crown tilt live as the laser scans!",
  },
  {
    id: "meltpool",
    stepNum: 3,
    title: "Laser–Powder Melt Pool & Defect Regimes",
    tag: "Thermal Physics",
    camera: "meltpool",
    summary:
      "Melted powder irreversibly consolidates from insulating MAT 2 into dense MAT 1 (MPCHG). Marangoni flow widens the pool while Langmuir evaporation clamps T_max near T_boil.",
    equation: "Tang LoF = (h/W)² + (t/D)² ≤ 1.0  |  ΔH/h_s = (A·P) / (π·h_s·√(α·v·r_b³))",
    keyFact: "Tap any regime pill below to watch the 3D weld bead & micro-cutaway physically morph!",
  },
  {
    id: "drawer",
    stepNum: 4,
    title: "Build Module Drawer & Scan Strategies",
    tag: "Layer Slicing",
    camera: "part",
    summary:
      "Concept Laser's modular pull-out drawer builds 3D parts layer by layer. Chessboard Island scanning with 67° inter-layer rotation breaks up long vectors to homogenize heat and stress.",
    equation: "θ(layer k) = (k · 67°) mod 360°  |  VED = P / (v · h · t)",
    keyFact: "Compare Island vs. Meander vs. Contour+Hatch, or pull out the drawer to reveal the 3D part.",
  },
  {
    id: "glovebox",
    stepNum: 5,
    title: "Inert Glove-Box Handling Station",
    tag: "Powder Handling",
    camera: "glovebox",
    summary:
      "Once the build cools, the sealed Mlab drawer docks directly under the inert glove box so operators can sieve and unpack reactive metal powder with zero operator exposure.",
    equation: "Powder packing φ_p ≈ 45% voids  |  Unmelted powder recycled via ultrasonic sieve",
    keyFact: "Keeping powder dry and oxygen-free preserves flowability and consistent laser absorptivity A.",
  },
  {
    id: "vacuum",
    stepNum: 6,
    title: "ATEX Wet-Separator Powder Vacuum",
    tag: "Lab Safety",
    camera: "vacuum",
    summary:
      "Fine 15–45 µm Ti-6Al-4V and AlSi10Mg powders pose dust-explosion hazards. Cleaning the chamber strictly requires a grounded ATEX wet-separator vacuum that inertizes dust in fluid.",
    equation: "ATEX Zone 22  |  Never use a dry shop vacuum on reactive Ti or Al LPBF powders",
    keyFact: "Every real university & industrial Mlab 200R lab pairs the printer with a wet separator.",
  },
  {
    id: "furnace",
    stepNum: 7,
    title: "650 °C Stress-Relief Furnace & SOLID185 FEA",
    tag: "Residual Stress",
    camera: "furnace",
    summary:
      "Rapid cooling locks tensile residual stress (~950–1150 MPa in Ti-6Al-4V) via the Temperature Gradient Mechanism. Stress-relief annealing at 650 °C before plate cut-off prevents severe part warpage.",
    equation: "ε_total = ε_el + ε_pl + α(T)·ΔT  |  Recoater risk = u_z / t",
    keyFact: "Enable Coupled SOLID185 below to compute real ANSYS 2023 R1 residual σ_vM & Z-curl!",
  },
];

interface LearnLpbfDrawerProps {
  config: SimulationConfig;
  metrics: MeltPoolMetrics | null;
  porosity: PorosityDTO | null;
  ansysResult: AnsysJobResultDTO | null;
  telemetry: LiveProcessTelemetry;
  liquidusTempK: number;
  boilingTempK: number;
  opticsCutaway: boolean;
  activePinId: LearnPinId;
  onSelectPin: (pinId: LearnPinId) => void;
  onApplyPreset: (patch: {
    material?: string;
    power_w?: number;
    scan_speed_mm_s?: number;
    layer_thickness_um?: number;
    hatch_spacing_um?: number;
    strategy?: ScanStrategy;
    part_geometry?: PartGeometryId;
    coupled_structural?: boolean;
  }) => void;
  onSelectCamera: (preset: CameraPresetId) => void;
  onToggleOpticsCutaway: (enabled: boolean) => void;
  onJumpToStage: (stage: "PURGE" | "PREHEAT" | "BUILD" | "COOLDOWN" | "DEPOWDER") => void;
  onToggleDepowder: (enabled: boolean) => void;
  onOpenDrawer: (drawer: "thermal" | "doe" | "ansys" | "experiment") => void;
}

interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIdx: number;
  explanation: string;
}

const QUIZ_QUESTIONS: QuizQuestion[] = [
  {
    id: "q1",
    prompt: "Which Tang et al. (2017) criterion prevents lack-of-fusion voids between tracks & layers?",
    options: [
      "(h / W)² + (t / D)² ≤ 1",
      "D / W ≥ 1.5",
      "L / W ≥ 5.0",
      "VED ≥ 250 J/mm³",
    ],
    correctIdx: 0,
    explanation:
      "Overlapping semi-elliptical melt pools of width W and depth D tiled by hatch h and layer t leave zero unmelted cusps when (h/W)² + (t/D)² ≤ 1.",
  },
  {
    id: "q2",
    prompt: "Why does LPBF FEA irreversibly switch melted powder from MAT 2 to MAT 1 via MPCHG?",
    options: [
      "To shrink the mesh",
      "Solidified metal must keep dense thermal conductivity on cooling instead of reverting to insulating powder",
      "To turn off the laser on track 2",
      "Because SOLID70 lacks specific heat tables",
    ],
    correctIdx: 1,
    explanation:
      "Without MPCHG, cooled tracks falsely revert to porous powder (~5% k), trapping heat in an artificially long molten tail.",
  },
  {
    id: "q3",
    prompt: "What residual stress state forms on the top surface of a freshly solidified LPBF track?",
    options: [
      "Zero stress",
      "Compressive stress only",
      "High tensile stress (near room-T yield) from constrained contraction after hot compressive yielding",
      "Pure hydrostatic pressure",
    ],
    correctIdx: 2,
    explanation:
      "In the Temperature Gradient Mechanism (TGM), hot expansion yields in compression; cooling shrinkage against the rigid substrate locks in high tensile stress.",
  },
  {
    id: "q4",
    prompt: "What physical mechanism clamps peak LPBF melt-pool surface temperature near T_boil?",
    options: [
      "Natural convection alone",
      "Hertz–Knudsen / Langmuir evaporative cooling & vapor recoil",
      "67° layer rotation",
      "Build-plate clamping",
    ],
    correctIdx: 1,
    explanation:
      "Exponential Clausius–Clapeyron vapor pressure near T_boil drives intense evaporative latent heat loss, clamping surface T_max.",
  },
  {
    id: "q5",
    prompt: "Why does printing Ti-6Al-4V on the Mlab 200R require Argon < 100 ppm O₂ and an ATEX wet vacuum?",
    options: [
      "Argon doubles laser wattage",
      "Fine Ti powder is pyrophoric/explosive in air and absorbs O₂/N₂ at high T, causing embrittlement",
      "To freeze the powder bed",
      "Only to keep the viewport clean",
    ],
    correctIdx: 1,
    explanation:
      "Reactive titanium dust is an ATEX explosion hazard and forms brittle α-case when exposed to oxygen/nitrogen during melting.",
  },
];

const SOP_CORRECT_ORDER = [
  { id: "s1", label: "1. Load & Sieve Metal Powder (CL Grade)" },
  { id: "s2", label: "2. Seal Chamber & Argon Purge (<100 ppm O₂)" },
  { id: "s3", label: "3. Preheat Build Plate to T₀" },
  { id: "s4", label: "4. Recoat Layer & Laser Scan (67° Island)" },
  { id: "s5", label: "5. Cooldown & Depowder in Inert Glove Box" },
  { id: "s6", label: "6. 650 °C Stress-Relief Furnace before Cut-Off" },
];

const INITIAL_SHUFFLED_SOP = [
  SOP_CORRECT_ORDER[3],
  SOP_CORRECT_ORDER[0],
  SOP_CORRECT_ORDER[5],
  SOP_CORRECT_ORDER[1],
  SOP_CORRECT_ORDER[4],
  SOP_CORRECT_ORDER[2],
];

const DEFECT_MATCH_ITEMS = [
  {
    id: "lof",
    defect: "Lack-of-Fusion (Tang LoF > 1)",
    fixLabel: "Increase Power P or Slow Scan Speed v",
    tip: "Low energy density leaves unmelted powder cusps between tracks.",
  },
  {
    id: "kh",
    defect: "Keyhole Pores (D/W > 0.75)",
    fixLabel: "Increase Scan Speed v or Reduce Power P",
    tip: "Excess enthalpy drills an unstable vapor cavity that pinches off pores.",
  },
  {
    id: "ball",
    defect: "Balling Beads (L/W > 5)",
    fixLabel: "Reduce Speed v to Stabilize Melt Length",
    tip: "Over-elongated melt pools break into droplets via Plateau–Rayleigh instability.",
  },
  {
    id: "curl",
    defect: "Recoater Collision (u_z ≥ t)",
    fixLabel: "Add Overhang Supports & Silicone Blade",
    tip: "Thermal Z-curling on unsupported overhangs strikes rigid blades.",
  },
];

const STORAGE_KEY = "lpbf_learn_progress_v2";

export const LearnLpbfDrawer: React.FC<LearnLpbfDrawerProps> = (props) => {
  const {
    config,
    metrics,
    porosity,
    ansysResult,
    telemetry,
    liquidusTempK,
    boilingTempK,
    opticsCutaway,
    activePinId,
    onSelectPin,
  } = props;

  const [subTab, setSubTab] = useState<"tour" | "lab" | "drag" | "quiz">("tour");
  const [sopOrder, setSopOrder] = useState(INITIAL_SHUFFLED_SOP);
  const [draggingSopIdx, setDraggingSopIdx] = useState<number | null>(null);
  const [matchedDefects, setMatchedDefects] = useState<Record<string, boolean>>({});
  const [draggingDefectId, setDraggingDefectId] = useState<string | null>(null);
  const [defectFeedback, setDefectFeedback] = useState<string | null>(null);
  const [activeChallenge, setActiveChallenge] = useState<"lof_ti64" | "kh_316l">("lof_ti64");
  const [visitedPins, setVisitedPins] = useState<string[]>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return Array.isArray(s.visitedPins) ? s.visitedPins : ["argon"];
    } catch {
      return ["argon"];
    }
  });
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return s.quizAnswers && typeof s.quizAnswers === "object" ? s.quizAnswers : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    setVisitedPins((prev) => (prev.includes(activePinId) ? prev : [...prev, activePinId]));
  }, [activePinId]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ visitedPins, quizAnswers }));
    } catch {
      // ignore
    }
  }, [visitedPins, quizAnswers]);

  const stationIdx = Math.max(
    0,
    LEARN_STATIONS.findIndex((s) => s.id === activePinId)
  );
  const station = LEARN_STATIONS[stationIdx] ?? LEARN_STATIONS[0];

  // Live Real-Time Defect Troubleshooting Coach logic!
  const depthRatio = metrics ? metrics.depth_um / Math.max(config.process.layer_thickness_um, 1) : 0;
  const dwRatio = metrics?.depth_to_width_ratio ?? 0;
  const tangLoF = porosity?.tang_lof_index ?? 9.9;
  const relDensity = porosity?.relative_density_pct ?? 55;

  const isTi64ChallengePassed = Boolean(
    config.material === "Ti-6Al-4V" &&
      metrics &&
      porosity &&
      tangLoF <= 1.0 &&
      relDensity >= 99.4 &&
      (metrics.regime === "conduction" || metrics.regime === "transition")
  );
  const is316ChallengePassed = Boolean(
    config.material === "SS316L" &&
      metrics &&
      metrics.regime === "conduction" &&
      depthRatio >= 1.25 &&
      tangLoF <= 1.0
  );
  const activeChallengePassed =
    activeChallenge === "lof_ti64" ? isTi64ChallengePassed : is316ChallengePassed;

  // Dynamic live coaching hint as the learner drags P and v sliders!
  const getLiveCoachHint = (): string => {
    if (activeChallengePassed) {
      return "Target achieved! Optimal overlap (Tang LoF ≤ 1.0) with dense stable melt pool.";
    }
    if (activeChallenge === "lof_ti64" && config.material !== "Ti-6Al-4V") {
      return "Switch material back to Ti-6Al-4V (or click 'Reset Broken Recipe').";
    }
    if (activeChallenge === "kh_316l" && config.material !== "SS316L") {
      return "Switch material to SS316L (or click 'Reset Broken Recipe').";
    }
    if (!metrics || metrics.regime === "no_melting") {
      return "Laser energy is too low to melt the alloy — increase Power P or slow Scan Speed v.";
    }
    if (metrics.regime === "lack_of_fusion" || tangLoF > 1.0) {
      return depthRatio < 1.15
        ? `Melt depth (${metrics.depth_um.toFixed(0)} µm) is too shallow for a ${config.process.layer_thickness_um} µm layer — raise P or lower v.`
        : `Tang LoF = ${tangLoF.toFixed(2)} (> 1.0). Increase P or decrease v so tracks widen past hatch spacing (${config.process.hatch_spacing_um} µm).`;
    }
    if (metrics.regime === "keyholing" || dwRatio > 0.75) {
      return `Keyholing detected (D/W = ${dwRatio.toFixed(2)} > 0.75)! Increase Scan Speed v or lower Power P to collapse the deep vapor cavity.`;
    }
    if (metrics.regime === "balling_risk") {
      return `Balling instability (L/W = ${metrics.length_to_width_ratio.toFixed(1)} > 5.0) — slow down Scan Speed v so capillary forces stabilize the track.`;
    }
    if (activeChallenge === "kh_316l" && metrics.regime === "transition") {
      return "Almost there! Slightly increase v or reduce P to step from Transition into pure Conduction.";
    }
    return "Fine-tune P and v slightly to bring Tang LoF ≤ 1.0 and Density ≥ 99.4%.";
  };

  const loadBrokenChallenge = (which: "lof_ti64" | "kh_316l") => {
    setActiveChallenge(which);
    props.onToggleOpticsCutaway(false);
    if (which === "lof_ti64") {
      props.onApplyPreset({
        material: "Ti-6Al-4V",
        power_w: 85,
        scan_speed_mm_s: 1450,
        layer_thickness_um: 30,
        hatch_spacing_um: 100,
      });
    } else {
      props.onApplyPreset({
        material: "SS316L",
        power_w: 200,
        scan_speed_mm_s: 320,
        layer_thickness_um: 25,
        hatch_spacing_um: 85,
      });
    }
    props.onSelectCamera("meltpool");
    props.onJumpToStage("BUILD");
  };

  const quizCorrect = QUIZ_QUESTIONS.filter((q) => quizAnswers[q.id] === q.correctIdx).length;

  const handleDownloadLabReport = () => {
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    const lines = [
      `# LPBF Virtual Lab Report — Concept Laser Mlab 200R`,
      `Generated: ${now}`,
      ``,
      `## Active Process Parameters`,
      `- Alloy: ${config.material} | Part: ${config.scan.part_geometry} | Strategy: ${config.scan.strategy}`,
      `- Power: ${config.laser.power_w} W | Speed: ${config.laser.scan_speed_mm_s} mm/s | Spot: ${config.laser.beam_diameter_um} µm | Absorptivity: ${config.laser.absorptivity}`,
      `- Layer: ${config.process.layer_thickness_um} µm | Hatch: ${config.process.hatch_spacing_um} µm`,
      ``,
      `## Melt-Pool & Porosity Results`,
      metrics
        ? `- W × D × L: ${metrics.width_um.toFixed(1)} × ${metrics.depth_um.toFixed(1)} × ${metrics.length_um.toFixed(1)} µm | Peak T: ${metrics.peak_temp_k.toFixed(0)} K | Regime: ${metrics.regime}`
        : `- No metrics recorded.`,
      porosity
        ? `- Relative Density: ${porosity.relative_density_pct.toFixed(2)}% | Tang LoF: ${porosity.tang_lof_index.toFixed(2)} | LoF/KH: ${porosity.lof_porosity_pct.toFixed(2)}% / ${porosity.keyhole_porosity_pct.toFixed(2)}%`
        : "",
      ansysResult?.metrics
        ? `- Live ANSYS (${ansysResult.backend}): W=${ansysResult.metrics.width_um.toFixed(1)} µm, D=${ansysResult.metrics.depth_um.toFixed(1)} µm, T_max=${ansysResult.metrics.peak_temp_k.toFixed(0)} K`
        : "",
      ansysResult?.structural_metrics
        ? `- SOLID185 Residual Stress: ${ansysResult.structural_metrics.max_von_mises_mpa.toFixed(0)} MPa | Upward Z-Curl: ${ansysResult.structural_metrics.max_upward_curl_um.toFixed(1)} µm (${ansysResult.structural_metrics.recoater_collision_risk})`
        : "",
      ``,
      `## Learning Mastery`,
      `- 3D Lab Stations Explored: ${visitedPins.length} / ${LEARN_STATIONS.length}`,
      `- Troubleshooting Labs Passed: ${[isTi64ChallengePassed, is316ChallengePassed].filter(Boolean).length} / 2`,
      `- Concept Quiz Score: ${quizCorrect} / ${QUIZ_QUESTIONS.length}`,
    ].filter(Boolean);

    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mlab200r_lpbf_lab_report_${config.material.toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3.5 text-xs">
      {/* Mode Selector Pill */}
      <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
        {(
          [
            ["tour", "3D Tour", Compass],
            ["lab", "Fix Lab", Wrench],
            ["drag", "Drag Labs", Shuffle],
            ["quiz", "Quiz", Award],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => {
              setSubTab(id);
              if (id === "lab") {
                props.onSelectCamera("meltpool");
              }
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium transition ${
              subTab === id
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <Icon className="h-3 w-3" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: CHOREOGRAPHED 3D LAB TOUR (LINKED TO FLOATING 3D PINS!) */}
      {subTab === "tour" && (
        <div className="space-y-3">
          {/* 7-Station Interactive Progress Strip */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Click any numbered 3D pin in the lab or step below</span>
              <span className="font-medium text-slate-700 tabular-nums">
                {visitedPins.length}/{LEARN_STATIONS.length} explored
              </span>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {LEARN_STATIONS.map((s) => {
                const active = s.id === activePinId;
                const seen = visitedPins.includes(s.id);
                return (
                  <button
                    key={s.id}
                    onClick={() => onSelectPin(s.id)}
                    title={`${s.stepNum}. ${s.title}`}
                    className={`rounded-lg border py-1.5 text-center text-[11px] font-semibold transition ${
                      active
                        ? "border-orange-500 bg-slate-900 text-white"
                        : seen
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {s.stepNum}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Station Spotlight Card */}
          <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[10.5px] font-semibold text-orange-700">
                Station {station.stepNum} · {station.tag}
              </span>
              <button
                onClick={() => props.onSelectCamera(station.camera)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900"
              >
                <Eye className="h-3 w-3" />
                Focus 3D
              </button>
            </div>

            <h3 className="text-sm font-semibold text-slate-900">{station.title}</h3>
            <p className="text-[11.5px] leading-relaxed text-slate-600">{station.summary}</p>

            <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 font-mono text-[10.5px] text-slate-800">
              {station.equation}
            </div>

            <div className="rounded-lg bg-orange-50/70 px-2.5 py-1.5 text-[11px] text-orange-900">
              <strong>Try it live:</strong> {station.keyFact}
            </div>

            {/* Station-Specific Interactive Controls! */}
            {station.id === "argon" && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 tabular-nums">
                  <span className="text-slate-500">Live Chamber O₂ Sensor</span>
                  <span
                    className={`font-semibold ${
                      telemetry.o2Ppm <= 100 ? "text-emerald-700" : "text-amber-700"
                    }`}
                  >
                    {telemetry.o2Ppm.toLocaleString()} ppm{" "}
                    {telemetry.o2Ppm <= 100 ? "· Inert Ready" : "· Purging Needed"}
                  </span>
                </div>
                <button
                  onClick={() => {
                    props.onSelectCamera("chamber");
                    props.onJumpToStage("PURGE");
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
                >
                  <Play className="h-3 w-3 fill-current" />
                  Run Live Argon Chamber Purge (&lt;100 ppm)
                </button>
              </div>
            )}

            {station.id === "optics" && (
              <div className="flex gap-1.5 pt-1">
                <button
                  onClick={() => {
                    props.onToggleOpticsCutaway(!opticsCutaway);
                    props.onSelectCamera("optics");
                  }}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition ${
                    opticsCutaway
                      ? "bg-orange-600 text-white"
                      : "bg-slate-900 text-white hover:bg-slate-800"
                  }`}
                >
                  {opticsCutaway ? "Optics X-Ray: ON" : "Enable Optics X-Ray"}
                </button>
                <button
                  onClick={() => {
                    props.onToggleOpticsCutaway(true);
                    props.onSelectCamera("optics");
                    props.onJumpToStage("BUILD");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Play className="h-3 w-3 fill-current" />
                  Animate Galvos
                </button>
              </div>
            )}

            {station.id === "meltpool" && (
              <div className="space-y-2 pt-1">
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    ["Lack-of-Fusion", { power_w: 85, scan_speed_mm_s: 1450 }],
                    ["Optimal Dense", { power_w: 180, scan_speed_mm_s: 900 }],
                    ["Keyholing", { power_w: 200, scan_speed_mm_s: 320 }],
                    ["Balling Risk", { power_w: 195, scan_speed_mm_s: 2350 }],
                  ].map(([label, patch]) => (
                    <button
                      key={label as string}
                      onClick={() => {
                        props.onToggleOpticsCutaway(false);
                        props.onApplyPreset({
                          material: "Ti-6Al-4V",
                          ...(patch as { power_w: number; scan_speed_mm_s: number }),
                        });
                        props.onSelectCamera("meltpool");
                        props.onJumpToStage("BUILD");
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800"
                    >
                      {label as string}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {station.id === "drawer" && (
              <div className="space-y-1.5 pt-1">
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ["island", "Island (CL)"],
                      ["meander", "Meander"],
                      ["contour_hatch", "Contour"],
                    ] as const
                  ).map(([strat, lbl]) => (
                    <button
                      key={strat}
                      onClick={() => {
                        props.onApplyPreset({ strategy: strat });
                        props.onSelectCamera("chamber");
                        props.onJumpToStage("BUILD");
                      }}
                      className={`rounded-lg border py-1.5 text-[11px] font-medium ${
                        config.scan.strategy === strat
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => {
                    props.onToggleDepowder(true);
                    props.onSelectCamera("part");
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Pull Out Drawer &amp; Reveal 3D Sintered Part
                </button>
              </div>
            )}

            {station.id === "furnace" && (
              <button
                onClick={() => {
                  props.onApplyPreset({ coupled_structural: true });
                  props.onOpenDrawer("ansys");
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-orange-500"
              >
                <Flame className="h-3.5 w-3.5" />
                Enable Coupled SOLID185 &amp; Run Live ANSYS Stress Solve
              </button>
            )}
          </div>

          {/* Show Live Micro-Scale Cutaway right below when inspecting Melt Pool or Optics */}
          {(station.id === "meltpool" || station.id === "optics") && (
            <MeltPoolPhysicsDiagram
              config={config}
              metrics={metrics}
              porosity={porosity}
              liquidusTempK={liquidusTempK}
              boilingTempK={boilingTempK}
            />
          )}

          {/* Previous / Next Tour Navigation */}
          <div className="flex items-center justify-between">
            <button
              disabled={stationIdx === 0}
              onClick={() => onSelectPin(LEARN_STATIONS[stationIdx - 1].id)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              ← Prev Station
            </button>
            <button
              onClick={() =>
                stationIdx < LEARN_STATIONS.length - 1
                  ? onSelectPin(LEARN_STATIONS[stationIdx + 1].id)
                  : setSubTab("lab")
              }
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
            >
              {stationIdx < LEARN_STATIONS.length - 1 ? "Next Station →" : "Start Defect Lab →"}
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: HANDS-ON INTERACTIVE DEFECT TROUBLESHOOTING LAB */}
      {subTab === "lab" && (
        <div className="space-y-3">
          {/* Challenge Switcher */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => loadBrokenChallenge("lof_ti64")}
              className={`rounded-xl border p-2 text-left transition ${
                activeChallenge === "lof_ti64"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>Lab 1: Ti-6Al-4V LoF</span>
                {isTi64ChallengePassed && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
              </div>
              <div className="mt-0.5 text-[10px] opacity-75">Fix porous cold tracks</div>
            </button>
            <button
              onClick={() => loadBrokenChallenge("kh_316l")}
              className={`rounded-xl border p-2 text-left transition ${
                activeChallenge === "kh_316l"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>Lab 2: SS316L Keyhole</span>
                {is316ChallengePassed && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
              </div>
              <div className="mt-0.5 text-[10px] opacity-75">Collapse vapor pores</div>
            </button>
          </div>

          {/* Real-Time Interactive Coaching Banner */}
          <div
            className={`space-y-2 rounded-xl border p-3 ${
              activeChallengePassed
                ? "border-emerald-300 bg-emerald-50"
                : "border-orange-200 bg-orange-50/60"
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                  activeChallengePassed ? "text-emerald-800" : "text-orange-900"
                }`}
              >
                {activeChallengePassed ? (
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Wrench className="h-3.5 w-3.5 text-orange-600" />
                )}
                {activeChallengePassed ? "Mission Cleared!" : "Live Physics Coach"}
              </span>
              <button
                onClick={() => loadBrokenChallenge(activeChallenge)}
                className="text-[10.5px] font-medium text-slate-500 underline hover:text-slate-900"
              >
                Reset Broken Recipe
              </button>
            </div>
            <p className="text-[11.5px] leading-relaxed text-slate-700">{getLiveCoachHint()}</p>

            {/* Inline Hands-On P & v Tuning Sliders right inside the Coach! */}
            <div className="space-y-2 rounded-lg border border-slate-200/80 bg-white p-2.5 tabular-nums">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-500">Laser Power (P)</span>
                  <strong className="text-slate-900">{config.laser.power_w} W</strong>
                </div>
                <input
                  type="range"
                  min={40}
                  max={200}
                  step={5}
                  value={config.laser.power_w}
                  onChange={(e) => props.onApplyPreset({ power_w: Number(e.target.value) })}
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-500">Scan Speed (v)</span>
                  <strong className="text-slate-900">{config.laser.scan_speed_mm_s} mm/s</strong>
                </div>
                <input
                  type="range"
                  min={200}
                  max={2400}
                  step={25}
                  value={config.laser.scan_speed_mm_s}
                  onChange={(e) => props.onApplyPreset({ scan_speed_mm_s: Number(e.target.value) })}
                  className="w-full"
                />
              </label>

              {/* Live Target Checklist */}
              <div className="grid grid-cols-3 gap-1.5 border-t border-slate-100 pt-2 text-[10.5px]">
                <div className="rounded-md bg-slate-50 px-2 py-1">
                  <div className="text-slate-400">Tang LoF ≤ 1</div>
                  <div className={tangLoF <= 1.0 ? "font-semibold text-emerald-700" : "font-semibold text-rose-700"}>
                    {tangLoF.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-md bg-slate-50 px-2 py-1">
                  <div className="text-slate-400">Density</div>
                  <div className={relDensity >= 99.4 ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>
                    {relDensity.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-md bg-slate-50 px-2 py-1">
                  <div className="text-slate-400">Depth / t</div>
                  <div className={depthRatio >= 1.25 ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>
                    {depthRatio.toFixed(2)}×
                  </div>
                </div>
              </div>
            </div>
          </div>

          <MeltPoolPhysicsDiagram
            config={config}
            metrics={metrics}
            porosity={porosity}
            liquidusTempK={liquidusTempK}
            boilingTempK={boilingTempK}
          />
        </div>
      )}

      {/* TAB 3: INTERACTIVE DRAG-AND-DROP LPBF WORKFLOW & DEFECT MATCHER */}
      {subTab === "drag" && (
        <div className="space-y-4">
          {/* Exercise A: Drag-to-Reorder Mlab 200R SOP Sequence */}
          <div className="space-y-2 rounded-xl border border-slate-200/90 bg-slate-50/80 p-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-semibold text-slate-900">1. Order the LPBF Workflow (Drag)</div>
                <div className="text-[10.5px] text-slate-500">
                  Drag cards into correct Mlab 200R sequence
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 tabular-nums border border-slate-200">
                  {sopOrder.filter((s, idx) => s.id === SOP_CORRECT_ORDER[idx].id).length}/6
                </span>
                <button
                  onClick={() => setSopOrder(INITIAL_SHUFFLED_SOP)}
                  title="Shuffle steps"
                  className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-slate-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {sopOrder.map((step, idx) => {
                const isRightSpot = step.id === SOP_CORRECT_ORDER[idx].id;
                return (
                  <div
                    key={step.id}
                    draggable
                    onDragStart={() => setDraggingSopIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (draggingSopIdx === null || draggingSopIdx === idx) return;
                      const next = [...sopOrder];
                      const [moved] = next.splice(draggingSopIdx, 1);
                      next.splice(idx, 0, moved);
                      setSopOrder(next);
                      setDraggingSopIdx(null);
                    }}
                    onDragEnd={() => setDraggingSopIdx(null)}
                    className={`flex cursor-grab items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition active:cursor-grabbing ${
                      isRightSpot
                        ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                        : "border-slate-200 bg-white text-slate-700 hover:border-orange-300"
                    }`}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1">{step.label.replace(/^\d+\.\s*/, "")}</span>
                    {isRightSpot && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Exercise B: Drag Defect Cards onto Matching Engineering Fixes */}
          <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-slate-50/80 p-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-semibold text-slate-900">2. Match Defect → Fix (Drag)</div>
                <div className="text-[10.5px] text-slate-500">
                  Drag each defect pill onto the correct remedy
                </div>
              </div>
              <button
                onClick={() => {
                  setMatchedDefects({});
                  setDefectFeedback(null);
                }}
                className="text-[10.5px] font-medium text-slate-500 underline hover:text-slate-800"
              >
                Reset
              </button>
            </div>

            {/* Unmatched Draggable Defect Pills */}
            <div className="flex flex-wrap gap-1.5">
              {DEFECT_MATCH_ITEMS.filter((item) => !matchedDefects[item.id]).map((item) => (
                <div
                  key={item.id}
                  draggable
                  onDragStart={() => setDraggingDefectId(item.id)}
                  onDragEnd={() => setDraggingDefectId(null)}
                  className="inline-flex cursor-grab items-center gap-1 rounded-full border border-orange-300 bg-orange-50 px-2.5 py-1 text-[10.5px] font-semibold text-orange-800 shadow-xs active:cursor-grabbing"
                >
                  <GripVertical className="h-3 w-3 text-orange-500" />
                  {item.defect}
                </div>
              ))}
              {Object.keys(matchedDefects).length === DEFECT_MATCH_ITEMS.length && (
                <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                  <Sparkles className="h-3.5 w-3.5" />
                  All 4 LPBF defects matched!
                </div>
              )}
            </div>

            {/* Drop Target Fix Buckets */}
            <div className="space-y-1.5">
              {DEFECT_MATCH_ITEMS.map((bucket) => {
                const done = Boolean(matchedDefects[bucket.id]);
                return (
                  <div
                    key={bucket.id}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (!draggingDefectId) return;
                      if (draggingDefectId === bucket.id) {
                        setMatchedDefects((prev) => ({ ...prev, [bucket.id]: true }));
                        setDefectFeedback(`Correct! ${bucket.tip}`);
                      } else {
                        setDefectFeedback("Not quite — check the melt-pool physics & try another remedy.");
                      }
                      setDraggingDefectId(null);
                    }}
                    className={`rounded-lg border px-2.5 py-2 text-[11px] transition ${
                      done
                        ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                        : draggingDefectId
                          ? "border-dashed border-orange-400 bg-white text-slate-800"
                          : "border-dashed border-slate-300 bg-white/80 text-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span>{bucket.fixLabel}</span>
                      {done && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />}
                    </div>
                    {done && (
                      <div className="mt-0.5 text-[10px] text-emerald-700">
                        Matched: {bucket.defect}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {defectFeedback && (
              <div className="rounded-lg bg-white px-2.5 py-1.5 text-[10.5px] text-slate-600 border border-slate-200/80">
                {defectFeedback}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CONCEPT CHECK QUIZ & LAB REPORT EXPORT */}
      {subTab === "quiz" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div>
              <div className="font-semibold text-slate-900">
                Quiz Score: {quizCorrect} / {QUIZ_QUESTIONS.length}
              </div>
              <div className="text-[11px] text-slate-500">
                {visitedPins.length}/7 lab stations ·{" "}
                {[isTi64ChallengePassed, is316ChallengePassed].filter(Boolean).length}/2 defect labs
              </div>
            </div>
            <button
              onClick={handleDownloadLabReport}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Lab Report
            </button>
          </div>

          <div className="space-y-2.5">
            {QUIZ_QUESTIONS.map((q, qi) => {
              const chosen = quizAnswers[q.id];
              const isAnswered = chosen !== undefined;
              return (
                <div
                  key={q.id}
                  className="space-y-1.5 rounded-xl border border-slate-200/90 bg-white p-3"
                >
                  <div className="text-[11.5px] font-medium leading-snug text-slate-900">
                    {qi + 1}. {q.prompt}
                  </div>
                  <div className="space-y-1">
                    {q.options.map((opt, oi) => {
                      const isPicked = chosen === oi;
                      const isCorrect = oi === q.correctIdx;
                      let cls =
                        "border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100";
                      if (isAnswered && isCorrect) {
                        cls = "border-emerald-300 bg-emerald-50 text-emerald-900 font-medium";
                      } else if (isAnswered && isPicked && !isCorrect) {
                        cls = "border-rose-300 bg-rose-50 text-rose-800";
                      }
                      return (
                        <button
                          key={oi}
                          onClick={() => setQuizAnswers((prev) => ({ ...prev, [q.id]: oi }))}
                          className={`w-full rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${cls}`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  {isAnswered && (
                    <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-slate-600">
                      {q.explanation}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
