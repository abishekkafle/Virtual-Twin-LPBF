import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type {
  ExperimentLayerDTO,
  ExperimentPlanDTO,
  MeltPoolMetrics,
  MlabHardwareState,
  ProcessStage,
  SimulationConfig,
  StlMeshDTO,
  ThermalField2D,
} from "../types";
import { sampleInferno } from "../utils/colormap";

export type CameraPresetId =
  | "lab"
  | "machine"
  | "chamber"
  | "meltpool"
  | "optics"
  | "part"
  | "gas_rack"
  | "glovebox"
  | "vacuum"
  | "furnace";

export type LearnPinId =
  | "argon"
  | "optics"
  | "meltpool"
  | "drawer"
  | "glovebox"
  | "vacuum"
  | "furnace";

export interface XRSupportStatus {
  vrSupported: boolean;
  arSupported: boolean;
  inXR: boolean;
  xrMode: "immersive-vr" | "immersive-ar" | null;
}

export interface LiveProcessTelemetry {
  stage: ProcessStage;
  substep: string;
  progress: number;
  currentLayer: number;
  totalLayers: number;
  vectorIndex: number;
  totalLayerVectors: number;
  o2Ppm: number;
  plateTempC: number;
  depowderFrac: number;
}

export interface Mlab200RLabHandle {
  setCameraPreset: (preset: CameraPresetId) => void;
  enterXR: (mode: "immersive-vr" | "immersive-ar") => Promise<void>;
  exitXR: () => Promise<void>;
  startExperiment: () => void;
  pauseExperiment: () => void;
  resetExperiment: () => void;
  jumpToStage: (stage: "PURGE" | "PREHEAT" | "BUILD" | "COOLDOWN" | "DEPOWDER") => void;
  jumpToLayer: (layerIndex: number) => void;
}

interface Mlab200RLabWebXRProps {
  config: SimulationConfig;
  hardware: MlabHardwareState;
  experiment: ExperimentPlanDTO | null;
  customStlMesh?: StlMeshDTO | null;
  metrics: MeltPoolMetrics | null;
  ansysTopField?: ThermalField2D | null;
  showAnsysField?: boolean;
  opticsCutaway?: boolean;
  learnMode?: boolean;
  activeLearnPinId?: LearnPinId | null;
  liquidusTempK?: number;
  stage: ProcessStage;
  playbackSpeed: number;
  depowderPreview: boolean;
  onStageChange: (stage: ProcessStage) => void;
  onHardwareChange: (patch: Partial<MlabHardwareState>) => void;
  onOpenDrawer: (drawer: "experiment" | "thermal") => void;
  onSelectLearnPin?: (pinId: LearnPinId) => void;
  onXRSupportChange: (status: XRSupportStatus) => void;
  onTelemetryChange: (telemetry: LiveProcessTelemetry) => void;
}

interface TimelineBlock {
  stage: "PURGE" | "PREHEAT" | "BUILD" | "COOLDOWN" | "DEPOWDER";
  substep: "purge" | "preheat" | "recoat" | "expose" | "cooldown" | "depowder";
  layerIndex: number;
  durationSec: number;
  layer?: ExperimentLayerDTO;
}

interface BallisticSpark {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface PlumePuff {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  lab: {
    pos: [2.15, 1.84, 4.25],
    target: [0.32, 1.04, -0.1],
  },
  machine: {
    pos: [1.05, 1.42, 2.25],
    target: [0.05, 0.98, 0.08],
  },
  chamber: {
    pos: [0.02, 1.13, 1.08],
    target: [0.0, 1.0, 0.18],
  },
  meltpool: {
    pos: [0.105, 1.015, 0.43],
    target: [0.0, 0.878, 0.22],
  },
  optics: {
    pos: [0.46, 1.62, 0.92],
    target: [0.0, 1.54, 0.18],
  },
  part: {
    pos: [-0.32, 1.1, 0.98],
    target: [0.0, 0.9, 0.56],
  },
  gas_rack: {
    pos: [-1.15, 1.48, 0.15],
    target: [-1.95, 1.05, -1.45],
  },
  glovebox: {
    pos: [1.45, 1.38, 1.45],
    target: [0.92, 1.02, 0.08],
  },
  vacuum: {
    pos: [-0.55, 1.12, 1.25],
    target: [-1.12, 0.52, -0.06],
  },
  furnace: {
    pos: [1.52, 1.42, 0.65],
    target: [2.15, 1.12, -0.78],
  },
};

const LEARN_SPATIAL_PINS: {
  id: LearnPinId;
  badge: string;
  label: string;
  world: [number, number, number];
}[] = [
  { id: "argon", badge: "1", label: "Argon 5.0 Purge", world: [-1.95, 1.56, -1.44] },
  { id: "optics", badge: "2", label: "200 W Optics & Galvos", world: [0.0, 1.72, 0.34] },
  { id: "meltpool", badge: "3", label: "Laser Melt Pool", world: [0.0, 0.96, 0.24] },
  { id: "drawer", badge: "4", label: "Build Module Drawer", world: [0.0, 0.72, 0.48] },
  { id: "glovebox", badge: "5", label: "Inert Glove Box", world: [0.92, 1.28, 0.14] },
  { id: "vacuum", badge: "6", label: "ATEX Wet Vacuum", world: [-1.12, 0.94, -0.04] },
  { id: "furnace", badge: "7", label: "650 °C Furnace", world: [2.04, 1.42, -0.78] },
];

const HOTSPOT_LABELS: Record<string, string> = {
  door: "Chamber Door — click or drag to open / close",
  drawer: "Mlab Build Module Drawer — click or drag to pull out / dock",
  recoater: "Recoater Blade — drag left/right to spread fresh powder by hand",
  hmi: "Mlab 200R HMI — click to inspect Experiment & Scan Strategy",
  estop: "Emergency Stop — click to engage / reset",
  glovebox: "Mlab Inert Glove-Box Handling Station — safe powder unpacking & drawer transfer",
  gas_rack: "Argon 5.0 & Nitrogen Inert Gas Supply — feeds Mlab 200R chamber (<100 ppm O₂)",
  vacuum: "ATEX Wet-Separator Vacuum & Powder Sieve — reactive titanium powder safety",
  furnace: "Lab Heat-Treatment Furnace (650 °C) — post-build Ti-6Al-4V stress relief",
  canisters: "Concept Laser Sealed Powder Canisters — CL 41TI ELI, CL 20ES, CL 31AL",
};

function createRoundedBoxGeometry(
  width: number,
  height: number,
  depth: number,
  radius = 0.014,
  bevel = 0.005
): THREE.BufferGeometry {
  const r = Math.min(radius, width * 0.25, height * 0.25);
  const w = width - bevel * 2;
  const h = height - bevel * 2;
  const x = -w / 2;
  const y = -h / 2;

  const shape = new THREE.Shape();
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.004, depth - bevel * 2),
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 8,
  });
  geom.center();
  return geom;
}

function createNameplateTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 240;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#1d222b";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#ea580c";
  ctx.fillRect(48, 186, 928, 6);
  ctx.fillStyle = "#f1f5f9";
  ctx.font = "600 40px system-ui, -apple-system, sans-serif";
  ctx.fillText("CONCEPT LASER", 48, 92);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "400 22px system-ui, -apple-system, sans-serif";
  ctx.fillText("LaserCUSING  •  200 W CW Fiber", 48, 134);
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 62px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText("Mlab 200R", 976, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createBrushedMetalTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#9ca3af";
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y++) {
    const v = 142 + Math.floor(Math.random() * 28);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(0, y, 512, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Paint realistic metallic powder grain onto a reusable source canvas (used for recoater wiping!). */
function createFreshPowderCanvas(size = 1024): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#7a828f";
  ctx.fillRect(0, 0, size, size);

  const count = Math.floor(size * size * 0.12);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const s = 92 + Math.floor(Math.random() * 64);
    ctx.fillStyle = `rgb(${s},${s + 2},${s + 6})`;
    ctx.fillRect(x, y, 1.8, 1.8);
  }
  // Fine recoater blade micro-striations along sweep direction
  ctx.strokeStyle = "rgba(255,255,255,0.038)";
  ctx.lineWidth = 1;
  for (let y = 0; y < size; y += 6) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  return c;
}

/** Matching granular height/bump canvas for unmelted metallic powder bed. */
function createFreshPowderBumpCanvas(size = 1024): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#686868";
  ctx.fillRect(0, 0, size, size);
  const count = Math.floor(size * size * 0.08);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const v = 78 + Math.floor(Math.random() * 54);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 2, 2);
  }
  return c;
}

/** Soft radial smoke/vapor plume texture for realistic laser condensation plume. */
function createPlumeSpriteTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
  g.addColorStop(0, "rgba(255, 240, 220, 0.55)");
  g.addColorStop(0.4, "rgba(203, 213, 225, 0.28)");
  g.addColorStop(1, "rgba(148, 163, 184, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Wall-mounted LPBF Lab Safety Sign + Ambient O2 Room Monitor textures. */
function createLabWallSignTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, 504, 248);

  ctx.fillStyle = "#ea580c";
  ctx.fillRect(24, 24, 464, 46);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 22px system-ui, -apple-system, sans-serif";
  ctx.fillText("METAL ADDITIVE MANUFACTURING LAB", 42, 55);

  ctx.fillStyle = "#111827";
  ctx.font = "600 20px system-ui, -apple-system, sans-serif";
  ctx.fillText("• Class 1 Laser Zone (1070 nm Yb-Fiber)", 32, 114);
  ctx.fillText("• Reactive Metal Powder — ATEX PPE Required", 32, 152);
  ctx.fillText("• Inert Gas Supply: Argon 5.0 / Nitrogen", 32, 190);

  ctx.fillStyle = "#059669";
  ctx.font = "700 18px system-ui, -apple-system, sans-serif";
  ctx.fillText("AMBIENT ROOM O₂: 20.9%  •  VENTILATION OK", 32, 230);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFurnaceDisplayTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 18px system-ui, sans-serif";
  ctx.fillText("STRESS RELIEF", 18, 36);
  ctx.fillStyle = "#fb923c";
  ctx.font = "700 44px system-ui, sans-serif";
  ctx.fillText("650 °C", 18, 96);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawTelemetryCanvas(
  canvas: HTMLCanvasElement,
  cfg: SimulationConfig,
  experiment: ExperimentPlanDTO | null,
  metrics: MeltPoolMetrics | null,
  stage: ProcessStage,
  layerNum: number
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = "#111622";
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle =
    stage === "E_STOP"
      ? "#e11d48"
      : stage === "BUILD"
        ? "#ea580c"
        : stage === "PURGE" || stage === "PREHEAT"
          ? "#0284c7"
          : "#10b981";
  ctx.fillRect(0, 0, w, 8);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "600 23px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(experiment ? experiment.part.name : "Mlab 200R", 24, 46);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "500 17px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(`${stage}  L${layerNum}/${experiment?.num_layers ?? cfg.scan.num_layers}`, w - 24, 46);

  ctx.textAlign = "left";
  ctx.fillStyle = "#cbd5e1";
  ctx.font = "500 16px system-ui, -apple-system, sans-serif";
  ctx.fillText(
    `${cfg.material} · ${cfg.laser.power_w} W · ${cfg.laser.scan_speed_mm_s} mm/s · ${cfg.scan.strategy}`,
    24,
    80
  );

  const items = [
    ["Melt Width", metrics ? `${metrics.width_um.toFixed(1)} µm` : "—"],
    ["Melt Depth", metrics ? `${metrics.depth_um.toFixed(1)} µm` : "—"],
    [
      "Rel. Density",
      experiment?.predicted_relative_density_pct
        ? `${experiment.predicted_relative_density_pct.toFixed(1)}%`
        : "—",
    ],
    ["Regime", metrics ? metrics.regime.replace(/_/g, " ") : "ready"],
  ];

  items.forEach(([lbl, val], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const cw = (w - 60) / 2;
    const x = 24 + col * (cw + 12);
    const y = 104 + row * 84;
    ctx.fillStyle = "#1b2333";
    ctx.fillRect(x, y, cw, 72);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 14px system-ui, -apple-system, sans-serif";
    ctx.fillText(lbl, x + 14, y + 24);
    ctx.fillStyle = i === 3 ? "#fb923c" : "#f8fafc";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(val, x + 14, y + 55);
  });

  ctx.fillStyle = "#64748b";
  ctx.font = "400 14px system-ui, -apple-system, sans-serif";
  ctx.fillText("Click screen to open Experiment & Strategy Inspector", 24, h - 18);
}

function pointInLoop2D(px: number, py: number, loop: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const xi = loop[i][0];
    const yi = loop[i][1];
    const xj = loop[j][0];
    const yj = loop[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function buildLayerSliceMeshes(
  layer: ExperimentLayerDTO,
  partId: string,
  plateSizeMm: number,
  buildSpanM: number,
  sliceHeightM: number,
  material: THREE.Material
): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  const toLocal = (xMm: number, yMm: number): [number, number] => [
    (xMm / plateSizeMm - 0.5) * buildSpanM,
    (yMm / plateSizeMm - 0.5) * buildSpanM,
  ];

  const validLoops = layer.contour_loops.filter((lp) => lp.length >= 3);
  if (validLoops.length === 0) return meshes;

  // Nest internal hole loops cleanly inside their enclosing outer shapes (handles hollow_cylinder + custom_stl!)
  if (partId === "hollow_cylinder" || partId === "custom_stl") {
    const depths = validLoops.map((lp, idx) => {
      const sample = lp[0];
      let d = 0;
      for (let j = 0; j < validLoops.length; j++) {
        if (j !== idx && pointInLoop2D(sample[0], sample[1], validLoops[j])) d++;
      }
      return d;
    });

    const outerIndices = validLoops
      .map((_, i) => i)
      .filter((i) => depths[i] % 2 === 0);
    const holeIndices = validLoops
      .map((_, i) => i)
      .filter((i) => depths[i] % 2 === 1);

    for (const oi of outerIndices) {
      const outer = validLoops[oi];
      const shape = new THREE.Shape();
      outer.forEach(([x, y], idx) => {
        const [lx, ly] = toLocal(x, y);
        if (idx === 0) shape.moveTo(lx, ly);
        else shape.lineTo(lx, ly);
      });
      for (const hi of holeIndices) {
        if (depths[hi] === depths[oi] + 1 && pointInLoop2D(validLoops[hi][0][0], validLoops[hi][0][1], outer)) {
          const hole = new THREE.Path();
          validLoops[hi].forEach(([x, y], idx) => {
            const [lx, ly] = toLocal(x, y);
            if (idx === 0) hole.moveTo(lx, ly);
            else hole.lineTo(lx, ly);
          });
          shape.holes.push(hole);
        }
      }
      try {
        const geom = new THREE.ExtrudeGeometry(shape, {
          depth: sliceHeightM,
          bevelEnabled: false,
          curveSegments: 16,
        });
        geom.rotateX(-Math.PI / 2);
        const mesh = new THREE.Mesh(geom, material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        meshes.push(mesh);
      } catch {
        // skip degenerate triangulation if STL contains self-intersecting micro-loop
      }
    }
    return meshes;
  }

  for (const loop of validLoops) {
    const shape = new THREE.Shape();
    loop.forEach(([x, y], idx) => {
      const [lx, ly] = toLocal(x, y);
      if (idx === 0) shape.moveTo(lx, ly);
      else shape.lineTo(lx, ly);
    });
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: sliceHeightM,
      bevelEnabled: false,
    });
    geom.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geom, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
  }
  return meshes;
}

export const Mlab200RLabWebXR = forwardRef<Mlab200RLabHandle, Mlab200RLabWebXRProps>(
  (
    {
      config,
      hardware,
      experiment,
      customStlMesh = null,
      metrics,
      ansysTopField = null,
      showAnsysField = false,
      opticsCutaway = false,
      learnMode = false,
      activeLearnPinId = null,
      liquidusTempK = 1928,
      stage,
      playbackSpeed,
      depowderPreview,
      onStageChange,
      onHardwareChange,
      onOpenDrawer,
      onSelectLearnPin,
      onXRSupportChange,
      onTelemetryChange,
    },
    ref
  ) => {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const [hoveredHotspot, setHoveredHotspot] = useState<{
      label: string;
      x: number;
      y: number;
    } | null>(null);

    const progressRef = useRef<number>(0);
    const stageRef = useRef<ProcessStage>(stage);
    stageRef.current = stage;
    const hardwareRef = useRef<MlabHardwareState>(hardware);
    hardwareRef.current = hardware;
    const configRef = useRef<SimulationConfig>(config);
    configRef.current = config;
    const experimentRef = useRef<ExperimentPlanDTO | null>(experiment);
    experimentRef.current = experiment;
    const customStlMeshRef = useRef<StlMeshDTO | null>(customStlMesh);
    customStlMeshRef.current = customStlMesh;
    const customStlSurfaceRef = useRef<THREE.Mesh | null>(null);
    const metricsRef = useRef<MeltPoolMetrics | null>(metrics);
    metricsRef.current = metrics;
    const speedRef = useRef<number>(playbackSpeed);
    speedRef.current = playbackSpeed;
    const depowderPreviewRef = useRef<boolean>(depowderPreview);
    depowderPreviewRef.current = depowderPreview;
    const showAnsysFieldRef = useRef<boolean>(showAnsysField);
    showAnsysFieldRef.current = showAnsysField;
    const opticsCutawayRef = useRef<boolean>(opticsCutaway);
    opticsCutawayRef.current = opticsCutaway;
    const learnModeRef = useRef<boolean>(learnMode);
    learnModeRef.current = learnMode;
    const pinDomRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const paintAnsysFieldFnRef = useRef<
      ((field: ThermalField2D, tLiq: number, tPre: number) => void) | null
    >(null);

    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const xrRigRef = useRef<THREE.Group | null>(null);
    const labRoomGroupRef = useRef<THREE.Group | null>(null);
    const xrPanelRef = useRef<THREE.Mesh | null>(null);
    const xrSessionRef = useRef<XRSession | null>(null);
    const partLayersGroupRef = useRef<THREE.Group | null>(null);
    const partLayerObjsRef = useRef<THREE.Group[]>([]);
    const partTotalHeightRef = useRef<number>(0.055);

    const xrSupportRef = useRef<XRSupportStatus>({
      vrSupported: false,
      arSupported: false,
      inXR: false,
      xrMode: null,
    });

    const camGoalPosRef = useRef<THREE.Vector3>(new THREE.Vector3(...CAMERA_PRESETS.lab.pos));
    const camGoalTargetRef = useRef<THREE.Vector3>(new THREE.Vector3(...CAMERA_PRESETS.lab.target));
    const camTransitionRef = useRef<boolean>(false);

    const hmiCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const hmiTextureRef = useRef<THREE.CanvasTexture | null>(null);

    // Real-time thermal bed canvas refs (cleared on reset/recoat)
    const bedResetFnRef = useRef<(() => void) | null>(null);

    const timeline = useMemo<TimelineBlock[]>(() => {
      const blocks: TimelineBlock[] = [
        { stage: "PURGE", substep: "purge", layerIndex: 0, durationSec: 2.2 },
        { stage: "PREHEAT", substep: "preheat", layerIndex: 0, durationSec: 1.8 },
      ];
      const layers = experiment?.layers ?? [];
      if (layers.length > 0) {
        for (const l of layers) {
          blocks.push({
            stage: "BUILD",
            substep: "recoat",
            layerIndex: l.layer_index,
            durationSec: 1.15,
            layer: l,
          });
          const expDur = Math.max(1.8, Math.min(3.8, l.vectors.length * 0.06));
          blocks.push({
            stage: "BUILD",
            substep: "expose",
            layerIndex: l.layer_index,
            durationSec: expDur,
            layer: l,
          });
        }
      } else {
        blocks.push({ stage: "BUILD", substep: "recoat", layerIndex: 0, durationSec: 1.15 });
        blocks.push({ stage: "BUILD", substep: "expose", layerIndex: 0, durationSec: 2.0 });
      }
      const lastIdx = Math.max(0, layers.length - 1);
      blocks.push({ stage: "COOLDOWN", substep: "cooldown", layerIndex: lastIdx, durationSec: 1.8 });
      blocks.push({ stage: "DEPOWDER", substep: "depowder", layerIndex: lastIdx, durationSec: 2.8 });
      return blocks;
    }, [experiment]);

    const timelineRef = useRef<TimelineBlock[]>(timeline);
    timelineRef.current = timeline;

    const totalTimelineSec = useMemo(
      () => Math.max(0.1, timeline.reduce((acc, b) => acc + b.durationSec, 0)),
      [timeline]
    );
    const totalSecRef = useRef<number>(totalTimelineSec);
    totalSecRef.current = totalTimelineSec;

    const rebuildPartGeometry = () => {
      const grp = partLayersGroupRef.current;
      const exp = experimentRef.current;
      if (!grp) return;

      while (grp.children.length > 0) {
        const child = grp.children[0];
        child.traverse((obj) => {
          if (obj instanceof THREE.Mesh) obj.geometry.dispose();
        });
        grp.remove(child);
      }
      partLayerObjsRef.current = [];
      customStlSurfaceRef.current = null;
      if (!exp || exp.layers.length === 0) return;

      const modScale =
        hardwareRef.current.buildModule === "50x50x80"
          ? 0.68
          : hardwareRef.current.buildModule === "70x70x80"
            ? 0.84
            : 1.0;
      const buildSpanM = 0.165 * modScale;
      const aspectH = exp.part.height_mm / Math.max(exp.part.footprint_x_mm, exp.part.footprint_y_mm, 1);
      const totalH = Math.max(0.024, Math.min(0.082, buildSpanM * 0.72 * aspectH));
      partTotalHeightRef.current = totalH;
      const sliceH = totalH / exp.layers.length;

      const sinteredMat = new THREE.MeshStandardMaterial({
        color: 0xc5cdd8,
        roughness: 0.36,
        metalness: 0.85,
      });

      for (const layer of exp.layers) {
        const holder = new THREE.Group();
        const meshes = buildLayerSliceMeshes(
          layer,
          exp.part.id,
          exp.part.plate_size_mm,
          buildSpanM,
          sliceH * 1.02,
          sinteredMat
        );
        meshes.forEach((m) => holder.add(m));
        holder.position.y = layer.layer_index * sliceH;
        holder.visible = false;
        grp.add(holder);
        partLayerObjsRef.current.push(holder);
      }

      // When inspecting a custom uploaded STL, also build its crisp 3D CAD surface mesh
      // with downskin overhang faces (<45 deg) highlighted in caution orange!
      const stlData = customStlMeshRef.current;
      if (exp.part.id === "custom_stl" && stlData && stlData.positions_mm.length >= 9) {
        const triCount = Math.floor(stlData.positions_mm.length / 9);
        const posArr = new Float32Array(triCount * 9);
        const colArr = new Float32Array(triCount * 9);
        const xyScale = buildSpanM / Math.max(exp.part.plate_size_mm, 1e-3);
        const zScale = totalH / Math.max(stlData.summary.height_mm, 1e-3);

        for (let t = 0; t < triCount; t++) {
          const isOvh = stlData.overhang_flags[t] === 1;
          const cr = isOvh ? 0.96 : 0.78;
          const cg = isOvh ? 0.46 : 0.82;
          const cb = isOvh ? 0.12 : 0.87;
          for (let v = 0; v < 3; v++) {
            const idx = t * 9 + v * 3;
            const xMm = stlData.positions_mm[idx];
            const yMm = stlData.positions_mm[idx + 1];
            const zMm = stlData.positions_mm[idx + 2];
            // Map CAD (X, Y, Z_up) -> Three.js (X, Y_up, -Z) matching ExtrudeGeometry.rotateX(-PI/2)
            posArr[idx] = xMm * xyScale;
            posArr[idx + 1] = zMm * zScale;
            posArr[idx + 2] = -yMm * xyScale;
            colArr[idx] = cr;
            colArr[idx + 1] = cg;
            colArr[idx + 2] = cb;
          }
        }
        const cadGeom = new THREE.BufferGeometry();
        cadGeom.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
        cadGeom.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
        cadGeom.computeVertexNormals();
        const cadMat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.34,
          metalness: 0.78,
          side: THREE.DoubleSide,
        });
        const cadMesh = new THREE.Mesh(cadGeom, cadMat);
        cadMesh.castShadow = true;
        cadMesh.receiveShadow = true;
        cadMesh.visible = false;
        grp.add(cadMesh);
        customStlSurfaceRef.current = cadMesh;
      }
    };

    useEffect(() => {
      rebuildPartGeometry();
      bedResetFnRef.current?.();
      progressRef.current = 0;
      if (stageRef.current !== "E_STOP") onStageChange("IDLE");
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [experiment, customStlMesh, hardware.buildModule]);

    useEffect(() => {
      if (showAnsysField && ansysTopField) {
        paintAnsysFieldFnRef.current?.(
          ansysTopField,
          liquidusTempK,
          config.process.preheat_temp_k
        );
      } else if (!showAnsysField) {
        bedResetFnRef.current?.();
      }
    }, [showAnsysField, ansysTopField, liquidusTempK, config.process.preheat_temp_k]);

    useEffect(() => {
      if (hmiCanvasRef.current && hmiTextureRef.current) {
        drawTelemetryCanvas(hmiCanvasRef.current, config, experiment, metrics, stage, 1);
        hmiTextureRef.current.needsUpdate = true;
      }
    }, [config, experiment, metrics, stage]);

    useEffect(() => {
      let active = true;
      const checkXR = async () => {
        const navXR = (navigator as Navigator & { xr?: XRSystem }).xr;
        if (!navXR) {
          onXRSupportChange({ ...xrSupportRef.current });
          return;
        }
        try {
          const [vr, ar] = await Promise.all([
            navXR.isSessionSupported("immersive-vr").catch(() => false),
            navXR.isSessionSupported("immersive-ar").catch(() => false),
          ]);
          if (!active) return;
          xrSupportRef.current = { ...xrSupportRef.current, vrSupported: vr, arSupported: ar };
          onXRSupportChange({ ...xrSupportRef.current });
        } catch {
          // ignore
        }
      };
      void checkXR();
      return () => {
        active = false;
      };
    }, [onXRSupportChange]);

    useImperativeHandle(
      ref,
      () => ({
        setCameraPreset: (preset: CameraPresetId) => {
          camGoalPosRef.current.set(...CAMERA_PRESETS[preset].pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS[preset].target);
          camTransitionRef.current = true;
        },
        startExperiment: () => {
          if (stageRef.current === "E_STOP") return;
          if (progressRef.current >= 0.99) {
            progressRef.current = 0;
            bedResetFnRef.current?.();
          }
          onHardwareChange({ doorOpen: false, drawerPulled: false, doorLocked: true });
          onStageChange("PURGE");
        },
        pauseExperiment: () => {
          const st = stageRef.current;
          if (
            st === "PURGE" ||
            st === "PREHEAT" ||
            st === "BUILD" ||
            st === "COOLDOWN" ||
            st === "DEPOWDER"
          ) {
            onStageChange("PAUSED");
          }
        },
        resetExperiment: () => {
          progressRef.current = 0;
          bedResetFnRef.current?.();
          onHardwareChange({ drawerPulled: false, doorOpen: false, doorLocked: true });
          if (stageRef.current !== "E_STOP") onStageChange("IDLE");
        },
        jumpToStage: (targetStage) => {
          if (stageRef.current === "E_STOP") return;
          let acc = 0;
          for (const b of timelineRef.current) {
            if (b.stage === targetStage) {
              progressRef.current = Math.min(0.995, (acc + 0.05) / totalSecRef.current);
              onStageChange(targetStage);
              if (targetStage === "DEPOWDER") {
                camGoalPosRef.current.set(...CAMERA_PRESETS.part.pos);
                camGoalTargetRef.current.set(...CAMERA_PRESETS.part.target);
                camTransitionRef.current = true;
              } else if (targetStage === "BUILD") {
                bedResetFnRef.current?.();
                onHardwareChange({ drawerPulled: false, doorOpen: false, doorLocked: true });
                camGoalPosRef.current.set(...CAMERA_PRESETS.chamber.pos);
                camGoalTargetRef.current.set(...CAMERA_PRESETS.chamber.target);
                camTransitionRef.current = true;
              }
              return;
            }
            acc += b.durationSec;
          }
        },
        jumpToLayer: (layerIndex: number) => {
          if (stageRef.current === "E_STOP") return;
          let acc = 0;
          for (const b of timelineRef.current) {
            if (b.substep === "expose" && b.layerIndex === layerIndex) {
              bedResetFnRef.current?.();
              progressRef.current = Math.min(0.995, (acc + 0.02) / totalSecRef.current);
              onHardwareChange({ drawerPulled: false, doorOpen: false, doorLocked: true });
              onStageChange("BUILD");
              camGoalPosRef.current.set(...CAMERA_PRESETS.meltpool.pos);
              camGoalTargetRef.current.set(...CAMERA_PRESETS.meltpool.target);
              camTransitionRef.current = true;
              return;
            }
            acc += b.durationSec;
          }
        },
        enterXR: async (mode: "immersive-vr" | "immersive-ar") => {
          const navXR = (navigator as Navigator & { xr?: XRSystem }).xr;
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          const xrRig = xrRigRef.current;
          if (!navXR || !renderer || !scene || !xrRig) return;
          if (xrSessionRef.current) await xrSessionRef.current.end();

          const session = await navXR.requestSession(mode, {
            optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking", "hit-test"],
          });
          xrSessionRef.current = session;
          // Stand in front of the Mlab 200R inside the laboratory at 1:1 scale
          xrRig.position.set(0.0, 0.0, 1.45);
          xrRig.rotation.set(0, 0, 0);

          if (mode === "immersive-ar") {
            scene.background = null;
            scene.fog = null;
            renderer.setClearAlpha(0);
            if (labRoomGroupRef.current) labRoomGroupRef.current.visible = false;
          } else {
            scene.background = new THREE.Color(0xedf0f4);
            renderer.setClearAlpha(1);
            if (labRoomGroupRef.current) labRoomGroupRef.current.visible = true;
          }
          if (xrPanelRef.current) xrPanelRef.current.visible = true;

          await renderer.xr.setSession(session);
          xrSupportRef.current = { ...xrSupportRef.current, inXR: true, xrMode: mode };
          onXRSupportChange({ ...xrSupportRef.current });

          session.addEventListener("end", () => {
            xrSessionRef.current = null;
            xrRig.position.set(0, 0, 0);
            xrRig.rotation.set(0, 0, 0);
            scene.background = new THREE.Color(0xedf0f4);
            scene.fog = new THREE.Fog(0xedf0f4, 8.5, 20.0);
            renderer.setClearAlpha(1);
            if (labRoomGroupRef.current) {
              labRoomGroupRef.current.visible = hardwareRef.current.showLabRoom;
            }
            if (xrPanelRef.current) xrPanelRef.current.visible = false;
            xrSupportRef.current = { ...xrSupportRef.current, inXR: false, xrMode: null };
            onXRSupportChange({ ...xrSupportRef.current });
          });
        },
        exitXR: async () => {
          if (xrSessionRef.current) await xrSessionRef.current.end();
        },
      }),
      [onHardwareChange, onStageChange, onXRSupportChange]
    );

    // =========================================================================
    // MAIN THREE.JS + WEBXR LPBF LABORATORY SCENE
    // =========================================================================
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xf2f4f8);
      scene.fog = new THREE.Fog(0xf2f4f8, 10.5, 26.0);
      sceneRef.current = scene;

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(container.clientWidth, container.clientHeight);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType("local-floor");
      rendererRef.current = renderer;
      container.appendChild(renderer.domElement);

      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      const envRT = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
      roomEnv.dispose();
      pmrem.dispose();

      // XR Rig holds camera & controllers so VR thumbstick locomotion works cleanly!
      const xrRig = new THREE.Group();
      scene.add(xrRig);
      xrRigRef.current = xrRig;

      const camera = new THREE.PerspectiveCamera(
        34,
        container.clientWidth / Math.max(1, container.clientHeight),
        0.03,
        45
      );
      camera.position.set(...CAMERA_PRESETS.lab.pos);
      xrRig.add(camera);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.minDistance = 0.18;
      controls.maxDistance = 8.2;
      controls.maxPolarAngle = Math.PI * 0.492;
      controls.target.set(...CAMERA_PRESETS.lab.target);
      controls.addEventListener("start", () => {
        camTransitionRef.current = false;
      });

      // Architectural Daylight Cleanroom Lighting (Bright, Sculptural, Zero Haze)
      scene.add(new THREE.HemisphereLight(0xffffff, 0xe2e8f0, 1.15));

      const keyLight = new THREE.DirectionalLight(0xfffdf8, 1.7);
      keyLight.position.set(2.8, 4.6, 3.4);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(2048, 2048);
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 16;
      keyLight.shadow.camera.left = -5.0;
      keyLight.shadow.camera.right = 5.0;
      keyLight.shadow.camera.top = 4.2;
      keyLight.shadow.camera.bottom = -2.8;
      keyLight.shadow.bias = -0.00035;
      keyLight.shadow.radius = 4.0;
      scene.add(keyLight);

      const labFill = new THREE.DirectionalLight(0xeef6ff, 0.56);
      labFill.position.set(-3.8, 3.2, 2.2);
      scene.add(labFill);

      const rimLight = new THREE.DirectionalLight(0xe0f2fe, 0.45);
      rimLight.position.set(-1.2, 3.6, -3.2);
      scene.add(rimLight);

      // Shared PBR Materials
      const matPearlGray = new THREE.MeshStandardMaterial({
        color: 0xe6e9ee,
        roughness: 0.34,
        metalness: 0.08,
      });
      const matSideTrim = new THREE.MeshStandardMaterial({
        color: 0xcbd2dc,
        roughness: 0.4,
        metalness: 0.18,
      });
      const matAnthracite = new THREE.MeshStandardMaterial({
        color: 0x202630,
        roughness: 0.42,
        metalness: 0.28,
      });
      const matMatteBlack = new THREE.MeshStandardMaterial({
        color: 0x141820,
        roughness: 0.56,
        metalness: 0.25,
      });
      const brushedTex = createBrushedMetalTexture();
      const matStainless = new THREE.MeshStandardMaterial({
        color: 0xcfd6e0,
        map: brushedTex,
        roughness: 0.24,
        metalness: 0.86,
      });
      const matChamberSteel = new THREE.MeshStandardMaterial({
        color: 0x9aa4b2,
        map: brushedTex,
        roughness: 0.32,
        metalness: 0.82,
      });
      const matRubber = new THREE.MeshStandardMaterial({
        color: 0x191d24,
        roughness: 0.88,
        metalness: 0.04,
      });
      const matLaserOrange = new THREE.MeshStandardMaterial({
        color: 0xea580c,
        roughness: 0.28,
        metalness: 0.18,
      });
      const matViewportGlass = new THREE.MeshPhysicalMaterial({
        color: 0xd9480f,
        transparent: true,
        opacity: 0.24,
        roughness: 0.05,
        metalness: 0.05,
        clearcoat: 1.0,
      });
      const matClearAcrylic = new THREE.MeshPhysicalMaterial({
        color: 0xf1f5f9,
        transparent: true,
        opacity: 0.22,
        roughness: 0.06,
        clearcoat: 0.9,
      });
      const matBrass = new THREE.MeshStandardMaterial({
        color: 0xd4a34a,
        roughness: 0.28,
        metalness: 0.85,
      });
      const matArgonGreen = new THREE.MeshStandardMaterial({
        color: 0x1e5631,
        roughness: 0.34,
        metalness: 0.25,
      });
      const matNitrogenGray = new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.36,
        metalness: 0.25,
      });
      const matLabWall = new THREE.MeshStandardMaterial({
        color: 0xf7f9fc,
        roughness: 0.84,
        metalness: 0.02,
      });
      // Architectural satin resin cleanroom floor with whisper-fine tile seam grid
      const floorCanvas = document.createElement("canvas");
      floorCanvas.width = 512;
      floorCanvas.height = 512;
      const fctx = floorCanvas.getContext("2d")!;
      fctx.fillStyle = "#e6ebf1";
      fctx.fillRect(0, 0, 512, 512);
      fctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      fctx.lineWidth = 2;
      fctx.strokeRect(1, 1, 510, 510);
      fctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
      fctx.lineWidth = 1;
      fctx.beginPath();
      fctx.moveTo(256, 0);
      fctx.lineTo(256, 512);
      fctx.moveTo(0, 256);
      fctx.lineTo(512, 256);
      fctx.stroke();
      const floorTex = new THREE.CanvasTexture(floorCanvas);
      floorTex.wrapS = THREE.RepeatWrapping;
      floorTex.wrapT = THREE.RepeatWrapping;
      floorTex.repeat.set(10, 9);
      floorTex.colorSpace = THREE.SRGBColorSpace;
      const matLabFloor = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: floorTex,
        roughness: 0.46,
        metalness: 0.06,
      });

      const nameplateTex = createNameplateTexture();
      const wallSignTex = createLabWallSignTexture();
      const furnaceTex = createFurnaceDisplayTexture();
      const plumeTex = createPlumeSpriteTexture();

      const hmiCanvas = document.createElement("canvas");
      hmiCanvas.width = 512;
      hmiCanvas.height = 320;
      drawTelemetryCanvas(
        hmiCanvas,
        configRef.current,
        experimentRef.current,
        metricsRef.current,
        stageRef.current,
        1
      );
      const hmiTex = new THREE.CanvasTexture(hmiCanvas);
      hmiTex.colorSpace = THREE.SRGBColorSpace;
      hmiCanvasRef.current = hmiCanvas;
      hmiTextureRef.current = hmiTex;

      const interactiveMeshes: THREE.Object3D[] = [];
      const tagInteractive = (obj: THREE.Object3D, id: string) => {
        obj.userData.interactive = id;
        interactiveMeshes.push(obj);
      };

      const addBeveled = (
        parent: THREE.Object3D,
        w: number,
        h: number,
        d: number,
        x: number,
        y: number,
        z: number,
        mat: THREE.Material,
        radius = 0.012,
        bevel = 0.005,
        cast = true
      ) => {
        const mesh = new THREE.Mesh(createRoundedBoxGeometry(w, h, d, radius, bevel), mat);
        mesh.position.set(x, y, z);
        mesh.castShadow = cast;
        mesh.receiveShadow = true;
        parent.add(mesh);
        return mesh;
      };

      const addBox = (
        parent: THREE.Object3D,
        w: number,
        h: number,
        d: number,
        x: number,
        y: number,
        z: number,
        mat: THREE.Material,
        cast = true
      ) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        mesh.position.set(x, y, z);
        mesh.castShadow = cast;
        mesh.receiveShadow = true;
        parent.add(mesh);
        return mesh;
      };

      // =========================================================================
      // 1. GRAND ARCHITECTURAL CLEANROOM ADDITIVE MANUFACTURING HALL
      // =========================================================================
      const labRoomGroup = new THREE.Group();
      labRoomGroup.visible = hardwareRef.current.showLabRoom;
      scene.add(labRoomGroup);
      labRoomGroupRef.current = labRoomGroup;

      // Expansive satin-resin architectural laboratory floor
      const labFloor = new THREE.Mesh(new THREE.PlaneGeometry(16.0, 14.0), matLabFloor);
      labFloor.rotation.x = -Math.PI / 2;
      labFloor.position.set(0.3, 0, 2.0);
      labFloor.receiveShadow = true;
      labRoomGroup.add(labFloor);

      // Subtle architectural workcell equipment pad framing Mlab 200R + Glove Box
      const matWorkcellPad = new THREE.MeshStandardMaterial({
        color: 0xdbe2ec,
        roughness: 0.55,
        metalness: 0.08,
      });
      addBox(labRoomGroup, 3.05, 0.004, 2.35, 0.34, 0.002, 0.02, matWorkcellPad, false);

      // Razor-fine understated architectural perimeter line
      const lineMat = new THREE.MeshBasicMaterial({
        color: 0xea580c,
        transparent: true,
        opacity: 0.36,
      });
      addBox(labRoomGroup, 3.08, 0.002, 0.014, 0.34, 0.0045, 1.2, lineMat, false);
      addBox(labRoomGroup, 0.014, 0.002, 2.38, -1.195, 0.0045, 0.02, lineMat, false);
      addBox(labRoomGroup, 0.014, 0.002, 2.38, 1.875, 0.0045, 0.02, lineMat, false);

      // Tall Gallery Cleanroom Walls (4.5 m ceiling height for grand architectural feel!)
      const backWall = new THREE.Mesh(new THREE.PlaneGeometry(15.0, 4.6), matLabWall);
      backWall.position.set(0.3, 2.3, -2.15);
      backWall.receiveShadow = true;
      labRoomGroup.add(backWall);

      const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(12.5, 4.6), matLabWall);
      leftWall.rotation.y = Math.PI / 2;
      leftWall.position.set(-5.2, 2.3, 2.6);
      leftWall.receiveShadow = true;
      labRoomGroup.add(leftWall);

      const rightWall = new THREE.Mesh(new THREE.PlaneGeometry(12.5, 4.6), matLabWall);
      rightWall.rotation.y = -Math.PI / 2;
      rightWall.position.set(5.8, 2.3, 2.6);
      rightWall.receiveShadow = true;
      labRoomGroup.add(rightWall);

      // Architectural panel seams, sleek brushed-aluminum skirting, and clerestory glass band
      const seamMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
      for (let wx = -4.2; wx <= 4.8; wx += 1.5) {
        addBox(labRoomGroup, 0.008, 4.5, 0.008, wx, 2.25, -2.142, seamMat, false);
      }
      const matSkirting = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.38,
        metalness: 0.45,
      });
      addBox(labRoomGroup, 15.0, 0.065, 0.018, 0.3, 0.0325, -2.14, matSkirting, false);
      addBox(labRoomGroup, 0.018, 0.065, 12.5, -5.19, 0.0325, 2.6, matSkirting, false);
      addBox(labRoomGroup, 0.018, 0.065, 12.5, 5.79, 0.0325, 2.6, matSkirting, false);

      // Panoramic Architectural Clerestory Daylight Transom across upper back wall
      const matClerestoryGlow = new THREE.MeshStandardMaterial({
        color: 0xe0f2fe,
        emissive: 0xf0f9ff,
        emissiveIntensity: 0.85,
        roughness: 0.15,
      });
      addBox(labRoomGroup, 9.6, 0.92, 0.025, 0.3, 3.42, -2.135, matClerestoryGlow, false);
      addBox(labRoomGroup, 9.68, 0.03, 0.04, 0.3, 2.96, -2.125, matSideTrim, false);
      addBox(labRoomGroup, 9.68, 0.03, 0.04, 0.3, 3.88, -2.125, matSideTrim, false);
      for (const mx of [-4.5, -2.1, 0.3, 2.7, 5.1]) {
        addBox(labRoomGroup, 0.028, 0.95, 0.04, mx, 3.42, -2.125, matSideTrim, false);
      }

      // Grand Overhead Architectural Linear Skylight Coffers (y = 4.42 m)
      const trofferMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: 1.5,
      });
      for (const tx of [-2.2, 0.3, 2.8]) {
        addBox(labRoomGroup, 0.36, 0.04, 2.8, tx, 4.44, 0.2, matSideTrim, false);
        addBox(labRoomGroup, 0.28, 0.012, 2.68, tx, 4.415, 0.2, trofferMat, false);
      }

      // Wall-Mounted LPBF Lab Safety & O2 Monitor Sign (Back Wall, right of Mlab)
      const wallSign = new THREE.Mesh(
        new THREE.PlaneGeometry(0.92, 0.46),
        new THREE.MeshStandardMaterial({ map: wallSignTex, roughness: 0.35 })
      );
      wallSign.position.set(1.22, 1.98, -2.135);
      labRoomGroup.add(wallSign);

      // --- LAB PERIPHERAL 1: Inert Gas Cylinder Rack (Argon 5.0 + Nitrogen) ---
      const gasRack = new THREE.Group();
      gasRack.position.set(-1.95, 0, -1.78);
      labRoomGroup.add(gasRack);

      // Wall steel retention bracket & base plate
      addBox(gasRack, 0.78, 0.03, 0.42, 0, 0.015, 0, matAnthracite);
      addBox(gasRack, 0.78, 0.06, 0.04, 0, 0.92, -0.26, matAnthracite);
      addBox(gasRack, 0.78, 0.025, 0.02, 0, 0.92, 0.14, matLaserOrange); // safety retention strap

      const addGasCylinder = (cx: number, bodyMat: THREE.Material) => {
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 1.24, 24), bodyMat);
        cyl.position.set(cx, 0.64, -0.02);
        cyl.castShadow = true;
        cyl.receiveShadow = true;
        tagInteractive(cyl, "gas_rack");
        gasRack.add(cyl);

        const dome = new THREE.Mesh(
          new THREE.SphereGeometry(0.115, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2),
          bodyMat
        );
        dome.position.set(cx, 1.26, -0.02);
        gasRack.add(dome);

        // Brass valve + dual pressure regulator gauges
        const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.1, 16), matBrass);
        valve.position.set(cx, 1.4, -0.02);
        gasRack.add(valve);

        const regBody = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.06, 16), matBrass);
        regBody.rotation.z = Math.PI / 2;
        regBody.position.set(cx + 0.05, 1.42, 0.02);
        gasRack.add(regBody);

        const gauge = new THREE.Mesh(
          new THREE.CylinderGeometry(0.032, 0.032, 0.018, 20),
          new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.2 })
        );
        gauge.rotation.x = Math.PI / 2;
        gauge.position.set(cx + 0.06, 1.46, 0.04);
        gasRack.add(gauge);
      };
      addGasCylinder(-0.18, matArgonGreen); // Argon 5.0
      addGasCylinder(0.18, matNitrogenGray); // Nitrogen 5.0

      // Braided stainless inert gas supply line running from Argon regulator -> back of Mlab 200R
      const gasCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-2.06, 1.42, -1.46),
        new THREE.Vector3(-1.55, 1.56, -1.68),
        new THREE.Vector3(-0.65, 1.56, -1.68),
        new THREE.Vector3(-0.22, 1.22, -0.96),
      ]);
      const gasPipe = new THREE.Mesh(
        new THREE.TubeGeometry(gasCurve, 28, 0.012, 10, false),
        matStainless
      );
      labRoomGroup.add(gasPipe);

      // Animated Argon Gas-Flow Tracer Pulses gliding along supply line -> Mlab 200R!
      const gasPipePulseMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
      });
      const gasPipePulses: THREE.Mesh[] = [];
      for (let i = 0; i < 8; i++) {
        const bead = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 10), gasPipePulseMat);
        labRoomGroup.add(bead);
        gasPipePulses.push(bead);
      }

      // --- LAB PERIPHERAL 2: ATEX Wet-Separator Powder Vacuum & Ultrasonic Sieve ---
      const vacGroup = new THREE.Group();
      vacGroup.position.set(-1.12, 0, -0.06);
      labRoomGroup.add(vacGroup);

      // Heavy rolling base + stainless wet-separator drum (essential for reactive Ti-6Al-4V!)
      const vacBase = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.25, 0.06, 24),
        matAnthracite
      );
      vacBase.position.y = 0.06;
      vacGroup.add(vacBase);

      const vacDrum = new THREE.Mesh(
        new THREE.CylinderGeometry(0.21, 0.21, 0.56, 28),
        matStainless
      );
      vacDrum.position.y = 0.37;
      vacDrum.castShadow = true;
      vacDrum.receiveShadow = true;
      tagInteractive(vacDrum, "vacuum");
      vacGroup.add(vacDrum);

      const vacHead = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.22, 0.24, 24),
        matAnthracite
      );
      vacHead.position.y = 0.76;
      vacHead.castShadow = true;
      tagInteractive(vacHead, "vacuum");
      vacGroup.add(vacHead);

      // ATEX orange band + push handle
      const vacBand = new THREE.Mesh(
        new THREE.CylinderGeometry(0.214, 0.214, 0.04, 28),
        matLaserOrange
      );
      vacBand.position.y = 0.62;
      vacGroup.add(vacBand);

      // Coiled flexible black anti-static suction hose
      const hoseCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.18, 0.52, 0.08),
        new THREE.Vector3(0.32, 0.42, 0.24),
        new THREE.Vector3(0.26, 0.22, 0.26),
        new THREE.Vector3(0.06, 0.26, 0.24),
      ]);
      const hoseMesh = new THREE.Mesh(
        new THREE.TubeGeometry(hoseCurve, 24, 0.022, 10, false),
        matRubber
      );
      vacGroup.add(hoseMesh);

      // Animated ATEX Vacuum operational LED + suction airflow pulses along hose
      const vacLedMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x10b981,
        emissiveIntensity: 1.2,
      });
      const vacLed = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 12), vacLedMat);
      vacLed.position.set(0, 0.84, 0.19);
      vacGroup.add(vacLed);

      const vacPulseMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.0,
      });
      const vacPulses: THREE.Mesh[] = [];
      for (let i = 0; i < 5; i++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.004, 8, 18), vacPulseMat);
        vacGroup.add(ring);
        vacPulses.push(ring);
      }

      // --- LAB PERIPHERAL 3: Post-Processing & Metrology Workbench (Right Side) ---
      const benchGroup = new THREE.Group();
      benchGroup.position.set(2.45, 0, -0.78);
      benchGroup.rotation.y = -0.22;
      labRoomGroup.add(benchGroup);

      // Brushed stainless workbench tabletop + 4 steel legs + lower shelf
      addBeveled(benchGroup, 1.56, 0.045, 0.78, 0, 0.88, 0, matStainless, 0.01, 0.004);
      addBox(benchGroup, 1.46, 0.025, 0.68, 0, 0.22, 0, matSideTrim);
      for (const lx of [-0.72, 0.72]) {
        for (const lz of [-0.33, 0.33]) {
          addBox(benchGroup, 0.045, 0.86, 0.045, lx, 0.43, lz, matAnthracite);
        }
      }

      // Compact Lab Stress-Relief Furnace (Nabertherm-style, left side of bench)
      const furnaceBody = addBeveled(
        benchGroup,
        0.52,
        0.54,
        0.48,
        -0.44,
        1.17,
        -0.06,
        matPearlGray,
        0.016,
        0.005
      );
      tagInteractive(furnaceBody, "furnace");
      addBeveled(benchGroup, 0.44, 0.34, 0.04, -0.44, 1.24, 0.19, matAnthracite, 0.01, 0.003);
      addBox(benchGroup, 0.022, 0.16, 0.03, -0.25, 1.24, 0.22, matStainless);

      // Animated 650 °C Furnace Viewing Slit & Glowing Heating-Element Ember Window!
      const furnaceGlowMat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0xff6a00,
        emissiveIntensity: 1.4,
        roughness: 0.2,
      });
      const furnaceWindow = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.055), furnaceGlowMat);
      furnaceWindow.position.set(-0.44, 1.27, 0.214);
      benchGroup.add(furnaceWindow);
      const furnaceHeatLight = new THREE.PointLight(0xff6b1a, 0.55, 0.9, 2.0);
      furnaceHeatLight.position.set(-0.44, 1.26, 0.28);
      benchGroup.add(furnaceHeatLight);

      const furnaceDisplay = new THREE.Mesh(
        new THREE.PlaneGeometry(0.16, 0.08),
        new THREE.MeshStandardMaterial({
          map: furnaceTex,
          emissiveMap: furnaceTex,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: 0.6,
        })
      );
      furnaceDisplay.position.set(-0.44, 0.99, 0.185);
      benchGroup.add(furnaceDisplay);

      // Sealed Metal Powder Canisters (CL 41TI ELI, CL 20ES, CL 31AL) on right side of bench
      const canisterColors = [0xea580c, 0x0284c7, 0x475569];
      canisterColors.forEach((col, i) => {
        const bx = 0.22 + i * 0.19;
        const bottle = new THREE.Mesh(
          new THREE.CylinderGeometry(0.062, 0.062, 0.24, 20),
          matPearlGray
        );
        bottle.position.set(bx, 1.02, -0.14);
        bottle.castShadow = true;
        tagInteractive(bottle, "canisters");
        benchGroup.add(bottle);

        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(0.045, 0.048, 0.038, 18),
          new THREE.MeshStandardMaterial({ color: col, roughness: 0.35 })
        );
        cap.position.set(bx, 1.155, -0.14);
        benchGroup.add(cap);
      });

      // Inspection Mat & Finished Reference Coupon on front of bench
      addBox(benchGroup, 0.46, 0.005, 0.28, 0.34, 0.905, 0.16, matAnthracite, false);
      addBox(benchGroup, 0.055, 0.045, 0.055, 0.26, 0.93, 0.16, matStainless);

      // =========================================================================
      // 2. CONCEPT LASER MLAB 200R PRINTER (Hero Centerpiece at x = 0, z = 0)
      // =========================================================================
      const mlabGroup = new THREE.Group();
      scene.add(mlabGroup);

      for (const fx of [-0.34, 0.34]) {
        for (const fz of [-0.86, 0.34]) {
          const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.036, 0.036, 20), matRubber);
          foot.position.set(fx, 0.018, fz);
          foot.castShadow = true;
          mlabGroup.add(foot);
        }
      }
      addBeveled(mlabGroup, 0.78, 0.06, 1.32, 0, 0.06, -0.26, matMatteBlack, 0.01, 0.004);
      addBeveled(mlabGroup, 0.82, 1.74, 0.96, 0, 0.96, -0.49, matPearlGray, 0.022, 0.008);
      addBeveled(mlabGroup, 0.09, 1.74, 0.48, -0.365, 0.96, 0.2, matPearlGray, 0.018, 0.007);
      addBeveled(mlabGroup, 0.09, 1.74, 0.48, 0.365, 0.96, 0.2, matPearlGray, 0.018, 0.007);
      addBeveled(mlabGroup, 0.824, 0.044, 1.4, 0, 1.83, -0.26, matAnthracite, 0.018, 0.006);

      addBox(mlabGroup, 0.006, 1.7, 0.012, -0.412, 0.96, -0.02, matSideTrim, false);
      addBox(mlabGroup, 0.006, 1.7, 0.012, 0.412, 0.96, -0.02, matSideTrim, false);
      for (let i = 0; i < 6; i++) {
        addBox(mlabGroup, 0.006, 0.012, 0.3, -0.413, 0.24 + i * 0.038, -0.36, matAnthracite, false);
        addBox(mlabGroup, 0.006, 0.012, 0.3, 0.413, 0.24 + i * 0.038, -0.36, matAnthracite, false);
      }

      // Optics Crown + Concept Laser Mlab 200R Nameplate (supports X-ray Optics Cutaway!)
      const matCrownCutaway = matAnthracite.clone();
      matCrownCutaway.transparent = true;
      matCrownCutaway.opacity = 1.0;
      const opticsCrownMesh = addBeveled(
        mlabGroup,
        0.645,
        0.27,
        0.45,
        0,
        1.675,
        0.21,
        matCrownCutaway,
        0.012,
        0.005
      );
      const matNameplate = new THREE.MeshStandardMaterial({
        map: nameplateTex,
        roughness: 0.28,
        metalness: 0.15,
        transparent: true,
        opacity: 1.0,
      });
      const nameplate = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.14), matNameplate);
      nameplate.position.set(0, 1.69, 0.438);
      mlabGroup.add(nameplate);

      // Flush Front HMI & Physical E-STOP
      const matBezelCutaway = matMatteBlack.clone();
      matBezelCutaway.transparent = true;
      matBezelCutaway.opacity = 1.0;
      addBeveled(mlabGroup, 0.645, 0.21, 0.44, 0, 1.435, 0.205, matBezelCutaway, 0.01, 0.004);

      // =========================================================================
      // INTERNAL 200 W Yb-FIBER LASER + XY GALVO MIRROR OPTICAL TRAIN (CUTAWAY)
      // =========================================================================
      const opticsTrainGroup = new THREE.Group();
      opticsTrainGroup.visible = false;
      mlabGroup.add(opticsTrainGroup);

      // 200 W CW Yb-Fiber Laser Module & Yellow Armored Delivery Fiber (1070 nm)
      addBox(opticsTrainGroup, 0.2, 0.11, 0.16, -0.2, 1.66, 0.1, matStainless, false);
      const fiberCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.2, 1.66, 0.18),
        new THREE.Vector3(-0.15, 1.68, 0.26),
        new THREE.Vector3(-0.1, 1.65, 0.22),
      ]);
      const fiberCable = new THREE.Mesh(
        new THREE.TubeGeometry(fiberCurve, 18, 0.007, 10, false),
        new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.35, metalness: 0.1 })
      );
      opticsTrainGroup.add(fiberCable);

      // Animated Photon Energy Pulses racing along the 1070 nm Yb-fiber cable!
      const fiberPulseMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      const fiberPulses: THREE.Mesh[] = [];
      for (let i = 0; i < 4; i++) {
        const p = new THREE.Mesh(new THREE.SphereGeometry(0.01, 10, 10), fiberPulseMat);
        opticsTrainGroup.add(p);
        fiberPulses.push(p);
      }

      // Beam Collimator & Expander Cylinder
      const collimator = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.024, 0.11, 20),
        matAnthracite
      );
      collimator.rotation.z = Math.PI / 2;
      collimator.position.set(-0.075, 1.65, 0.22);
      opticsTrainGroup.add(collimator);

      const matMirror = new THREE.MeshStandardMaterial({
        color: 0xe0f2fe,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.35,
        metalness: 0.96,
        roughness: 0.05,
      });

      // X-Galvo Servo + Rotating Mirror
      const xGalvoMotor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.016, 0.016, 0.06, 16),
        matStainless
      );
      xGalvoMotor.rotation.x = Math.PI / 2;
      xGalvoMotor.position.set(0.03, 1.65, 0.16);
      opticsTrainGroup.add(xGalvoMotor);

      const xGalvoMirror = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.036, 0.004), matMirror);
      xGalvoMirror.position.set(0.03, 1.65, 0.22);
      xGalvoMirror.rotation.set(0, -Math.PI / 4, Math.PI / 4);
      opticsTrainGroup.add(xGalvoMirror);

      // Y-Galvo Servo + Rotating Mirror (sits directly above F-theta lens!)
      const yGalvoMotor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.016, 0.016, 0.06, 16),
        matStainless
      );
      yGalvoMotor.rotation.z = Math.PI / 2;
      yGalvoMotor.position.set(0.07, 1.54, 0.22);
      opticsTrainGroup.add(yGalvoMotor);

      const yGalvoMirror = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.036, 0.004), matMirror);
      yGalvoMirror.position.set(0.0, 1.54, 0.22);
      yGalvoMirror.rotation.set(Math.PI / 4, 0, 0);
      opticsTrainGroup.add(yGalvoMirror);

      // Internal Collimated Laser Beam Segments (Collimator -> X-Galvo -> Y-Galvo -> F-Theta)
      const matInternalBeam = new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const internalBeam1 = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0045, 0.0045, 1, 10),
        matInternalBeam
      );
      const internalBeam2 = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0045, 0.0045, 1, 10),
        matInternalBeam
      );
      const internalBeam3 = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0045, 0.007, 1, 10),
        matInternalBeam
      );
      opticsTrainGroup.add(internalBeam1, internalBeam2, internalBeam3);
      const ptCollimatorOut = new THREE.Vector3(-0.02, 1.65, 0.22);
      const ptXGalvo = new THREE.Vector3(0.03, 1.65, 0.22);
      const ptYGalvo = new THREE.Vector3(0.0, 1.54, 0.22);
      const ptFThetaIn = new THREE.Vector3(0.0, 1.26, 0.22);
      void opticsCrownMesh;
      const hmiScreen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.32, 0.175),
        new THREE.MeshStandardMaterial({
          map: hmiTex,
          emissiveMap: hmiTex,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: 0.52,
          roughness: 0.14,
        })
      );
      hmiScreen.position.set(-0.1, 1.435, 0.428);
      tagInteractive(hmiScreen, "hmi");
      mlabGroup.add(hmiScreen);

      const estopCollar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.025, 0.027, 0.012, 24),
        new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3 })
      );
      estopCollar.rotation.x = Math.PI / 2;
      estopCollar.position.set(0.21, 1.44, 0.431);
      mlabGroup.add(estopCollar);

      const estopCap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.021, 0.018, 0.024, 24),
        new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.22 })
      );
      estopCap.rotation.x = Math.PI / 2;
      estopCap.position.set(0.21, 1.44, 0.446);
      tagInteractive(estopCap, "estop");
      mlabGroup.add(estopCap);

      const keyCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.014, 16), matStainless);
      keyCyl.rotation.x = Math.PI / 2;
      keyCyl.position.set(0.115, 1.44, 0.432);
      mlabGroup.add(keyCyl);

      // Lower Service Doors
      addBeveled(mlabGroup, 0.315, 0.46, 0.42, -0.16, 0.325, 0.2, matPearlGray, 0.01, 0.004);
      addBeveled(mlabGroup, 0.315, 0.46, 0.42, 0.16, 0.325, 0.2, matPearlGray, 0.01, 0.004);
      addBox(mlabGroup, 0.012, 0.055, 0.012, -0.026, 0.45, 0.414, matStainless);
      addBox(mlabGroup, 0.012, 0.055, 0.012, 0.026, 0.45, 0.414, matStainless);

      // 3-Color Status Signal Beacon
      const beaconPole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.007, 0.009, 0.075, 14),
        matStainless
      );
      beaconPole.position.set(-0.33, 1.88, 0.32);
      mlabGroup.add(beaconPole);

      const beaconMatGreen = new THREE.MeshStandardMaterial({
        color: 0x059669,
        emissive: 0x10b981,
        emissiveIntensity: 1.0,
        roughness: 0.2,
      });
      const beaconMatAmber = new THREE.MeshStandardMaterial({
        color: 0xb45309,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.06,
        roughness: 0.2,
      });
      const beaconMatRed = new THREE.MeshStandardMaterial({
        color: 0x991b1b,
        emissive: 0xef4444,
        emissiveIntensity: 0.05,
        roughness: 0.2,
      });
      const segG = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 20), beaconMatGreen);
      segG.position.set(-0.33, 1.935, 0.32);
      const segA = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 20), beaconMatAmber);
      segA.position.set(-0.33, 1.975, 0.32);
      const segR = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 20), beaconMatRed);
      segR.position.set(-0.33, 2.015, 0.32);
      const segCap = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.01, 20), matAnthracite);
      segCap.position.set(-0.33, 2.04, 0.32);
      mlabGroup.add(segG, segA, segR, segCap);

      // Process Chamber Interior
      addBox(mlabGroup, 0.64, 0.46, 0.02, 0, 1.09, -0.01, matChamberSteel, false);
      addBox(mlabGroup, 0.64, 0.02, 0.44, 0, 1.32, 0.2, matChamberSteel, false);
      addBox(mlabGroup, 0.018, 0.46, 0.44, -0.315, 1.09, 0.2, matChamberSteel, false);
      addBox(mlabGroup, 0.018, 0.46, 0.44, 0.315, 1.09, 0.2, matChamberSteel, false);
      addBox(mlabGroup, 0.026, 0.095, 0.25, 0.296, 0.99, 0.21, matAnthracite);
      addBox(mlabGroup, 0.026, 0.095, 0.25, -0.296, 0.99, 0.21, matAnthracite);

      const opticsHead = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.042, 0.064, 28),
        matAnthracite
      );
      opticsHead.position.set(0, 1.28, 0.22);
      mlabGroup.add(opticsHead);

      const fThetaLens = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.032, 0.008, 24),
        new THREE.MeshPhysicalMaterial({
          color: 0x38bdf8,
          emissive: 0x0284c7,
          emissiveIntensity: 0.35,
          roughness: 0.05,
        })
      );
      fThetaLens.position.set(0, 1.246, 0.22);
      mlabGroup.add(fThetaLens);

      const ledBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.01, 0.02),
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.5 })
      );
      ledBar.position.set(0, 1.306, 0.36);
      mlabGroup.add(ledBar);

      const chamberLight = new THREE.PointLight(0xffffff, 2.3, 1.4, 1.5);
      chamberLight.position.set(0, 1.25, 0.28);
      mlabGroup.add(chamberLight);

      // Laminar Inert Gas Flow Streamlines (horizontal velocity streaks across chamber!)
      const gasCount = 44;
      const gasHeads = Array.from({ length: gasCount }, () => ({
        x: (Math.random() - 0.5) * 0.56,
        y: 0.91 + Math.random() * 0.2,
        z: 0.06 + Math.random() * 0.3,
        len: 0.032 + Math.random() * 0.036,
      }));
      const gasPos = new Float32Array(gasCount * 6);
      const gasGeom = new THREE.BufferGeometry();
      gasGeom.setAttribute("position", new THREE.BufferAttribute(gasPos, 3));
      const gasMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      mlabGroup.add(new THREE.LineSegments(gasGeom, gasMat));

      // Animated 3D Powder Cascade Particles (Recoater sweep dust + Depowdering falling grains!)
      const cascadeCount = 80;
      const cascadeData = Array.from({ length: cascadeCount }, () => ({
        x: 0,
        y: -10,
        z: 0.22,
        vx: 0,
        vy: 0,
        vz: 0,
      }));
      const cascadePos = new Float32Array(cascadeCount * 3);
      const cascadeGeom = new THREE.BufferGeometry();
      cascadeGeom.setAttribute("position", new THREE.BufferAttribute(cascadePos, 3));
      const cascadeMat = new THREE.PointsMaterial({
        color: 0x94a3b8,
        size: 0.0042,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const cascadePoints = new THREE.Points(cascadeGeom, cascadeMat);

      // =========================================================================
      // 3. REAL-TIME 1024x1024 TRIPLE-CANVAS THERMAL + 3D RELIEF POWDER BED ENGINE!
      // =========================================================================
      const bedSize = 1024;
      const freshPowderCanvas = createFreshPowderCanvas(bedSize);
      const freshBumpCanvas = createFreshPowderBumpCanvas(bedSize);

      const bedAlbedoCanvas = document.createElement("canvas");
      bedAlbedoCanvas.width = bedSize;
      bedAlbedoCanvas.height = bedSize;
      const bedAlbedoCtx = bedAlbedoCanvas.getContext("2d")!;
      bedAlbedoCtx.drawImage(freshPowderCanvas, 0, 0);

      const bedBumpCanvas = document.createElement("canvas");
      bedBumpCanvas.width = bedSize;
      bedBumpCanvas.height = bedSize;
      const bedBumpCtx = bedBumpCanvas.getContext("2d")!;
      bedBumpCtx.drawImage(freshBumpCanvas, 0, 0);

      const bedThermalCanvas = document.createElement("canvas");
      bedThermalCanvas.width = bedSize;
      bedThermalCanvas.height = bedSize;
      const bedThermalCtx = bedThermalCanvas.getContext("2d")!;
      bedThermalCtx.fillStyle = "#000000";
      bedThermalCtx.fillRect(0, 0, bedSize, bedSize);

      const bedAlbedoTex = new THREE.CanvasTexture(bedAlbedoCanvas);
      bedAlbedoTex.colorSpace = THREE.SRGBColorSpace;
      bedAlbedoTex.anisotropy = 8;

      const bedBumpTex = new THREE.CanvasTexture(bedBumpCanvas);
      bedBumpTex.anisotropy = 8;

      const bedThermalTex = new THREE.CanvasTexture(bedThermalCanvas);
      bedThermalTex.colorSpace = THREE.SRGBColorSpace;

      const resetDynamicBed = () => {
        bedAlbedoCtx.drawImage(freshPowderCanvas, 0, 0);
        bedBumpCtx.drawImage(freshBumpCanvas, 0, 0);
        bedThermalCtx.fillStyle = "#000000";
        bedThermalCtx.fillRect(0, 0, bedSize, bedSize);
        bedAlbedoTex.needsUpdate = true;
        bedBumpTex.needsUpdate = true;
        bedThermalTex.needsUpdate = true;
      };
      bedResetFnRef.current = resetDynamicBed;

      // Paint real ANSYS MAPDL 2D top-surface nodal temperature field directly onto 3D powder bed!
      const paintAnsysFieldToBed = (field: ThermalField2D, tLiq: number, tPre: number) => {
        const nx = field.axis1_um.length;
        const ny = field.axis2_um.length;
        if (nx < 2 || ny < 2) return;

        let tMax = tLiq + 200;
        for (const row of field.temperature_k) {
          for (const val of row) {
            if (val > tMax) tMax = val;
          }
        }
        const vmax = Math.min(tMax, tLiq * 2.2);
        const off = document.createElement("canvas");
        off.width = nx;
        off.height = ny;
        const offCtx = off.getContext("2d");
        if (!offCtx) return;
        const img = offCtx.createImageData(nx, ny);
        const d = img.data;

        for (let i = 0; i < nx; i++) {
          for (let j = 0; j < ny; j++) {
            const temp = field.temperature_k[i][j];
            const norm = Math.max(0, Math.min(1, (temp - tPre) / Math.max(vmax - tPre, 1)));
            const [r, g, b] = sampleInferno(norm);
            const py = ny - 1 - j;
            const idx = (py * nx + i) * 4;
            // Highlight exact liquidus melt-pool boundary in crisp white
            const nearLiq = Math.abs(temp - tLiq) < Math.max(35, (vmax - tPre) * 0.02);
            d[idx] = nearLiq ? 255 : r;
            d[idx + 1] = nearLiq ? 255 : g;
            d[idx + 2] = nearLiq ? 255 : b;
            d[idx + 3] = 255;
          }
        }
        offCtx.putImageData(img, 0, 0);

        bedAlbedoCtx.imageSmoothingEnabled = true;
        bedAlbedoCtx.drawImage(off, 0, 0, bedSize, bedSize);
        bedThermalCtx.imageSmoothingEnabled = true;
        bedThermalCtx.drawImage(off, 0, 0, bedSize, bedSize);
        bedAlbedoTex.needsUpdate = true;
        bedThermalTex.needsUpdate = true;
      };
      paintAnsysFieldFnRef.current = paintAnsysFieldToBed;

      // Patented Pull-Out Build Module Drawer
      const drawerGroup = new THREE.Group();
      mlabGroup.add(drawerGroup);
      drawerGroup.add(cascadePoints);

      const drawerFace = addBeveled(
        drawerGroup,
        0.64,
        0.275,
        0.038,
        0,
        0.7,
        0.422,
        matAnthracite,
        0.01,
        0.004
      );
      tagInteractive(drawerFace, "drawer");
      addBox(drawerGroup, 0.61, 0.006, 0.01, 0, 0.835, 0.44, matLaserOrange, false);

      const drawerHandle = addBeveled(
        drawerGroup,
        0.46,
        0.018,
        0.018,
        0,
        0.745,
        0.476,
        matStainless,
        0.005,
        0.002
      );
      tagInteractive(drawerHandle, "drawer");
      addBox(drawerGroup, 0.016, 0.016, 0.036, -0.21, 0.745, 0.454, matStainless);
      addBox(drawerGroup, 0.016, 0.016, 0.036, 0.21, 0.745, 0.454, matStainless);

      addBox(drawerGroup, 0.6, 0.255, 0.4, 0, 0.72, 0.21, matMatteBlack);
      addBox(drawerGroup, 0.6, 0.016, 0.4, 0, 0.86, 0.21, matStainless);

      const staticPowderTex = new THREE.CanvasTexture(freshPowderCanvas);
      staticPowderTex.colorSpace = THREE.SRGBColorSpace;
      const staticPowderMat = new THREE.MeshStandardMaterial({
        map: staticPowderTex,
        roughness: 0.82,
        metalness: 0.38,
      });

      addBox(drawerGroup, 0.13, 0.02, 0.22, -0.2, 0.862, 0.22, matAnthracite);
      addBox(
        drawerGroup,
        0.115,
        0.016,
        0.2,
        -0.2,
        0.868,
        0.22,
        staticPowderMat,
        false
      );
      addBox(drawerGroup, 0.11, 0.02, 0.22, 0.2, 0.862, 0.22, matMatteBlack);

      addBox(drawerGroup, 0.22, 0.018, 0.22, 0, 0.864, 0.22, matAnthracite);
      const heaterCollarMat = new THREE.MeshStandardMaterial({
        color: 0xea580c,
        emissive: 0xea580c,
        emissiveIntensity: 0.0,
      });
      // 4-sided hollow preheat rim framing the build well (never occludes powder bed!)
      addBox(drawerGroup, 0.206, 0.004, 0.005, 0, 0.873, 0.119, heaterCollarMat, false);
      addBox(drawerGroup, 0.206, 0.004, 0.005, 0, 0.873, 0.321, heaterCollarMat, false);
      addBox(drawerGroup, 0.005, 0.004, 0.206, -0.101, 0.873, 0.22, heaterCollarMat, false);
      addBox(drawerGroup, 0.005, 0.004, 0.206, 0.101, 0.873, 0.22, heaterCollarMat, false);

      const buildPlateGroup = new THREE.Group();
      buildPlateGroup.position.set(0, 0.872, 0.22);
      drawerGroup.add(buildPlateGroup);

      const steelBuildPlate = new THREE.Mesh(
        new THREE.BoxGeometry(0.194, 0.008, 0.194),
        matStainless
      );
      steelBuildPlate.position.y = -0.004;
      steelBuildPlate.receiveShadow = true;
      buildPlateGroup.add(steelBuildPlate);

      const partLayersGroup = new THREE.Group();
      buildPlateGroup.add(partLayersGroup);
      partLayersGroupRef.current = partLayersGroup;

      // Dynamic Real-Time Thermal + 3D Relief Powder Cake Top Surface!
      const liveBedMat = new THREE.MeshStandardMaterial({
        map: bedAlbedoTex,
        bumpMap: bedBumpTex,
        bumpScale: 0.0028,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: bedThermalTex,
        emissiveIntensity: 3.4,
        roughness: 0.62,
        metalness: 0.56,
        transparent: true,
        opacity: 1.0,
      });
      const powderSideMat = new THREE.MeshStandardMaterial({
        color: 0x6f7784,
        roughness: 0.86,
        metalness: 0.35,
        transparent: true,
        opacity: 1.0,
      });
      const loosePowderMesh = new THREE.Mesh(new THREE.BoxGeometry(0.196, 0.09, 0.196), [
        powderSideMat,
        powderSideMat,
        liveBedMat, // +Y top surface has real-time laser sintering + cooling glow + recoater wiping!
        powderSideMat,
        powderSideMat,
        powderSideMat,
      ]);
      loosePowderMesh.position.set(0, 0.828, 0.22);
      loosePowderMesh.receiveShadow = true;
      drawerGroup.add(loosePowderMesh);

      // Hydraulic Pistons
      const buildPiston = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, 0.18, 24),
        matStainless
      );
      buildPiston.position.set(0, 0.68, 0.22);
      drawerGroup.add(buildPiston);

      const dosingPiston = new THREE.Mesh(
        new THREE.CylinderGeometry(0.036, 0.036, 0.16, 20),
        matSideTrim
      );
      dosingPiston.position.set(-0.2, 0.69, 0.22);
      drawerGroup.add(dosingPiston);

      // Recoater Rail & Sweeping Blade + Moving Powder Wave Ridge
      addBox(mlabGroup, 0.6, 0.015, 0.022, 0, 0.945, 0.04, matStainless);
      const recoaterGroup = new THREE.Group();
      recoaterGroup.position.set(-0.25, 0, 0);
      mlabGroup.add(recoaterGroup);

      addBox(recoaterGroup, 0.04, 0.046, 0.046, 0, 0.945, 0.04, matAnthracite);
      const recoaterBladeMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.38,
        metalness: 0.25,
      });
      const recoaterBladeMesh = addBox(
        recoaterGroup,
        0.007,
        0.032,
        0.27,
        0,
        0.896,
        0.22,
        recoaterBladeMat
      );
      tagInteractive(recoaterBladeMesh, "recoater");
      const recoaterBar = addBox(recoaterGroup, 0.02, 0.026, 0.34, 0, 0.92, 0.21, matAnthracite);
      tagInteractive(recoaterBar, "recoater");

      // Realistic miniature powder wave pushed directly ahead of the recoater blade!
      const powderWave = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0045, 0.007, 0.21, 10),
        staticPowderMat
      );
      powderWave.rotation.x = Math.PI / 2;
      powderWave.position.set(0.009, 0.876, 0.22);
      powderWave.visible = false;
      recoaterGroup.add(powderWave);

      // Hinged Process Chamber Door
      const doorPivot = new THREE.Group();
      doorPivot.position.set(-0.322, 1.09, 0.432);
      mlabGroup.add(doorPivot);

      const doorTop = addBeveled(doorPivot, 0.644, 0.054, 0.03, 0.322, 0.203, 0, matAnthracite, 0.008, 0.003);
      const doorBot = addBeveled(doorPivot, 0.644, 0.054, 0.03, 0.322, -0.203, 0, matAnthracite, 0.008, 0.003);
      const doorLeft = addBeveled(doorPivot, 0.072, 0.36, 0.03, 0.036, 0, 0, matAnthracite, 0.008, 0.003);
      const doorRight = addBeveled(doorPivot, 0.072, 0.36, 0.03, 0.608, 0, 0, matAnthracite, 0.008, 0.003);
      const doorHandle = addBeveled(doorPivot, 0.015, 0.14, 0.024, 0.612, 0, 0.026, matStainless, 0.004, 0.002);
      const viewportGlass = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.354, 0.01),
        matViewportGlass
      );
      viewportGlass.position.set(0.322, 0, 0);
      doorPivot.add(viewportGlass);

      [doorTop, doorBot, doorLeft, doorRight, doorHandle, viewportGlass].forEach((m) =>
        tagInteractive(m, "door")
      );

      // --- LAB PERIPHERAL 4: Docked Mlab Glove-Box Handling Station ---
      const handlingGroup = new THREE.Group();
      handlingGroup.position.set(0.92, 0, 0.08);
      handlingGroup.visible = hardwareRef.current.showHandlingStation;
      scene.add(handlingGroup);

      for (const cx of [-0.29, 0.29]) {
        for (const cz of [-0.24, 0.24]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.02, 16), matRubber);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(cx, 0.026, cz);
          handlingGroup.add(wheel);
        }
      }
      const hbCab = addBeveled(handlingGroup, 0.72, 0.74, 0.62, 0, 0.43, 0, matPearlGray, 0.018, 0.006);
      tagInteractive(hbCab, "glovebox");
      addBeveled(handlingGroup, 0.6, 0.25, 0.024, 0, 0.61, 0.31, matAnthracite, 0.008, 0.003);
      addBox(handlingGroup, 0.36, 0.014, 0.016, 0, 0.61, 0.335, matStainless);
      addBeveled(handlingGroup, 0.73, 0.024, 0.63, 0, 0.81, 0, matStainless, 0.008, 0.003);
      addBeveled(handlingGroup, 0.72, 0.56, 0.022, 0, 1.1, -0.3, matPearlGray, 0.01, 0.004);
      addBeveled(handlingGroup, 0.72, 0.032, 0.44, 0, 1.38, -0.09, matAnthracite, 0.01, 0.004);
      addBox(handlingGroup, 0.016, 0.56, 0.6, -0.35, 1.1, 0, matClearAcrylic, false);
      addBox(handlingGroup, 0.016, 0.56, 0.6, 0.35, 1.1, 0, matClearAcrylic, false);

      const frontHood = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.6, 0.01), matClearAcrylic);
      frontHood.position.set(0, 1.1, 0.21);
      frontHood.rotation.x = -0.32;
      tagInteractive(frontHood, "glovebox");
      handlingGroup.add(frontHood);

      for (const gx of [-0.17, 0.17]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.012, 16, 32), matAnthracite);
        ring.position.set(gx, 1.05, 0.232);
        ring.rotation.x = -0.32;
        handlingGroup.add(ring);

        const sleeve = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.042, 0.16, 20, 1, true),
          matRubber
        );
        sleeve.position.set(gx, 1.01, 0.15);
        sleeve.rotation.x = Math.PI / 2 - 0.18;
        handlingGroup.add(sleeve);
      }

      // Diegetic Floating VR Telemetry Panel
      const xrPanel = new THREE.Mesh(
        new THREE.PlaneGeometry(0.56, 0.35),
        new THREE.MeshBasicMaterial({ map: hmiTex })
      );
      xrPanel.position.set(-0.78, 1.48, 0.32);
      xrPanel.rotation.y = 0.35;
      xrPanel.visible = false;
      tagInteractive(xrPanel, "xr_toggle_run");
      scene.add(xrPanel);
      xrPanelRef.current = xrPanel;

      // =========================================================================
      // 4. ULTRA-REALISTIC LASER PLASMA FLASH, VAPOR PLUME & COOLING SPARKS
      // =========================================================================
      // Delicate realistic Rayleigh-scattered laser beam trace (subtle, not cartoon!)
      const laserBeamMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0007, 0.002, 1.0, 10, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xe0f2fe,
          transparent: true,
          opacity: 0.28,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      laserBeamMesh.visible = false;
      mlabGroup.add(laserBeamMesh);

      // Pinpoint intense incandescent plasma flare right at the focal point
      const meltSpot = new THREE.Mesh(
        new THREE.SphereGeometry(0.0038, 14, 14),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      meltSpot.visible = false;
      drawerGroup.add(meltSpot);

      const meltHalo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: plumeTex,
          color: 0xffa43b,
          transparent: true,
          opacity: 0.88,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      meltHalo.scale.set(0.028, 0.028, 1);
      meltHalo.visible = false;
      drawerGroup.add(meltHalo);

      const meltLight = new THREE.PointLight(0xff8424, 0, 0.95, 1.7);
      drawerGroup.add(meltLight);

      // High-Speed-Camera Ballistic Cooling Ejecta Spark Streaks (velocity-stretched glowing lines!)
      const maxSparks = 140;
      const sparkPosArr = new Float32Array(maxSparks * 6);
      const sparkColArr = new Float32Array(maxSparks * 6);
      const sparkGeom = new THREE.BufferGeometry();
      sparkGeom.setAttribute("position", new THREE.BufferAttribute(sparkPosArr, 3));
      sparkGeom.setAttribute("color", new THREE.BufferAttribute(sparkColArr, 3));
      const sparkPoints = new THREE.LineSegments(
        sparkGeom,
        new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.96,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      drawerGroup.add(sparkPoints);
      const activeSparks: BallisticSpark[] = [];

      // Rising Translucent Laser Vapor Plume Sprites (bends with Argon cross-flow!)
      const plumePool: PlumePuff[] = [];
      for (let i = 0; i < 22; i++) {
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: plumeTex,
            color: 0xe2e8f0,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          })
        );
        sp.visible = false;
        drawerGroup.add(sp);
        plumePool.push({ sprite: sp, vel: new THREE.Vector3(), life: 0, maxLife: 0.5 });
      }
      let plumeIdx = 0;

      rebuildPartGeometry();

      // =========================================================================
      // 5. VR-STYLE KEYBOARD LOCOMOTION (WASD / ARROWS / Q-E / SHIFT / 1-5 / R)
      // =========================================================================
      const pressedKeys = new Set<string>();

      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
        const k = e.key.toLowerCase();
        if (
          ["w", "a", "s", "d", "q", "e", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(
            k
          )
        ) {
          pressedKeys.add(k);
          camTransitionRef.current = false;
        } else if (k === "1" || k === "r") {
          camGoalPosRef.current.set(...CAMERA_PRESETS.lab.pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS.lab.target);
          camTransitionRef.current = true;
        } else if (k === "2") {
          camGoalPosRef.current.set(...CAMERA_PRESETS.machine.pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS.machine.target);
          camTransitionRef.current = true;
        } else if (k === "3") {
          camGoalPosRef.current.set(...CAMERA_PRESETS.chamber.pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS.chamber.target);
          camTransitionRef.current = true;
        } else if (k === "4") {
          camGoalPosRef.current.set(...CAMERA_PRESETS.meltpool.pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS.meltpool.target);
          camTransitionRef.current = true;
        } else if (k === "5") {
          camGoalPosRef.current.set(...CAMERA_PRESETS.part.pos);
          camGoalTargetRef.current.set(...CAMERA_PRESETS.part.target);
          camTransitionRef.current = true;
        }
      };

      const onKeyUp = (e: KeyboardEvent) => {
        pressedKeys.delete(e.key.toLowerCase());
      };

      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);

      // =========================================================================
      // 6. DIRECT 3D RAYCAST INTERACTION (Desktop Mouse + WebXR Controllers)
      // =========================================================================
      const raycaster = new THREE.Raycaster();
      const pointerNDC = new THREE.Vector2();
      let pointerDownPos = { x: 0, y: 0 };
      let activeDragPart: "drawer" | "door" | "recoater" | null = null;
      let dragStartVal = 0;
      let manualDrawerZ: number | null = null;
      let manualDoorAngle: number | null = null;
      let manualRecoaterX: number | null = null;
      let manualLastWipePx = 0;

      const triggerHotspotAction = (id: string) => {
        const hw = hardwareRef.current;
        const st = stageRef.current;
        const busy = st === "PURGE" || st === "PREHEAT" || st === "BUILD";
        if (id === "door") {
          if (busy) return;
          onHardwareChange({ doorOpen: !hw.doorOpen, doorLocked: hw.doorOpen });
        } else if (id === "drawer") {
          if (busy) return;
          onHardwareChange({ drawerPulled: !hw.drawerPulled });
        } else if (id === "hmi") {
          onOpenDrawer("experiment");
        } else if (id === "estop") {
          onStageChange(st === "E_STOP" ? "IDLE" : "E_STOP");
        } else if (id === "xr_toggle_run") {
          if (busy || st === "COOLDOWN" || st === "DEPOWDER") {
            onStageChange("PAUSED");
          } else if (st !== "E_STOP") {
            onHardwareChange({ doorOpen: false, drawerPulled: false, doorLocked: true });
            onStageChange("PURGE");
          }
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        if (renderer.xr.isPresenting) return;
        const rect = renderer.domElement.getBoundingClientRect();

        // Direct tactile 3D hardware dragging (Drawer, Chamber Door, or Recoater Blade!)
        if (activeDragPart) {
          const dx = e.clientX - pointerDownPos.x;
          const dy = e.clientY - pointerDownPos.y;
          renderer.domElement.style.cursor = "grabbing";
          if (activeDragPart === "drawer") {
            manualDrawerZ = THREE.MathUtils.clamp(dragStartVal + (dy * 0.0022 - dx * 0.0012), 0, 0.34);
          } else if (activeDragPart === "door") {
            manualDoorAngle = THREE.MathUtils.clamp(dragStartVal - dx * 0.008, -1.35, 0);
          } else if (activeDragPart === "recoater") {
            const nextX = THREE.MathUtils.clamp(dragStartVal + dx * 0.0028, -0.25, 0.25);
            manualRecoaterX = nextX;
            const bladeNorm = (nextX + 0.098) / 0.196;
            const wipePx = Math.max(0, Math.min(bedSize, Math.floor(bladeNorm * bedSize)));
            if (wipePx > manualLastWipePx) {
              const spanW = wipePx - manualLastWipePx;
              bedAlbedoCtx.drawImage(freshPowderCanvas, manualLastWipePx, 0, spanW, bedSize, manualLastWipePx, 0, spanW, bedSize);
              bedBumpCtx.drawImage(freshBumpCanvas, manualLastWipePx, 0, spanW, bedSize, manualLastWipePx, 0, spanW, bedSize);
              bedThermalCtx.fillStyle = "#000000";
              bedThermalCtx.fillRect(manualLastWipePx, 0, spanW, bedSize);
              bedAlbedoTex.needsUpdate = true;
              bedBumpTex.needsUpdate = true;
              bedThermalTex.needsUpdate = true;
              manualLastWipePx = wipePx;
            }
          }
          return;
        }

        pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(interactiveMeshes, false);
        const hitId = hits[0]?.object?.userData?.interactive as string | undefined;
        if (hitId && HOTSPOT_LABELS[hitId]) {
          renderer.domElement.style.cursor = "pointer";
          setHoveredHotspot({
            label: HOTSPOT_LABELS[hitId],
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          });
        } else {
          renderer.domElement.style.cursor = "grab";
          setHoveredHotspot(null);
        }
      };

      const onPointerDown = (e: PointerEvent) => {
        if (renderer.xr.isPresenting) return;
        pointerDownPos = { x: e.clientX, y: e.clientY };
        const st = stageRef.current;
        const busy = st === "PURGE" || st === "PREHEAT" || st === "BUILD";
        if (busy) return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(interactiveMeshes, false);
        const hitId = hits[0]?.object?.userData?.interactive as string | undefined;
        if (hitId === "drawer" || hitId === "door" || hitId === "recoater") {
          activeDragPart = hitId;
          controls.enabled = false;
          if (hitId === "drawer") dragStartVal = drawerZ;
          else if (hitId === "door") dragStartVal = doorAngle;
          else {
            dragStartVal = recoaterGroup.position.x;
            manualLastWipePx = 0;
          }
        }
      };

      const onPointerUp = (e: PointerEvent) => {
        if (renderer.xr.isPresenting) return;
        const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
        if (activeDragPart) {
          const finishedPart = activeDragPart;
          activeDragPart = null;
          controls.enabled = true;
          renderer.domElement.style.cursor = "grab";
          if (dragDist > 6) {
            if (finishedPart === "drawer" && manualDrawerZ !== null) {
              onHardwareChange({ drawerPulled: manualDrawerZ > 0.16 });
              manualDrawerZ = null;
            } else if (finishedPart === "door" && manualDoorAngle !== null) {
              const isOpen = manualDoorAngle < -0.5;
              onHardwareChange({ doorOpen: isOpen, doorLocked: !isOpen });
              manualDoorAngle = null;
            } else if (finishedPart === "recoater") {
              manualRecoaterX = null;
            }
            return;
          }
          manualDrawerZ = null;
          manualDoorAngle = null;
          manualRecoaterX = null;
        }
        if (dragDist > 5) return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(interactiveMeshes, false);
        const hitId = hits[0]?.object?.userData?.interactive as string | undefined;
        if (hitId) triggerHotspotAction(hitId);
      };

      renderer.domElement.addEventListener("pointermove", onPointerMove);
      renderer.domElement.addEventListener("pointerdown", onPointerDown);
      renderer.domElement.addEventListener("pointerup", onPointerUp);

      // WebXR Controllers attached to xrRig so they move with thumbstick locomotion!
      const tempMatrix = new THREE.Matrix4();
      const setupXRController = (idx: number) => {
        const controller = renderer.xr.getController(idx);
        const rayGeom = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, -3.0),
        ]);
        controller.add(
          new THREE.Line(
            rayGeom,
            new THREE.LineBasicMaterial({ color: 0xea580c, transparent: true, opacity: 0.78 })
          )
        );
        controller.addEventListener("selectstart", () => {
          tempMatrix.identity().extractRotation(controller.matrixWorld);
          raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
          raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);
          const hits = raycaster.intersectObjects(interactiveMeshes, false);
          const hitId = hits[0]?.object?.userData?.interactive as string | undefined;
          if (hitId) triggerHotspotAction(hitId);
        });
        xrRig.add(controller);
      };
      setupXRController(0);
      setupXRController(1);

      const upVec = new THREE.Vector3(0, 1, 0);
      const tmpDir = new THREE.Vector3();
      const tmpMid = new THREE.Vector3();
      const moveForward = new THREE.Vector3();
      const moveRight = new THREE.Vector3();
      const moveDelta = new THREE.Vector3();

      const orientCylinder = (mesh: THREE.Mesh, p0: THREE.Vector3, p1: THREE.Vector3) => {
        tmpDir.subVectors(p1, p0);
        const len = tmpDir.length();
        if (len < 1e-5) {
          mesh.visible = false;
          return;
        }
        tmpMid.addVectors(p0, p1).multiplyScalar(0.5);
        mesh.position.copy(tmpMid);
        mesh.scale.set(1, len, 1);
        mesh.quaternion.setFromUnitVectors(upVec, tmpDir.normalize());
        mesh.visible = true;
      };

      const lensOrigin = new THREE.Vector3(0, 1.244, 0.22);
      const pLaser = new THREE.Vector3();
      const pinProjVec = new THREE.Vector3();
      let prevLaserUV: [number, number] | null = null;
      let lastWipePx = 0;

      const resizeObserver = new ResizeObserver(() => {
        if (!container || renderer.xr.isPresenting) return;
        const w = container.clientWidth;
        const h = Math.max(1, container.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      });
      resizeObserver.observe(container);

      // =========================================================================
      // 7. COMPLETE 6-STAGE + REALISTIC THERMAL BED + VR LOCOMOTION LOOP
      // =========================================================================
      let lastTs = performance.now();
      let hudTimer = 0;
      let doorAngle = 0;
      let drawerZ = 0;

      renderer.setAnimationLoop((now: number) => {
        const dt = Math.min(0.05, (now - lastTs) / 1000);
        lastTs = now;

        const hw = hardwareRef.current;
        const cfg = configRef.current;
        const exp = experimentRef.current;
        const st = stageRef.current;
        const tl = timelineRef.current;
        const totalSec = totalSecRef.current;

        // --- Smooth Keyboard Free-Walk (Desktop) OR Thumbstick Locomotion (WebXR VR) ---
        if (!renderer.xr.isPresenting) {
          if (pressedKeys.size > 0) {
            const walkSpeed = (pressedKeys.has("shift") ? 2.8 : 1.35) * dt;
            camera.getWorldDirection(moveForward);
            moveForward.y = 0;
            if (moveForward.lengthSq() > 1e-4) moveForward.normalize();
            moveRight.crossVectors(moveForward, upVec).normalize();

            moveDelta.set(0, 0, 0);
            if (pressedKeys.has("w") || pressedKeys.has("arrowup")) {
              moveDelta.addScaledVector(moveForward, walkSpeed);
            }
            if (pressedKeys.has("s") || pressedKeys.has("arrowdown")) {
              moveDelta.addScaledVector(moveForward, -walkSpeed);
            }
            if (pressedKeys.has("d") || pressedKeys.has("arrowright")) {
              moveDelta.addScaledVector(moveRight, walkSpeed);
            }
            if (pressedKeys.has("a") || pressedKeys.has("arrowleft")) {
              moveDelta.addScaledVector(moveRight, -walkSpeed);
            }
            if (pressedKeys.has("e")) moveDelta.y += walkSpeed * 0.85;
            if (pressedKeys.has("q")) moveDelta.y -= walkSpeed * 0.85;

            camera.position.add(moveDelta);
            controls.target.add(moveDelta);

            // Keep smoothly inside the cleanroom lab walls
            camera.position.x = THREE.MathUtils.clamp(camera.position.x, -3.55, 4.05);
            camera.position.z = THREE.MathUtils.clamp(camera.position.z, -1.45, 4.4);
            camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.35, 2.85);
          } else if (camTransitionRef.current) {
            camera.position.lerp(camGoalPosRef.current, Math.min(1, dt * 5.0));
            controls.target.lerp(camGoalTargetRef.current, Math.min(1, dt * 5.0));
            if (
              camera.position.distanceTo(camGoalPosRef.current) < 0.008 &&
              controls.target.distanceTo(camGoalTargetRef.current) < 0.008
            ) {
              camTransitionRef.current = false;
            }
          }
          controls.update();
        } else if (xrSessionRef.current) {
          // Real VR Headset Thumbstick Locomotion (Left stick walk, Right stick turn)
          for (const source of xrSessionRef.current.inputSources) {
            const axes = source.gamepad?.axes;
            if (!axes || axes.length < 4) continue;
            const axX = Math.abs(axes[2]) > 0.16 ? axes[2] : 0;
            const axY = Math.abs(axes[3]) > 0.16 ? axes[3] : 0;
            if (source.handedness === "left" && (axX !== 0 || axY !== 0)) {
              const xrCam = renderer.xr.getCamera();
              xrCam.getWorldDirection(moveForward);
              moveForward.y = 0;
              moveForward.normalize();
              moveRight.crossVectors(moveForward, upVec).normalize();
              xrRig.position.addScaledVector(moveForward, -axY * 1.5 * dt);
              xrRig.position.addScaledVector(moveRight, axX * 1.5 * dt);
            } else if (source.handedness === "right" && axX !== 0) {
              xrRig.rotation.y -= axX * 1.4 * dt;
            }
          }
        }

        // Advance complete 6-stage experiment
        const isActiveStage =
          st === "PURGE" ||
          st === "PREHEAT" ||
          st === "BUILD" ||
          st === "COOLDOWN" ||
          st === "DEPOWDER";

        if (isActiveStage) {
          progressRef.current += (dt * speedRef.current) / totalSec;
          if (progressRef.current >= 1) {
            progressRef.current = 1;
            onStageChange("COMPLETE");
          }
        }

        const tCur = progressRef.current * totalSec;
        let acc = 0;
        let curBlock: TimelineBlock = tl[0];
        let localFrac = 0;
        for (const b of tl) {
          if (tCur <= acc + b.durationSec || b === tl[tl.length - 1]) {
            curBlock = b;
            localFrac = Math.max(0, Math.min(1, (tCur - acc) / b.durationSec));
            break;
          }
          acc += b.durationSec;
        }

        if (isActiveStage && progressRef.current < 1 && stageRef.current !== curBlock.stage) {
          onStageChange(curBlock.stage);
        }

        // Sensors & Depowder state
        let o2Ppm = 72;
        let plateTempC = cfg.process.preheat_temp_k - 273.15;
        let depowderFrac = depowderPreviewRef.current ? 1.0 : 0.0;

        if (st === "IDLE" && progressRef.current === 0) {
          o2Ppm = 20900;
          plateTempC = 24.0;
        } else if (curBlock.substep === "purge") {
          o2Ppm = Math.round(20900 * Math.pow(72 / 20900, localFrac));
          plateTempC = 24.0;
        } else if (curBlock.substep === "preheat") {
          o2Ppm = 72;
          plateTempC = 24.0 + localFrac * (cfg.process.preheat_temp_k - 273.15 - 24.0);
        } else if (curBlock.substep === "cooldown") {
          o2Ppm = 68;
          plateTempC = (cfg.process.preheat_temp_k - 273.15) * (1 - 0.5 * localFrac);
        } else if (curBlock.substep === "depowder" || st === "COMPLETE") {
          o2Ppm = 74;
          plateTempC = 32.0;
          depowderFrac = st === "COMPLETE" ? 1.0 : localFrac;
        }

        const shouldSlideDrawer =
          hw.drawerPulled || curBlock.substep === "depowder" || st === "COMPLETE";
        if (manualDrawerZ !== null) {
          drawerZ = manualDrawerZ;
        } else {
          drawerZ += ((shouldSlideDrawer ? 0.34 : 0) - drawerZ) * Math.min(1, dt * 4.5);
        }
        drawerGroup.position.z = drawerZ;

        if (manualDoorAngle !== null) {
          doorAngle = manualDoorAngle;
        } else {
          doorAngle += ((hw.doorOpen ? -1.32 : 0) - doorAngle) * Math.min(1, dt * 6.5);
        }
        doorPivot.rotation.y = doorAngle;

        handlingGroup.visible = hw.showHandlingStation;
        if (!renderer.xr.isPresenting) {
          labRoomGroup.visible = hw.showLabRoom;
        }

        chamberLight.intensity = hw.chamberLightOn ? 2.4 : 0.2;
        (ledBar.material as THREE.MeshStandardMaterial).emissiveIntensity = hw.chamberLightOn
          ? 1.5
          : 0.0;
        heaterCollarMat.emissiveIntensity =
          curBlock.substep === "preheat"
            ? 0.4 + localFrac * 1.4
            : curBlock.stage === "BUILD"
              ? 0.7
              : 0.0;

        matViewportGlass.color.setHex(hw.safetyTintOn ? 0xd9480f : 0xe2e8f0);
        matViewportGlass.opacity = hw.safetyTintOn ? 0.24 : 0.12;
        recoaterBladeMat.color.setHex(
          hw.recoaterBlade === "HSS Steel"
            ? 0xdbe4f0
            : hw.recoaterBlade === "Carbon Brush"
              ? 0x334155
              : 0xf59e0b
        );

        const pulse = 0.5 + 0.5 * Math.sin(now * 0.009);
        const slowBreath = 0.5 + 0.5 * Math.sin(now * 0.0032);
        beaconMatGreen.emissiveIntensity = st === "IDLE" || st === "COMPLETE" ? 1.1 : 0.06;
        beaconMatAmber.emissiveIntensity = isActiveStage || st === "PAUSED" ? 0.7 + pulse * 0.9 : 0.05;
        beaconMatRed.emissiveIntensity = st === "E_STOP" ? 0.6 + pulse * 1.8 : 0.04;

        // 1) Animated Argon Supply Line Pulses (Argon 5.0 Cylinder -> Mlab 200R back inlet)
        const gasFlowRate = curBlock.substep === "purge" && isActiveStage ? 0.58 : isActiveStage ? 0.34 : 0.14;
        gasPipePulseMat.opacity = isActiveStage || learnModeRef.current ? 0.85 : 0.32;
        for (let i = 0; i < gasPipePulses.length; i++) {
          const u = ((now * 0.001 * gasFlowRate + i / gasPipePulses.length) % 1 + 1) % 1;
          gasCurve.getPointAt(u, gasPipePulses[i].position);
        }

        // 2) Animated 650 °C Furnace Ember Glow & ATEX Vacuum Suction Pulses
        furnaceGlowMat.emissiveIntensity = 0.95 + slowBreath * 0.95;
        furnaceHeatLight.intensity = 0.35 + slowBreath * 0.45;
        vacLedMat.emissiveIntensity = 0.6 + pulse * 0.9;
        const vacActive = curBlock.substep === "depowder" || depowderPreviewRef.current || learnModeRef.current;
        vacPulseMat.opacity = vacActive ? 0.65 : 0.0;
        if (vacActive) {
          for (let i = 0; i < vacPulses.length; i++) {
            const u = ((1 - ((now * 0.00055 + i / vacPulses.length) % 1)) + 1) % 1;
            hoseCurve.getPointAt(u, vacPulses[i].position);
            const tan = hoseCurve.getTangentAt(u);
            vacPulses[i].lookAt(
              vacPulses[i].position.x + tan.x,
              vacPulses[i].position.y + tan.y,
              vacPulses[i].position.z + tan.z
            );
          }
        }

        // 3) Horizontal Laminar Inert Gas Flow Streamlines inside Process Chamber
        const showGas =
          curBlock.substep === "purge" ||
          curBlock.stage === "BUILD" ||
          curBlock.substep === "cooldown" ||
          learnModeRef.current;
        gasMat.opacity =
          curBlock.substep === "purge" && isActiveStage
            ? 0.72
            : showGas && isActiveStage
              ? 0.36
              : learnModeRef.current
                ? 0.24
                : 0.0;
        if (gasMat.opacity > 0) {
          const gasSpeed = curBlock.substep === "purge" && isActiveStage ? 0.62 : 0.28;
          for (let i = 0; i < gasCount; i++) {
            const g = gasHeads[i];
            g.x -= gasSpeed * dt;
            if (g.x < -0.28) {
              g.x = 0.28;
              g.y = 0.91 + Math.random() * 0.2;
              g.z = 0.06 + Math.random() * 0.3;
            }
            const o = i * 6;
            gasPos[o] = g.x;
            gasPos[o + 1] = g.y;
            gasPos[o + 2] = g.z;
            gasPos[o + 3] = Math.min(0.29, g.x + g.len);
            gasPos[o + 4] = g.y;
            gasPos[o + 5] = g.z;
          }
          gasGeom.attributes.position.needsUpdate = true;
        }

        // 4) Animated 3D Powder Cascade (Recoater dust wave + Depowdering falling powder grains!)
        const isRecoatingNow = curBlock.substep === "recoat" && isActiveStage;
        const isDepowderingNow = curBlock.substep === "depowder" && isActiveStage;
        if (isRecoatingNow || isDepowderingNow) {
          cascadeMat.opacity = 0.72;
          for (let i = 0; i < cascadeCount; i++) {
            const c = cascadeData[i];
            c.y += c.vy * dt;
            c.x += c.vx * dt;
            c.z += c.vz * dt;
            c.vy -= 0.55 * dt;
            if (c.y < 0.84) {
              if (isRecoatingNow) {
                c.x = recoaterGroup.position.x + 0.014 + (Math.random() - 0.5) * 0.016;
                c.y = 0.88 + Math.random() * 0.015;
                c.z = 0.22 + (Math.random() - 0.5) * 0.18;
                c.vx = 0.05 + Math.random() * 0.06;
                c.vy = 0.04 + Math.random() * 0.05;
                c.vz = (Math.random() - 0.5) * 0.02;
              } else {
                c.x = (Math.random() - 0.5) * 0.14;
                c.y = 0.89 + Math.random() * 0.04;
                c.z = 0.22 + (Math.random() - 0.5) * 0.14;
                c.vx = (Math.random() - 0.5) * 0.03;
                c.vy = -0.02 - Math.random() * 0.06;
                c.vz = (Math.random() - 0.5) * 0.03;
              }
            }
            cascadePos[i * 3] = c.x;
            cascadePos[i * 3 + 1] = c.y;
            cascadePos[i * 3 + 2] = c.z;
          }
          cascadeGeom.attributes.position.needsUpdate = true;
        } else {
          cascadeMat.opacity = 0.0;
        }

        // 3D Part Layer Stack & Depowdering
        const totalLayers = Math.max(1, exp?.layers.length ?? 1);
        const totalPartH = partTotalHeightRef.current;
        const sliceH = totalPartH / totalLayers;

        let visibleLayerCount = 0;
        if (st === "IDLE" && progressRef.current === 0) {
          visibleLayerCount = depowderPreviewRef.current ? totalLayers : 0;
        } else if (curBlock.stage === "PURGE" || curBlock.stage === "PREHEAT") {
          visibleLayerCount = 0;
        } else if (curBlock.stage === "BUILD") {
          visibleLayerCount =
            curBlock.substep === "expose"
              ? curBlock.layerIndex + (localFrac > 0.9 ? 1 : 0)
              : curBlock.layerIndex;
        } else {
          visibleLayerCount = totalLayers;
        }

        const showFullCadMesh =
          Boolean(customStlSurfaceRef.current) &&
          visibleLayerCount >= totalLayers &&
          (depowderPreviewRef.current || curBlock.stage === "DEPOWDER" || st === "COMPLETE");
        if (customStlSurfaceRef.current) {
          customStlSurfaceRef.current.visible = showFullCadMesh;
        }
        partLayerObjsRef.current.forEach((holder, idx) => {
          holder.visible = !showFullCadMesh && idx < visibleLayerCount;
        });

        const builtH = visibleLayerCount * sliceH;
        const plateY = 0.872 - builtH * (1 - depowderFrac);
        buildPlateGroup.position.y = plateY;
        buildPiston.position.y = 0.68 - builtH * (1 - depowderFrac);
        loosePowderMesh.position.y = 0.828 - depowderFrac * 0.088;
        liveBedMat.opacity = 1.0 - depowderFrac * 0.84;
        powderSideMat.opacity = 1.0 - depowderFrac * 0.84;

        const buildRatio = Math.min(1, visibleLayerCount / totalLayers);
        dosingPiston.position.y = 0.67 + buildRatio * 0.04;

        // =====================================================================
        // REALISTIC RECOATER POWDER WIPING + THERMAL COOLING BED DECAY!
        // =====================================================================
        // Preserve static real ANSYS FEA field when ANSYS overlay is active; otherwise decay live thermal bed
        if (!showAnsysFieldRef.current) {
          bedThermalCtx.fillStyle = "rgba(0, 0, 0, 0.095)";
          bedThermalCtx.fillRect(0, 0, bedSize, bedSize);
          bedThermalTex.needsUpdate = true;
        }

        if (curBlock.substep === "recoat" && isActiveStage) {
          const sweepX = -0.25 + Math.sin(localFrac * Math.PI) * 0.5;
          recoaterGroup.position.x = sweepX;
          const forwardSweep = localFrac <= 0.52;
          powderWave.visible = forwardSweep;

          // Physically wipe fresh matte powder onto the build plate canvas right behind blade!
          if (forwardSweep) {
            const bladeNormBed = (sweepX + 0.098) / 0.196; // 0..1 across build plate width
            const wipePx = Math.max(0, Math.min(bedSize, Math.floor(bladeNormBed * bedSize)));
            if (wipePx > lastWipePx) {
              const spanW = wipePx - lastWipePx;
              bedAlbedoCtx.drawImage(
                freshPowderCanvas,
                lastWipePx,
                0,
                spanW,
                bedSize,
                lastWipePx,
                0,
                spanW,
                bedSize
              );
              bedBumpCtx.drawImage(
                freshBumpCanvas,
                lastWipePx,
                0,
                spanW,
                bedSize,
                lastWipePx,
                0,
                spanW,
                bedSize
              );
              bedThermalCtx.fillStyle = "#000000";
              bedThermalCtx.fillRect(lastWipePx, 0, spanW, bedSize);
              bedAlbedoTex.needsUpdate = true;
              bedBumpTex.needsUpdate = true;
              bedThermalTex.needsUpdate = true;
              lastWipePx = wipePx;
            }
          }
          prevLaserUV = null;
        } else if (manualRecoaterX !== null) {
          recoaterGroup.position.x = manualRecoaterX;
          powderWave.visible = true;
        } else {
          recoaterGroup.position.x += (-0.25 - recoaterGroup.position.x) * Math.min(1, dt * 6);
          powderWave.visible = false;
          lastWipePx = 0;
        }

        // =====================================================================
        // REALISTIC LASER EXPOSURE: PAINTING SINTERED TRACKS + MELT POOL + PLUME
        // =====================================================================
        let isLaserOnNow = false;
        let currentVecIdx = 0;
        let totalLayerVecs = curBlock.layer?.vectors.length ?? 0;
        let activePowerFactor = 1.0;
        let activeVecIsOverhang = false;

        if (
          curBlock.substep === "expose" &&
          curBlock.layer &&
          exp &&
          st !== "E_STOP" &&
          !shouldSlideDrawer
        ) {
          const vecs = curBlock.layer.vectors;
          totalLayerVecs = vecs.length;
          const modScale =
            hw.buildModule === "50x50x80" ? 0.68 : hw.buildModule === "70x70x80" ? 0.84 : 1.0;
          const buildSpanM = 0.165 * modScale;
          const plateMm = exp.part.plate_size_mm;
          const scanPlaneY = 0.875;

          const exactFloat = localFrac * vecs.length;
          const activeIdx = Math.min(vecs.length - 1, Math.floor(exactFloat));
          const vecFrac = Math.max(0, Math.min(1, exactFloat - activeIdx));
          currentVecIdx = activeIdx + 1;

          const v = vecs[activeIdx];
          if (v) {
            activePowerFactor = v.power_factor ?? 1.0;
            activeVecIsOverhang = v.zone === "overhang" || activePowerFactor <= 0.82;
            const xMm = v.x0_mm + (v.x1_mm - v.x0_mm) * vecFrac;
            const yMm = v.y0_mm + (v.y1_mm - v.y0_mm) * vecFrac;

            const worldX = (xMm / plateMm - 0.5) * buildSpanM;
            const worldZ = 0.22 - (yMm / plateMm - 0.5) * buildSpanM;
            pLaser.set(worldX, scanPlaneY, worldZ);
            isLaserOnNow = true;

            // Convert world (worldX, worldZ) -> exact UV pixel on the 1024x1024 top bed canvas!
            const uPx = ((worldX + 0.098) / 0.196) * bedSize;
            const vPx = ((worldZ - 0.22 + 0.098) / 0.196) * bedSize;

            const activeRegime = metricsRef.current?.regime ?? "conduction";
            const isNoMelt = activeRegime === "no_melting";
            const isLoF = activeRegime === "lack_of_fusion";
            const isBalling = activeRegime === "balling_risk";
            const isKeyhole = activeRegime === "keyholing";

            // 1) Defect-aware metallic sintered weld bead + 3D chevron relief!
            const widthFactor = isLoF ? 0.58 : isKeyhole ? 1.32 : isBalling ? 0.72 : 1.0;
            const beadR = Math.max(
              4.5,
              ((cfg.laser.power_w * activePowerFactor) / 180) * 9.5 * widthFactor
            );

            if (
              !isNoMelt &&
              prevLaserUV &&
              Math.hypot(uPx - prevLaserUV[0], vPx - prevLaserUV[1]) < 95
            ) {
              const dxU = uPx - prevLaserUV[0];
              const dyV = vPx - prevLaserUV[1];
              const segDist = Math.hypot(dxU, dyV);
              const dirAngle = Math.atan2(dyV, dxU);

              if (isBalling) {
                // Plateau-Rayleigh balling: discrete beaded droplets instead of continuous smooth track!
                if (Math.random() < 0.55) {
                  const dropR = beadR * (0.65 + Math.random() * 0.45);
                  bedAlbedoCtx.fillStyle = "#cbd5e1";
                  bedAlbedoCtx.beginPath();
                  bedAlbedoCtx.arc(uPx, vPx, dropR, 0, Math.PI * 2);
                  bedAlbedoCtx.fill();
                  bedBumpCtx.fillStyle = "#f4f4f4";
                  bedBumpCtx.beginPath();
                  bedBumpCtx.arc(uPx, vPx, dropR * 0.85, 0, Math.PI * 2);
                  bedBumpCtx.fill();
                }
              } else {
                // Dark remelt trough edges for realistic 3D track contrast
                bedAlbedoCtx.strokeStyle = isKeyhole
                  ? "rgba(51, 65, 85, 0.85)"
                  : "rgba(92, 102, 116, 0.65)";
                bedAlbedoCtx.lineWidth = beadR * 1.9;
                bedAlbedoCtx.lineCap = "round";
                bedAlbedoCtx.beginPath();
                bedAlbedoCtx.moveTo(prevLaserUV[0], prevLaserUV[1]);
                bedAlbedoCtx.lineTo(uPx, vPx);
                bedAlbedoCtx.stroke();

                // Lustrous solidified alloy crown
                bedAlbedoCtx.strokeStyle = isLoF ? "#9ca7b8" : "#ced6e2";
                bedAlbedoCtx.lineWidth = beadR * 1.4;
                bedAlbedoCtx.stroke();

                // Specular centerline weld ridge
                bedAlbedoCtx.strokeStyle = "rgba(248, 250, 252, 0.68)";
                bedAlbedoCtx.lineWidth = beadR * 0.45;
                bedAlbedoCtx.stroke();

                // 3D Bump Relief: raised weld crown + chevron fish-scale solidification ripples!
                bedBumpCtx.strokeStyle = "#484848";
                bedBumpCtx.lineWidth = beadR * 1.95;
                bedBumpCtx.lineCap = "round";
                bedBumpCtx.beginPath();
                bedBumpCtx.moveTo(prevLaserUV[0], prevLaserUV[1]);
                bedBumpCtx.lineTo(uPx, vPx);
                bedBumpCtx.stroke();

                bedBumpCtx.strokeStyle = isKeyhole ? "#dcdcdc" : "#efefef";
                bedBumpCtx.lineWidth = beadR * 1.15;
                bedBumpCtx.stroke();

                if (segDist > 1.5) {
                  bedBumpCtx.save();
                  bedBumpCtx.translate(uPx, vPx);
                  bedBumpCtx.rotate(dirAngle);
                  bedBumpCtx.strokeStyle = "rgba(255,255,255,0.65)";
                  bedBumpCtx.lineWidth = 1.6;
                  bedBumpCtx.beginPath();
                  bedBumpCtx.arc(-beadR * 0.35, 0, beadR * 0.62, -Math.PI * 0.48, Math.PI * 0.48);
                  bedBumpCtx.stroke();
                  bedBumpCtx.restore();
                }
              }

              // Hot glowing molten wake trailing behind the laser
              bedThermalCtx.strokeStyle = isKeyhole
                ? "rgba(255, 168, 52, 0.96)"
                : "rgba(255, 126, 24, 0.88)";
              bedThermalCtx.lineWidth = beadR * 2.15;
              bedThermalCtx.lineCap = "round";
              bedThermalCtx.beginPath();
              bedThermalCtx.moveTo(prevLaserUV[0], prevLaserUV[1]);
              bedThermalCtx.lineTo(uPx, vPx);
              bedThermalCtx.stroke();

              // 2) Velocity-aligned Tear-Drop Blackbody Melt Pool (white-hot -> yellow -> orange -> red)
              const lwRatio = Math.max(
                1.4,
                Math.min(4.2, metricsRef.current?.length_to_width_ratio ?? 2.2)
              );
              const glowR = beadR * (isKeyhole ? 4.4 : 3.5);
              bedThermalCtx.save();
              bedThermalCtx.translate(uPx, vPx);
              bedThermalCtx.rotate(dirAngle);
              bedThermalCtx.scale(lwRatio * 0.68, 1.0);
              const grad = bedThermalCtx.createRadialGradient(
                beadR * 0.25,
                0,
                1.0,
                -beadR * 0.55,
                0,
                glowR
              );
              grad.addColorStop(0.0, isKeyhole ? "rgba(240, 249, 255, 1.0)" : "rgba(255, 255, 248, 1.0)");
              grad.addColorStop(0.24, "rgba(255, 232, 118, 0.96)");
              grad.addColorStop(0.55, "rgba(249, 115, 22, 0.78)");
              grad.addColorStop(0.84, "rgba(185, 28, 28, 0.30)");
              grad.addColorStop(1.0, "rgba(0, 0, 0, 0.0)");
              bedThermalCtx.fillStyle = grad;
              bedThermalCtx.beginPath();
              bedThermalCtx.arc(-beadR * 0.55, 0, glowR, 0, Math.PI * 2);
              bedThermalCtx.fill();
              bedThermalCtx.restore();
            } else if (!isNoMelt) {
              const glowR = beadR * 3.4;
              const grad = bedThermalCtx.createRadialGradient(uPx, vPx, 1, uPx, vPx, glowR);
              grad.addColorStop(0.0, "rgba(255, 255, 245, 1.0)");
              grad.addColorStop(0.3, "rgba(255, 215, 95, 0.92)");
              grad.addColorStop(0.65, "rgba(234, 88, 12, 0.55)");
              grad.addColorStop(1.0, "rgba(0, 0, 0, 0.0)");
              bedThermalCtx.fillStyle = grad;
              bedThermalCtx.beginPath();
              bedThermalCtx.arc(uPx, vPx, glowR, 0, Math.PI * 2);
              bedThermalCtx.fill();
            }
            bedAlbedoTex.needsUpdate = true;
            bedBumpTex.needsUpdate = true;
            bedThermalTex.needsUpdate = true;

            prevLaserUV = [uPx, vPx];
          }
        } else {
          prevLaserUV = null;
        }

        // Optics X-Ray Cutaway + Real-Time XY Galvo Mirror Tracking!
        const showOptics = opticsCutawayRef.current;
        matCrownCutaway.opacity = showOptics ? 0.14 : 1.0;
        matCrownCutaway.depthWrite = !showOptics;
        matBezelCutaway.opacity = showOptics ? 0.18 : 1.0;
        matBezelCutaway.depthWrite = !showOptics;
        matNameplate.opacity = showOptics ? 0.12 : 1.0;
        opticsTrainGroup.visible = showOptics;
        if (showOptics) {
          const targetTiltX = isLaserOnNow ? pLaser.x * 1.45 : Math.sin(now * 0.0018) * 0.14;
          const targetTiltZ = isLaserOnNow ? (pLaser.z - 0.22) * 1.45 : Math.cos(now * 0.0018) * 0.14;
          xGalvoMirror.rotation.z = Math.PI / 4 + targetTiltX;
          yGalvoMirror.rotation.x = Math.PI / 4 + targetTiltZ;
          const showInternal = isLaserOnNow || st === "BUILD" || showOptics;
          orientCylinder(internalBeam1, ptCollimatorOut, ptXGalvo);
          orientCylinder(internalBeam2, ptXGalvo, ptYGalvo);
          orientCylinder(internalBeam3, ptYGalvo, ptFThetaIn);
          internalBeam1.visible = showInternal;
          internalBeam2.visible = showInternal;
          internalBeam3.visible = showInternal;
          // Animate photon energy pulses racing along the yellow armored Yb-fiber cable!
          for (let i = 0; i < fiberPulses.length; i++) {
            const u = ((now * 0.0014 + i / fiberPulses.length) % 1 + 1) % 1;
            fiberCurve.getPointAt(u, fiberPulses[i].position);
            fiberPulses[i].visible = showInternal;
          }
        }

        // Laser beam trace, pinpoint plasma flare, vapor plume & ballistic cooling spark streaks
        const curRegime = metricsRef.current?.regime ?? "conduction";
        const isKeyholeNow = curRegime === "keyholing";
        const isNoMeltNow = curRegime === "no_melting";
        if (isLaserOnNow) {
          const pwrScale = Math.max(
            0.45,
            Math.min(1.4, (cfg.laser.power_w * activePowerFactor) / 180)
          );
          (laserBeamMesh.material as THREE.MeshBasicMaterial).color.setHex(
            activeVecIsOverhang ? 0x38bdf8 : 0xffedd5
          );
          orientCylinder(laserBeamMesh, lensOrigin, pLaser);
          meltSpot.position.copy(pLaser);
          meltSpot.scale.setScalar(
            pwrScale * (isKeyholeNow ? 1.38 : 0.95) * (0.9 + Math.random() * 0.25)
          );
          meltSpot.visible = !isNoMeltNow;

          meltHalo.position.set(pLaser.x, pLaser.y + 0.004, pLaser.z);
          const haloSz = 0.028 * pwrScale * (isKeyholeNow ? 1.45 : 1.0) * (0.88 + Math.random() * 0.26);
          meltHalo.scale.set(haloSz, haloSz, 1);
          meltHalo.visible = !isNoMeltNow;

          meltLight.position.set(pLaser.x, pLaser.y + 0.024, pLaser.z);
          meltLight.intensity = isNoMeltNow
            ? 0.4
            : (3.2 + Math.random() * 1.3) * pwrScale * (isKeyholeNow ? 1.45 : 1.0);

          // Emit rising vapor plume puffs curving downwind with laminar Argon cross-flow
          const plumeProb = isNoMeltNow ? 0.0 : isKeyholeNow ? 0.82 : 0.46;
          if (isActiveStage && Math.random() < plumeProb) {
            const p = plumePool[plumeIdx % plumePool.length];
            plumeIdx += 1;
            p.sprite.position.set(pLaser.x, pLaser.y + 0.006, pLaser.z);
            p.sprite.scale.set(0.012, 0.012, 1);
            p.sprite.visible = true;
            p.vel.set(
              -0.09 - Math.random() * 0.07,
              (isKeyholeNow ? 0.16 : 0.1) + Math.random() * 0.09,
              (Math.random() - 0.5) * 0.03
            );
            p.maxLife = 0.45 + Math.random() * 0.35;
            p.life = p.maxLife;
          }

          // Emit high-speed-camera ballistic incandescent ejecta sparks (surges in keyholing!)
          const sparkBurst = isNoMeltNow ? 0 : isKeyholeNow ? 3 : 1;
          for (let sb = 0; sb < sparkBurst; sb++) {
            if (isActiveStage && Math.random() < (isKeyholeNow ? 0.95 : 0.85)) {
              const maxL = 0.28 + Math.random() * 0.42;
              activeSparks.push({
                pos: pLaser.clone().add(new THREE.Vector3(0, 0.003, 0)),
                vel: new THREE.Vector3(
                  -0.14 - Math.random() * (isKeyholeNow ? 0.42 : 0.26),
                  (isKeyholeNow ? 0.34 : 0.22) + Math.random() * 0.32,
                  (Math.random() - 0.5) * (isKeyholeNow ? 0.26 : 0.16)
                ),
                life: maxL,
                maxLife: maxL,
              });
            }
          }
        } else {
          laserBeamMesh.visible = false;
          meltSpot.visible = false;
          meltHalo.visible = false;
          meltLight.intensity = 0;
        }

        // Integrate vapor plume puffs
        for (const p of plumePool) {
          if (p.life <= 0) {
            p.sprite.visible = false;
            continue;
          }
          p.life -= dt;
          const frac = Math.max(0, p.life / p.maxLife);
          p.sprite.position.addScaledVector(p.vel, dt);
          const grow = 0.012 + (1 - frac) * 0.038;
          p.sprite.scale.set(grow, grow, 1);
          (p.sprite.material as THREE.SpriteMaterial).opacity = frac * 0.28;
        }

        // Integrate cooling ballistic ejecta sparks (bounce off powder bed & cool yellow -> red!)
        for (let i = activeSparks.length - 1; i >= 0; i--) {
          const sp = activeSparks[i];
          sp.life -= dt;
          if (sp.life <= 0) {
            activeSparks.splice(i, 1);
            continue;
          }
          sp.pos.addScaledVector(sp.vel, dt);
          sp.vel.y -= 0.88 * dt;
          if (sp.pos.y < 0.874) {
            sp.pos.y = 0.874;
            sp.vel.y = Math.abs(sp.vel.y) * 0.32;
            sp.vel.x *= 0.65;
            sp.vel.z *= 0.65;
          }
        }
        while (activeSparks.length > maxSparks) activeSparks.shift();

        let pWrite = 0;
        let cWrite = 0;
        const streakScale = 0.032;
        for (let i = 0; i < maxSparks; i++) {
          if (i < activeSparks.length) {
            const sp = activeSparks[i];
            const heat = Math.max(0, sp.life / sp.maxLife);
            // Head vertex (bright incandescent white-yellow)
            sparkPosArr[pWrite++] = sp.pos.x;
            sparkPosArr[pWrite++] = sp.pos.y;
            sparkPosArr[pWrite++] = sp.pos.z;
            // Tail vertex (stretched backward along velocity vector like high-speed camera motion blur!)
            sparkPosArr[pWrite++] = sp.pos.x - sp.vel.x * streakScale;
            sparkPosArr[pWrite++] = Math.max(0.874, sp.pos.y - sp.vel.y * streakScale);
            sparkPosArr[pWrite++] = sp.pos.z - sp.vel.z * streakScale;

            // Head color (incandescent white-yellow)
            sparkColArr[cWrite++] = 1.0;
            sparkColArr[cWrite++] = 0.55 + heat * 0.45;
            sparkColArr[cWrite++] = heat * heat * 0.85;
            // Tail color (glowing ember orange-red)
            sparkColArr[cWrite++] = 0.98;
            sparkColArr[cWrite++] = 0.28 * heat;
            sparkColArr[cWrite++] = 0.04;
          } else {
            for (let k = 0; k < 6; k++) {
              sparkPosArr[pWrite++] = k % 3 === 1 ? -10 : 0;
              sparkColArr[cWrite++] = 0;
            }
          }
        }
        sparkGeom.attributes.position.needsUpdate = true;
        sparkGeom.attributes.color.needsUpdate = true;

        renderer.render(scene, camera);

        // Project 3D Learning Spatial Hotspot Pins cleanly onto screen at 60fps (zero React re-renders!)
        if (learnModeRef.current && !renderer.xr.isPresenting) {
          const cw = container.clientWidth;
          const ch = container.clientHeight;
          for (const pin of LEARN_SPATIAL_PINS) {
            const el = pinDomRefs.current[pin.id];
            if (!el) continue;
            pinProjVec.set(pin.world[0], pin.world[1], pin.world[2]).project(camera);
            const inFront = pinProjVec.z >= -1 && pinProjVec.z <= 1;
            const sx = (pinProjVec.x * 0.5 + 0.5) * cw;
            const sy = (-pinProjVec.y * 0.5 + 0.5) * ch;
            const visible = inFront && sx > 24 && sx < cw - 24 && sy > 58 && sy < ch - 84;
            if (visible) {
              el.style.opacity = "1";
              el.style.pointerEvents = "auto";
              el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
            } else {
              el.style.opacity = "0";
              el.style.pointerEvents = "none";
            }
          }
        }

        hudTimer += dt;
        if (hudTimer >= 0.14) {
          hudTimer = 0;
          const displayLayer = Math.min(totalLayers, curBlock.layerIndex + 1);
          if (hmiCanvasRef.current && hmiTextureRef.current) {
            drawTelemetryCanvas(
              hmiCanvasRef.current,
              cfg,
              exp,
              metricsRef.current,
              st,
              displayLayer
            );
            hmiTextureRef.current.needsUpdate = true;
          }
          onTelemetryChange({
            stage: st,
            substep: curBlock.substep,
            progress: progressRef.current,
            currentLayer: displayLayer,
            totalLayers,
            vectorIndex: currentVecIdx,
            totalLayerVectors: totalLayerVecs,
            o2Ppm,
            plateTempC,
            depowderFrac,
          });
        }
      });

      return () => {
        renderer.setAnimationLoop(null);
        resizeObserver.disconnect();
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        controls.dispose();
        brushedTex.dispose();
        nameplateTex.dispose();
        wallSignTex.dispose();
        furnaceTex.dispose();
        plumeTex.dispose();
        staticPowderTex.dispose();
        bedAlbedoTex.dispose();
        bedBumpTex.dispose();
        bedThermalTex.dispose();
        hmiTex.dispose();
        envRT.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, [onHardwareChange, onOpenDrawer, onStageChange, onTelemetryChange]);

    return (
      <div className="relative h-full w-full">
        <div ref={mountRef} className="h-full w-full" />

        {/* 3D World-Anchored Spatial Learning Hotspot Pins (Active in Learn Mode) */}
        {learnMode && (
          <div className="pointer-events-none absolute inset-0 z-15 overflow-hidden">
            {LEARN_SPATIAL_PINS.map((pin) => {
              const isActive = activeLearnPinId === pin.id;
              return (
                <button
                  key={pin.id}
                  ref={(node) => {
                    pinDomRefs.current[pin.id] = node;
                  }}
                  onClick={() => onSelectLearnPin?.(pin.id)}
                  style={{ opacity: 0 }}
                  className={`group absolute left-0 top-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-md backdrop-blur-md transition-colors ${
                    isActive
                      ? "border-orange-500 bg-slate-900/95 text-white shadow-orange-500/20"
                      : "border-slate-900/15 bg-white/90 text-slate-800 hover:border-orange-400 hover:bg-white"
                  }`}
                >
                  <span
                    className={`relative flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                      isActive ? "bg-orange-500 text-white" : "bg-slate-900 text-white"
                    }`}
                  >
                    {isActive && (
                      <span className="absolute inset-0 animate-ping rounded-full bg-orange-400 opacity-60" />
                    )}
                    <span className="relative">{pin.badge}</span>
                  </span>
                  <span className="whitespace-nowrap">{pin.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {hoveredHotspot && !learnMode && (
          <div
            className="pointer-events-none absolute z-20 rounded-full border border-slate-900/10 bg-white/92 px-3 py-1 text-xs font-medium text-slate-800 shadow-sm backdrop-blur-md"
            style={{
              left: Math.min(hoveredHotspot.x + 14, window.innerWidth - 320),
              top: Math.max(16, hoveredHotspot.y - 34),
            }}
          >
            {hoveredHotspot.label}
          </div>
        )}
      </div>
    );
  }
);

Mlab200RLabWebXR.displayName = "Mlab200RLabWebXR";
