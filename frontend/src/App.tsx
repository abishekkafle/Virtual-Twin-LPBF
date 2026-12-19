import { useCallback, useEffect, useRef, useState } from "react";
import {
  Cpu,
  Flame,
  Glasses,
  GraduationCap,
  Grid3X3,
  Layers,
  PackagePlus,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "./api";
import { AiLabDrawer } from "./components/AiLabDrawer";
import { AnsysStudio } from "./components/AnsysStudio";
import { DoeProcessMap } from "./components/DoeProcessMap";
import { DragDropLabTray, type LabDragItem } from "./components/DragDropLabTray";
import { ExperimentDrawer } from "./components/ExperimentDrawer";
import { LabCalibrationCard } from "./components/LabCalibrationCard";
import { LearnLpbfDrawer, LEARN_STATIONS } from "./components/LearnLpbfDrawer";
import {
  type CameraPresetId,
  type LearnPinId,
  type LiveProcessTelemetry,
  type Mlab200RLabHandle,
  Mlab200RLabWebXR,
  type XRSupportStatus,
} from "./components/Mlab200RLabWebXR";
import { ThermalCanvas } from "./components/ThermalCanvas";
import type {
  AnsysJobDTO,
  AnsysJobResultDTO,
  BuildModuleSize,
  EnvironmentReport,
  InertGasType,
  MaterialDTO,
  MlabHardwareState,
  PartGeometryId,
  PartSpecDTO,
  ProcessStage,
  RecoaterBladeType,
  ScanStrategy,
  SimulationConfig,
  SimulationResponse,
  StlMeshDTO,
} from "./types";
import { formatSci, REGIME_META } from "./utils/colormap";

type DrawerId = "ai" | "learn" | "experiment" | "thermal" | "doe" | "ansys" | "options" | null;

const DEFAULT_CONFIG: SimulationConfig = {
  name: "mlab200r_lab_experiment",
  description: "Concept Laser Mlab 200R — Complete LPBF Laboratory Experiment",
  backend: "analytical",
  material: "Ti-6Al-4V",
  laser: {
    power_w: 180,
    num_lasers: 1,
    scan_speed_mm_s: 900,
    beam_diameter_um: 75,
    absorptivity: 0.38,
    heat_source_model: "goldak",
    penetration_depth_um: null,
  },
  process: {
    layer_thickness_um: 25,
    hatch_spacing_um: 85,
    preheat_temp_k: 353.15,
    ambient_temp_k: 298.15,
    convection_coeff_w_m2k: 15,
    emissivity: 0.35,
    powder_porosity: 0.45,
  },
  scan: {
    part_geometry: "overhang_bridge",
    strategy: "island",
    include_contour: true,
    island_size_mm: 4.5,
    track_length_mm: 2.2,
    num_tracks: 4,
    num_layers: 10,
    layer_rotation_deg: 67,
    dwell_time_ms: 0.2,
    inter_layer_dwell_s: 5.0,
  },
  domain: {
    length_mm: 3.0,
    width_mm: 1.8,
    substrate_height_mm: 0.8,
    fine_mesh_um: 25,
    coarse_mesh_um: 100,
    time_step_us: 25,
  },
  ansys: {
    nproc: 4,
    launch_gui: false,
    export_apdl_only: true,
    fidelity: "fast",
    element_type: "SOLID70",
    use_birth_death: true,
    cleanup_on_exit: true,
    exec_file: null,
    additional_switches: "-smp",
  },
  additive: {
    simulation_type: "single_bead",
    bead_length_mm: 1.2,
    sample_size_mm: 1.0,
    host: "localhost",
    port: 50052,
    export_manifest_only: true,
  },
};

const INITIAL_HARDWARE: MlabHardwareState = {
  buildModule: "100x100x100",
  inertGas: "Ar",
  recoaterBlade: "Silicone Lip",
  o2Ppm: 72,
  chamberPressureMbar: 14.2,
  gasFlowLMin: 0.72,
  doorLocked: true,
  doorOpen: false,
  drawerPulled: false,
  showHandlingStation: true,
  showLabRoom: true,
  chamberLightOn: true,
  safetyTintOn: true,
};

const INITIAL_TELEMETRY: LiveProcessTelemetry = {
  stage: "IDLE",
  substep: "purge",
  progress: 0,
  currentLayer: 1,
  totalLayers: 10,
  vectorIndex: 0,
  totalLayerVectors: 0,
  o2Ppm: 20900,
  plateTempC: 24,
  depowderFrac: 0,
};

export default function App() {
  const sceneRef = useRef<Mlab200RLabHandle | null>(null);
  const [config, setConfig] = useState<SimulationConfig>(DEFAULT_CONFIG);
  const [hardware, setHardware] = useState<MlabHardwareState>(INITIAL_HARDWARE);
  const [stage, setStage] = useState<ProcessStage>("IDLE");
  const [telemetry, setTelemetry] = useState<LiveProcessTelemetry>(INITIAL_TELEMETRY);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(2);
  const [depowderPreview, setDepowderPreview] = useState<boolean>(false);
  const [opticsCutaway, setOpticsCutaway] = useState<boolean>(false);
  const [activeLearnPinId, setActiveLearnPinId] = useState<LearnPinId>("argon");
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>("lab");
  const [openDrawer, setOpenDrawer] = useState<DrawerId>(null);
  const [tuneOpen, setTuneOpen] = useState<boolean>(false);
  const [labTrayOpen, setLabTrayOpen] = useState<boolean>(false);
  const [draggingItem, setDraggingItem] = useState<LabDragItem | null>(null);
  const [isExternalFileDrag, setIsExternalFileDrag] = useState<boolean>(false);
  const [dropToast, setDropToast] = useState<string | null>(null);

  const [xrStatus, setXrStatus] = useState<XRSupportStatus>({
    vrSupported: false,
    arSupported: false,
    inXR: false,
    xrMode: null,
  });

  const [env, setEnv] = useState<EnvironmentReport | null>(null);
  const [materials, setMaterials] = useState<MaterialDTO[]>([]);
  const [parts, setParts] = useState<PartSpecDTO[]>([]);
  const [simResult, setSimResult] = useState<SimulationResponse | null>(null);
  const [customStlMesh, setCustomStlMesh] = useState<StlMeshDTO | null>(null);
  const [stlUploading, setStlUploading] = useState<boolean>(false);
  const stlSourceRef = useRef<File | "sample" | null>(null);
  const stlRotRef = useRef<{ x: number; y: number; z: number }>({ x: 0, y: 0, z: 0 });

  const [ansysJob, setAnsysJob] = useState<AnsysJobDTO | null>(null);
  const [ansysResult, setAnsysResult] = useState<AnsysJobResultDTO | null>(null);
  const [physicsSource, setPhysicsSource] = useState<"analytical" | "ansys">("analytical");
  const [feaFrameIdx, setFeaFrameIdx] = useState<number>(0);
  const [feaPlaying, setFeaPlaying] = useState<boolean>(false);

  const debounceRef = useRef<number | null>(null);

  // Poll active async ANSYS FEA job until completion/failure
  useEffect(() => {
    if (!ansysJob || (ansysJob.status !== "queued" && ansysJob.status !== "running")) {
      return;
    }
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const fresh = await api.getAnsysJob(ansysJob.job_id);
          setAnsysJob(fresh);
          if (fresh.status === "completed" && fresh.result) {
            setAnsysResult(fresh.result);
            setPhysicsSource("ansys");
            const frameCount = fresh.result.transient_frames?.length ?? 0;
            setFeaFrameIdx(0);
            setFeaPlaying(frameCount > 1);
          }
        } catch {
          // ignore transient poll error
        }
      })();
    }, 900);
    return () => window.clearInterval(timer);
  }, [ansysJob]);

  const handleSubmitAnsysJob = async (backend: "pymapdl" | "pyadditive") => {
    try {
      const job = await api.submitAnsysJob(config, backend);
      setAnsysJob(job);
    } catch (err) {
      setAnsysJob({
        job_id: "err",
        backend,
        case_name: config.name,
        material: config.material,
        fidelity: config.ansys.fidelity ?? "fast",
        status: "failed",
        progress_pct: 0,
        message: "Failed to submit ANSYS job.",
        logs: [],
        elapsed_s: 0,
        error: err instanceof Error ? err.message : "Unknown submission error",
      });
    }
  };

  const handleCancelAnsysJob = async () => {
    if (!ansysJob) return;
    try {
      await api.cancelAnsysJob(ansysJob.job_id);
    } catch {
      // ignore
    }
  };

  // Animate real ANSYS MAPDL transient SET,1..N frames on 3D powder bed & 2D thermal canvas
  useEffect(() => {
    const frames = ansysResult?.transient_frames;
    if (!feaPlaying || physicsSource !== "ansys" || !frames || frames.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setFeaFrameIdx((prev) => (prev + 1) % frames.length);
    }, 240);
    return () => window.clearInterval(timer);
  }, [feaPlaying, physicsSource, ansysResult]);

  const handleInspectFeaResult = (res: AnsysJobResultDTO) => {
    setAnsysResult(res);
    setPhysicsSource("ansys");
    setFeaFrameIdx(0);
    setFeaPlaying((res.transient_frames?.length ?? 0) > 1);
    setOpenDrawer("thermal");
    selectCamera("meltpool");
  };

  const executeSimulation = useCallback(async (cfg: SimulationConfig) => {
    try {
      const res = await api.runSimulation(cfg);
      setSimResult(res);
    } catch {
      // keep previous valid state
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [e, mats, pts] = await Promise.all([
          api.getEnvironment(),
          api.getMaterials(),
          api.getParts(),
        ]);
        setEnv(e);
        setMaterials(mats);
        setParts(pts);
      } catch {
        // ignore startup metadata error
      }
      await executeSimulation(DEFAULT_CONFIG);
    })();
  }, [executeSimulation]);

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void executeSimulation({ ...config, backend: "analytical" });
    }, 160);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [config, executeSimulation]);

  const selectCamera = (preset: CameraPresetId) => {
    setCameraPreset(preset);
    if (preset === "optics") {
      setOpticsCutaway(true);
    } else if (preset === "lab" || preset === "machine" || preset === "part") {
      setOpticsCutaway(false);
    }
    if (preset === "part") {
      setHardware((h) => ({ ...h, drawerPulled: true, doorOpen: false }));
      setDepowderPreview(true);
    } else if ((preset === "lab" || preset === "machine") && stage === "IDLE") {
      setHardware((h) => ({ ...h, drawerPulled: false }));
    }
    sceneRef.current?.setCameraPreset(preset);
  };

  const handleApplyLearnPreset = (patch: {
    material?: string;
    power_w?: number;
    scan_speed_mm_s?: number;
    layer_thickness_um?: number;
    hatch_spacing_um?: number;
    strategy?: ScanStrategy;
    part_geometry?: PartGeometryId;
    coupled_structural?: boolean;
  }) => {
    const foundMat = patch.material ? materials.find((m) => m.name === patch.material) : undefined;
    setPhysicsSource("analytical");
    setConfig((prev) => ({
      ...prev,
      material: patch.material ?? prev.material,
      laser: {
        ...prev.laser,
        power_w: patch.power_w ?? prev.laser.power_w,
        scan_speed_mm_s: patch.scan_speed_mm_s ?? prev.laser.scan_speed_mm_s,
        absorptivity: foundMat ? foundMat.default_absorptivity : prev.laser.absorptivity,
      },
      process: {
        ...prev.process,
        layer_thickness_um: patch.layer_thickness_um ?? prev.process.layer_thickness_um,
        hatch_spacing_um: patch.hatch_spacing_um ?? prev.process.hatch_spacing_um,
      },
      scan: {
        ...prev.scan,
        strategy: patch.strategy ?? prev.scan.strategy,
        part_geometry: patch.part_geometry ?? prev.scan.part_geometry,
      },
      ansys: {
        ...prev.ansys,
        coupled_structural: patch.coupled_structural ?? prev.ansys.coupled_structural,
      },
    }));
  };

  const handleSelectLearnPin = useCallback(
    (pinId: LearnPinId) => {
      setActiveLearnPinId(pinId);
      setOpenDrawer("learn");
      const spec = LEARN_STATIONS.find((s) => s.id === pinId);
      if (!spec) return;
      if (pinId === "optics") {
        setOpticsCutaway(true);
        setDepowderPreview(false);
        setHardware((h) => ({ ...h, drawerPulled: false }));
        sceneRef.current?.jumpToStage("BUILD");
      } else if (pinId === "meltpool") {
        setOpticsCutaway(false);
        setDepowderPreview(false);
        setHardware((h) => ({ ...h, drawerPulled: false }));
        sceneRef.current?.jumpToStage("BUILD");
      } else if (pinId === "drawer") {
        setOpticsCutaway(false);
        setDepowderPreview(true);
        setHardware((h) => ({ ...h, drawerPulled: true, doorOpen: false }));
      } else {
        setOpticsCutaway(false);
        setDepowderPreview(false);
      }
      setCameraPreset(spec.camera);
      sceneRef.current?.setCameraPreset(spec.camera);
    },
    []
  );

  const toggleRun = () => {
    if (stage === "E_STOP") {
      setStage("IDLE");
      return;
    }
    const running =
      stage === "PURGE" ||
      stage === "PREHEAT" ||
      stage === "BUILD" ||
      stage === "COOLDOWN" ||
      stage === "DEPOWDER";
    if (running) {
      sceneRef.current?.pauseExperiment();
      return;
    }
    setPhysicsSource("analytical");
    setDepowderPreview(false);
    sceneRef.current?.startExperiment();
    if (cameraPreset === "lab" || cameraPreset === "part") {
      selectCamera("chamber");
    }
  };

  const handleMaterialChange = (matName: string) => {
    const found = materials.find((m) => m.name === matName);
    setConfig((prev) => ({
      ...prev,
      material: matName,
      laser: {
        ...prev.laser,
        absorptivity: found ? found.default_absorptivity : prev.laser.absorptivity,
      },
    }));
  };

  const handlePartChange = (partId: PartGeometryId) => {
    const spec = parts.find((p) => p.id === partId);
    setConfig((prev) => ({
      ...prev,
      name: `mlab200r_${partId}`,
      scan: {
        ...prev.scan,
        part_geometry: partId,
        num_layers: spec?.default_layers ?? prev.scan.num_layers,
      },
    }));
  };

  const handleInspectDoePoint = (powerW: number, speedMmS: number, matName: string) => {
    setConfig((prev) => ({
      ...prev,
      material: matName,
      laser: { ...prev.laser, power_w: Math.min(200, powerW), scan_speed_mm_s: speedMmS },
    }));
    setOpenDrawer("thermal");
  };

  const handleHardwarePatch = useCallback((patch: Partial<MlabHardwareState>) => {
    setHardware((prev) => ({ ...prev, ...patch }));
  }, []);

  const showToast = useCallback((msg: string) => {
    setDropToast(msg);
    window.setTimeout(() => {
      setDropToast((curr) => (curr === msg ? null : curr));
    }, 2800);
  }, []);

  const applyUploadedStl = useCallback(
    async (summary: {
      stl_id: string;
      name: string;
      footprint_x_mm: number;
      footprint_y_mm: number;
      height_mm: number;
      overhang_area_pct: number;
    }) => {
      const meshData = await api.getStlMesh(summary.stl_id);
      setCustomStlMesh(meshData);
      setPhysicsSource("analytical");
      setConfig((prev) => ({
        ...prev,
        name: `mlab200r_stl_${summary.stl_id}`,
        scan: {
          ...prev.scan,
          part_geometry: "custom_stl",
          custom_stl_id: summary.stl_id,
          num_layers: 14,
        },
      }));
      setDepowderPreview(true);
      setHardware((h) => ({ ...h, drawerPulled: true, doorOpen: false }));
      setCameraPreset("part");
      sceneRef.current?.setCameraPreset("part");
      setOpenDrawer("experiment");
      showToast(
        `Sliced ${summary.name} (${summary.footprint_x_mm}×${summary.footprint_y_mm}×${summary.height_mm} mm, ${summary.overhang_area_pct.toFixed(1)}% overhang)`
      );
    },
    [showToast]
  );

  const handleUploadStlFile = useCallback(
    async (file: File, rot = { x: 0, y: 0, z: 0 }) => {
      setStlUploading(true);
      try {
        stlSourceRef.current = file;
        stlRotRef.current = rot;
        const summary = await api.uploadStl(file, {
          filename: file.name,
          auto_fit_module: hardware.buildModule,
          rot_x: rot.x,
          rot_y: rot.y,
          rot_z: rot.z,
        });
        await applyUploadedStl(summary);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not slice STL file");
      } finally {
        setStlUploading(false);
      }
    },
    [hardware.buildModule, applyUploadedStl, showToast]
  );

  const handleLoadSampleStl = useCallback(
    async (rot = { x: 0, y: 0, z: 0 }) => {
      setStlUploading(true);
      try {
        stlSourceRef.current = "sample";
        stlRotRef.current = rot;
        const summary = await api.loadSampleStl({
          auto_fit_module: hardware.buildModule,
          rot_x: rot.x,
          rot_y: rot.y,
          rot_z: rot.z,
        });
        await applyUploadedStl(summary);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not load sample STL");
      } finally {
        setStlUploading(false);
      }
    },
    [hardware.buildModule, applyUploadedStl, showToast]
  );

  const handleRotateStl = useCallback(
    (axis: "x" | "y" | "z") => {
      const next = {
        ...stlRotRef.current,
        [axis]: (stlRotRef.current[axis] + 90) % 360,
      };
      if (stlSourceRef.current instanceof File) {
        void handleUploadStlFile(stlSourceRef.current, next);
      } else {
        void handleLoadSampleStl(next);
      }
    },
    [handleUploadStlFile, handleLoadSampleStl]
  );

  const handleDropLabItem = useCallback(
    (item: LabDragItem) => {
      setPhysicsSource("analytical");
      if (item.kind === "powder") {
        const found = materials.find((m) => m.name === item.material);
        setConfig((prev) => ({
          ...prev,
          material: item.material,
          laser: {
            ...prev.laser,
            absorptivity: found ? found.default_absorptivity : prev.laser.absorptivity,
          },
        }));
        setHardware((h) => ({ ...h, inertGas: item.gas }));
        showToast(`Loaded ${item.label} (${item.material}) into Mlab 200R dosing chamber`);
      } else if (item.kind === "part") {
        if (item.partId === "custom_stl") {
          void handleLoadSampleStl();
          setDraggingItem(null);
          setIsExternalFileDrag(false);
          return;
        }
        const spec = parts.find((p) => p.id === item.partId);
        setConfig((prev) => ({
          ...prev,
          name: `mlab200r_${item.partId}`,
          scan: {
            ...prev.scan,
            part_geometry: item.partId,
            num_layers: spec?.default_layers ?? prev.scan.num_layers,
          },
        }));
        setDepowderPreview(false);
        sceneRef.current?.setCameraPreset("chamber");
        setCameraPreset("chamber");
        showToast(`Mounted ${item.label} onto Mlab 200R build plate`);
      } else if (item.kind === "blade") {
        setHardware((h) => ({ ...h, recoaterBlade: item.blade }));
        sceneRef.current?.setCameraPreset("chamber");
        setCameraPreset("chamber");
        showToast(`Installed ${item.label} recoater blade`);
      } else if (item.kind === "gas") {
        setHardware((h) => ({ ...h, inertGas: item.gas }));
        sceneRef.current?.jumpToStage("PURGE");
        showToast(`Connected ${item.label} — purging chamber below 100 ppm O₂`);
      } else if (item.kind === "strategy") {
        setConfig((prev) => ({
          ...prev,
          scan: { ...prev.scan, strategy: item.strategy },
        }));
        showToast(`Loaded ${item.label} scanning strategy`);
      }
      setDraggingItem(null);
      setIsExternalFileDrag(false);
    },
    [materials, parts, showToast]
  );

  const handleViewportDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsExternalFileDrag(false);
    const rawItem = e.dataTransfer.getData("application/x-lpbf-item");
    if (rawItem) {
      try {
        const parsed = JSON.parse(rawItem) as LabDragItem;
        handleDropLabItem(parsed);
        return;
      } catch {
        // fall through
      }
    }
    if (draggingItem) {
      handleDropLabItem(draggingItem);
      return;
    }
    const file = e.dataTransfer.files?.[0];
    if (file && /\.stl$/i.test(file.name)) {
      await handleUploadStlFile(file);
      return;
    }
    if (file && /\.(ya?ml)$/i.test(file.name)) {
      try {
        const text = await file.text();
        const parsedCfg = await api.parseYamlConfig(text);
        setConfig(parsedCfg);
        setPhysicsSource("analytical");
        showToast(`Loaded YAML config: ${file.name}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not parse YAML file");
      }
    }
  };

  const handleOpenDrawerFrom3D = useCallback((drawer: "experiment" | "thermal") => {
    setOpenDrawer(drawer);
  }, []);

  const isRunning =
    stage === "PURGE" ||
    stage === "PREHEAT" ||
    stage === "BUILD" ||
    stage === "COOLDOWN" ||
    stage === "DEPOWDER";

  const feaFrames = ansysResult?.transient_frames ?? [];
  const activeFeaFrame =
    physicsSource === "ansys" && feaFrames.length > 0
      ? feaFrames[Math.min(feaFrameIdx, feaFrames.length - 1)]
      : null;

  const activeTopField =
    activeFeaFrame?.top_surface_field ??
    (physicsSource === "ansys" && ansysResult?.top_surface_field
      ? ansysResult.top_surface_field
      : simResult?.top_surface_field ?? null);
  const activeCsField =
    physicsSource === "ansys" && ansysResult?.cross_section_field
      ? ansysResult.cross_section_field
      : simResult?.cross_section_field ?? null;
  const metrics =
    physicsSource === "ansys" && ansysResult?.metrics
      ? ansysResult.metrics
      : simResult?.metrics ?? null;
  const activePorosity =
    physicsSource === "ansys" && ansysResult?.porosity
      ? ansysResult.porosity
      : simResult?.porosity ?? null;
  const experiment = simResult?.experiment ?? null;
  const regimeMeta = metrics ? REGIME_META[metrics.regime] : null;

  const statusDotColor =
    stage === "E_STOP"
      ? "bg-rose-500"
      : stage === "BUILD"
        ? "bg-orange-500 animate-pulse"
        : stage === "PURGE" || stage === "PREHEAT"
          ? "bg-sky-500"
          : stage === "DEPOWDER" || stage === "COMPLETE"
            ? "bg-emerald-500"
            : "bg-slate-400";

  const liveStatusText =
    stage === "E_STOP"
      ? "E-Stop"
      : stage === "PURGE"
        ? `Purging · O₂ ${telemetry.o2Ppm} ppm`
        : stage === "PREHEAT"
          ? `Preheating · ${telemetry.plateTempC.toFixed(0)} °C`
          : stage === "BUILD"
            ? `${telemetry.substep === "recoat" ? "Recoating" : "Lasing"} · L${telemetry.currentLayer}/${telemetry.totalLayers}`
            : stage === "COOLDOWN"
              ? "Cooldown"
              : stage === "DEPOWDER"
                ? "Depowdering"
                : stage === "COMPLETE"
                  ? "Part Complete"
                  : stage === "PAUSED"
                    ? `Paused · L${telemetry.currentLayer}/${telemetry.totalLayers}`
                    : "Ready";

  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-[#edf0f4] text-slate-900 select-none"
      onDragOver={(e) => {
        e.preventDefault();
        if (!draggingItem && e.dataTransfer.types.includes("Files")) {
          setIsExternalFileDrag(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsExternalFileDrag(false);
      }}
      onDrop={(e) => void handleViewportDrop(e)}
    >
      {/* FULL-VIEWPORT 3D LPBF CLEANROOM LAB & WEBXR MLAB 200R STAGE */}
      <Mlab200RLabWebXR
        ref={sceneRef}
        config={config}
        hardware={hardware}
        experiment={experiment}
        customStlMesh={customStlMesh}
        metrics={metrics}
        ansysTopField={activeFeaFrame?.top_surface_field ?? ansysResult?.top_surface_field ?? null}
        showAnsysField={
          physicsSource === "ansys" &&
          Boolean(activeFeaFrame?.top_surface_field ?? ansysResult?.top_surface_field)
        }
        opticsCutaway={opticsCutaway}
        learnMode={openDrawer === "learn"}
        activeLearnPinId={activeLearnPinId}
        liquidusTempK={
          ansysResult?.material.liquidus_temp_k ?? simResult?.material.liquidus_temp_k ?? 1928
        }
        stage={stage}
        playbackSpeed={playbackSpeed}
        depowderPreview={depowderPreview}
        onStageChange={setStage}
        onHardwareChange={handleHardwarePatch}
        onOpenDrawer={handleOpenDrawerFrom3D}
        onSelectLearnPin={handleSelectLearnPin}
        onXRSupportChange={setXrStatus}
        onTelemetryChange={setTelemetry}
      />

      {/* SURFACE 1: GRAND MINIMAL TOP HEADER */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-4 px-5 py-4 sm:px-8 sm:py-5">
        {/* Architectural Brand & Live Machine State */}
        <button
          onClick={() => setOpenDrawer(openDrawer === "experiment" ? null : "experiment")}
          className="pointer-events-auto flex items-center gap-3 rounded-full border border-slate-900/8 bg-white/80 px-4 py-2 shadow-[0_10px_30px_-14px_rgba(15,23,42,0.18)] backdrop-blur-2xl transition hover:bg-white/95"
          title="Open Studio Build & Scan Inspector"
        >
          <span className={`h-2 w-2 rounded-full ${statusDotColor}`} />
          <span className="text-[13.5px] font-semibold tracking-tight text-slate-900">
            Mlab 200R
          </span>
          <span className="h-3.5 w-px bg-slate-200/90" />
          <span className="text-[12px] font-medium text-slate-500 tabular-nums">
            {liveStatusText}
          </span>
        </button>

        {/* Center Camera Rail */}
        <nav className="pointer-events-auto hidden items-center gap-0.5 rounded-full border border-slate-900/8 bg-white/80 p-1 shadow-[0_10px_30px_-14px_rgba(15,23,42,0.18)] backdrop-blur-2xl lg:flex">
          {(
            [
              ["lab", "Lab"],
              ["machine", "Printer"],
              ["chamber", "Chamber"],
              ["meltpool", "Melt Pool"],
              ["optics", "Optics"],
              ["part", "Part"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => selectCamera(id)}
              className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
                cameraPreset === id
                  ? "bg-slate-900 text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-950"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Right: Calm 4-Mode Studio Switcher + Quiet Supplies & WebXR */}
        <div className="pointer-events-auto flex items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-full border border-slate-900/8 bg-white/80 p-1 shadow-[0_10px_30px_-14px_rgba(15,23,42,0.18)] backdrop-blur-2xl">
            {(
              [
                [
                  "studio",
                  "Studio",
                  "Build, STL Slicer, Thermal Maps, DOE & Machine Options",
                  Layers,
                  openDrawer === "experiment" ||
                    openDrawer === "thermal" ||
                    openDrawer === "doe" ||
                    openDrawer === "options",
                  () =>
                    setOpenDrawer(
                      openDrawer === "experiment" ||
                        openDrawer === "thermal" ||
                        openDrawer === "doe" ||
                        openDrawer === "options"
                        ? null
                        : "experiment"
                    ),
                ],
                [
                  "ai",
                  "AI Lab",
                  "AI Adaptive Scan & Bayesian Optimizer",
                  Sparkles,
                  openDrawer === "ai",
                  () => setOpenDrawer(openDrawer === "ai" ? null : "ai"),
                ],
                [
                  "learn",
                  "Learn",
                  "Learn LPBF — Interactive 3D Lab Curriculum",
                  GraduationCap,
                  openDrawer === "learn",
                  () => setOpenDrawer(openDrawer === "learn" ? null : "learn"),
                ],
                [
                  "ansys",
                  "ANSYS",
                  "Live ANSYS 2023 R1 FEA (PyMAPDL / PyAdditive)",
                  Cpu,
                  openDrawer === "ansys",
                  () => setOpenDrawer(openDrawer === "ansys" ? null : "ansys"),
                ],
              ] as const
            ).map(([key, label, title, Icon, active, onClick]) => (
              <button
                key={key}
                onClick={onClick}
                title={title}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition ${
                  active
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-950"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-0.5 rounded-full border border-slate-900/8 bg-white/80 p-1 shadow-[0_10px_30px_-14px_rgba(15,23,42,0.18)] backdrop-blur-2xl">
            <button
              onClick={() => setLabTrayOpen((o) => !o)}
              title="Drag & Drop Lab Supplies (Powders, Parts, Blades, Gas)"
              className={`rounded-full p-2 transition ${
                labTrayOpen
                  ? "bg-orange-600 text-white"
                  : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-950"
              }`}
            >
              <PackagePlus className="h-3.5 w-3.5" />
            </button>
            {xrStatus.inXR ? (
              <button
                onClick={() => void sceneRef.current?.exitXR()}
                className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-2.5 py-1.5 text-[12px] font-medium text-white"
              >
                <Glasses className="h-3.5 w-3.5" />
                Exit XR
              </button>
            ) : xrStatus.vrSupported ? (
              <button
                onClick={() => void sceneRef.current?.enterXR("immersive-vr")}
                title="Enter Immersive VR"
                className="rounded-full p-2 text-slate-700 hover:bg-slate-100"
              >
                <Glasses className="h-3.5 w-3.5" />
              </button>
            ) : xrStatus.arSupported ? (
              <button
                onClick={() => void sceneRef.current?.enterXR("immersive-ar")}
                title="Enter Immersive AR"
                className="rounded-full p-2 text-orange-600 hover:bg-orange-50"
              >
                <Glasses className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                onClick={() => selectCamera(cameraPreset === "lab" ? "machine" : "lab")}
                title="WebXR ready — WASD + Q/E + Mouse on desktop"
                className="rounded-full p-2 text-slate-600 hover:bg-slate-100/80 hover:text-slate-950"
              >
                <Glasses className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Whisper-Quiet Corner Hint (Bottom-Left) */}
      {!labTrayOpen && (
        <div className="pointer-events-none fixed bottom-7 left-7 z-10 hidden text-[11px] font-medium tracking-tight text-slate-400/90 2xl:block">
          Drag to orbit · Scroll to zoom · Drop .stl or .yaml
        </div>
      )}

      {/* LEFT FROSTED-GLASS DRAG & DROP LAB TRAY */}
      {labTrayOpen && (
        <DragDropLabTray
          config={config}
          currentBlade={hardware.recoaterBlade}
          currentGas={hardware.inertGas}
          onDragStartItem={setDraggingItem}
          onDragEndItem={() => setDraggingItem(null)}
          onDropItem={handleDropLabItem}
          onClose={() => setLabTrayOpen(false)}
        />
      )}

      {/* 3D VIEWPORT DROP TARGET HALO (Shown only while dragging!) */}
      {(draggingItem || isExternalFileDrag) && (
        <div className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center">
          <div className="rounded-3xl border-2 border-dashed border-orange-500 bg-white/80 px-7 py-5 text-center shadow-2xl shadow-orange-500/15 backdrop-blur-md">
            <div className="text-sm font-semibold text-slate-900">
              {draggingItem
                ? `Drop "${draggingItem.label}" onto Mlab 200R`
                : "Drop .STL CAD Model or .YAML Config onto Mlab 200R"}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {draggingItem?.kind === "powder"
                ? "Loads powder grade into dosing chamber & updates absorptivity"
                : draggingItem?.kind === "part"
                  ? "Slices geometry & mounts onto 100×100 mm build plate"
                  : draggingItem?.kind === "blade"
                    ? "Installs blade onto recoater carriage"
                    : draggingItem?.kind === "gas"
                      ? "Connects cylinder & starts live inert chamber O₂ purge"
                      : draggingItem?.kind === "strategy"
                        ? "Applies scan vector strategy to layer slicer & ANSYS FEA"
                        : "Slices .STL mesh onto the build plate or loads .YAML process parameters"}
            </div>
          </div>
        </div>
      )}

      {/* DROP CONFIRMATION TOAST */}
      {dropToast && (
        <div className="pointer-events-none fixed left-1/2 top-18 z-40 -translate-x-1/2 rounded-full border border-emerald-200 bg-white/95 px-4 py-1.5 text-xs font-medium text-emerald-800 shadow-lg backdrop-blur-md">
          {dropToast}
        </div>
      )}

      {/* SURFACE 2: SCULPTURAL MINIMAL BOTTOM CONSOLE + ON-DEMAND LASER POPOVER */}
      <footer className="pointer-events-none fixed inset-x-0 bottom-6 z-20 flex flex-col items-center gap-2.5 px-4">
        {tuneOpen && (
          <div className="pointer-events-auto w-full max-w-[460px] rounded-3xl border border-slate-900/8 bg-white/92 p-4 shadow-[0_24px_60px_-18px_rgba(15,23,42,0.24)] backdrop-blur-2xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Mlab 200R Laser &amp; Layer Parameters
              </span>
              <span className="text-[11px] font-semibold text-slate-700 tabular-nums">
                VED{" "}
                {(
                  config.laser.power_w /
                  (config.laser.scan_speed_mm_s *
                    (config.process.hatch_spacing_um * 1e-3) *
                    (config.process.layer_thickness_um * 1e-3))
                ).toFixed(1)}{" "}
                J/mm³
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-5 gap-y-3 text-xs tabular-nums">
              <label className="space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Laser Power</span>
                  <strong className="text-slate-900">{config.laser.power_w} W</strong>
                </div>
                <input
                  type="range"
                  min={20}
                  max={200}
                  step={5}
                  value={config.laser.power_w}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      laser: { ...p.laser, power_w: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Scan Speed</span>
                  <strong className="text-slate-900">{config.laser.scan_speed_mm_s} mm/s</strong>
                </div>
                <input
                  type="range"
                  min={200}
                  max={2500}
                  step={50}
                  value={config.laser.scan_speed_mm_s}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      laser: { ...p.laser, scan_speed_mm_s: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Hatch Spacing</span>
                  <strong className="text-slate-900">{config.process.hatch_spacing_um} µm</strong>
                </div>
                <input
                  type="range"
                  min={50}
                  max={140}
                  step={5}
                  value={config.process.hatch_spacing_um}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      process: { ...p.process, hatch_spacing_um: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Layer Thickness</span>
                  <strong className="text-slate-900">{config.process.layer_thickness_um} µm</strong>
                </div>
                <input
                  type="range"
                  min={15}
                  max={50}
                  step={5}
                  value={config.process.layer_thickness_um}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      process: { ...p.process, layer_thickness_um: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </label>
            </div>
          </div>
        )}

        <div className="pointer-events-auto relative overflow-hidden rounded-2xl border border-slate-900/8 bg-white/84 shadow-[0_20px_50px_-16px_rgba(15,23,42,0.22)] backdrop-blur-2xl sm:rounded-full">
          <div className="h-[2px] w-full bg-slate-200/60">
            <div
              className="h-full bg-orange-600 transition-all duration-150"
              style={{ width: `${Math.round(telemetry.progress * 100)}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-5">
            <div className="flex items-center gap-1">
              <button
                onClick={toggleRun}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-semibold text-white transition ${
                  stage === "E_STOP"
                    ? "bg-rose-600 hover:bg-rose-500"
                    : isRunning
                      ? "bg-orange-600 hover:bg-orange-500"
                      : "bg-slate-900 hover:bg-slate-800"
                }`}
              >
                {isRunning ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    Pause
                  </>
                ) : stage === "E_STOP" ? (
                  "Reset"
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Run
                  </>
                )}
              </button>
              <button
                onClick={() => {
                  setDepowderPreview(false);
                  sceneRef.current?.resetExperiment();
                }}
                title="Reset build"
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-900"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="hidden h-5 w-px bg-slate-200/80 sm:block" />

            <select
              value={config.scan.part_geometry}
              onChange={(e) => {
                const nextId = e.target.value as PartGeometryId;
                if (nextId === "custom_stl" && !config.scan.custom_stl_id) {
                  void handleLoadSampleStl();
                  return;
                }
                handlePartChange(nextId);
              }}
              aria-label="Part Geometry"
              className="rounded-full border border-transparent bg-slate-100/80 px-3 py-1.5 text-[12px] font-medium text-slate-800 transition hover:bg-slate-200/70 focus:border-slate-300 focus:outline-none"
            >
              {(parts.length > 0
                ? parts
                : [
                    { id: "overhang_bridge", name: "Overhang Bridge" },
                    { id: "density_cube", name: "Density Cube" },
                    { id: "tensile_bar", name: "ASTM Tensile Bar" },
                    { id: "hollow_cylinder", name: "Thin-Wall Ring" },
                    { id: "single_pad", name: "Mesoscale Pad" },
                  ]
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="custom_stl">
                {customStlMesh ? `STL: ${customStlMesh.summary.name}` : "Custom .STL CAD..."}
              </option>
            </select>

            <select
              value={config.scan.strategy}
              onChange={(e) =>
                setConfig((p) => ({
                  ...p,
                  scan: { ...p.scan, strategy: e.target.value as ScanStrategy },
                }))
              }
              aria-label="Scanning Strategy"
              className="rounded-full border border-transparent bg-slate-100/80 px-3 py-1.5 text-[12px] font-medium text-slate-800 transition hover:bg-slate-200/70 focus:border-slate-300 focus:outline-none"
            >
              <option value="ai_adaptive">AI Adaptive</option>
              <option value="island">Island (CL)</option>
              <option value="meander">Meander</option>
              <option value="stripe">Stripe</option>
              <option value="contour_hatch">Contour + Hatch</option>
            </select>

            <select
              value={config.material}
              onChange={(e) => handleMaterialChange(e.target.value)}
              aria-label="Material"
              className="rounded-full border border-transparent bg-slate-100/80 px-3 py-1.5 text-[12px] font-medium text-slate-800 transition hover:bg-slate-200/70 focus:border-slate-300 focus:outline-none"
            >
              {(materials.length > 0
                ? materials.map((m) => m.name)
                : ["Ti-6Al-4V", "IN718", "SS316L", "AlSi10Mg"]
              ).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <div className="hidden h-5 w-px bg-slate-200/80 sm:block" />

            {/* On-Demand Laser Power & Speed Tuning Pill */}
            <button
              onClick={() => setTuneOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition tabular-nums ${
                tuneOpen
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100/80 text-slate-800 hover:bg-slate-200/70"
              }`}
              title="Tune laser power, scan speed, hatch spacing, and layer thickness"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 opacity-75" />
              <span>{config.laser.power_w} W</span>
              <span className="opacity-40">·</span>
              <span>{config.laser.scan_speed_mm_s} mm/s</span>
            </button>

            {metrics && regimeMeta && (
              <button
                onClick={() => setOpenDrawer(openDrawer === "thermal" ? null : "thermal")}
                className="inline-flex items-center gap-2 rounded-full border border-slate-200/80 bg-white/90 px-3 py-1.5 text-[12px] transition hover:border-slate-300 tabular-nums"
                title="Open Thermal Inspector"
              >
                <span className="font-semibold text-slate-800">
                  {metrics.width_um.toFixed(0)}×{metrics.depth_um.toFixed(0)} µm
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${regimeMeta.bg} ${regimeMeta.text} ${regimeMeta.border}`}
                >
                  {regimeMeta.label}
                </span>
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* SURFACE 3: SPACIOUS FROSTED STUDIO DRAWER */}
      {openDrawer && (
        <aside className="fixed bottom-24 right-5 top-20 z-30 flex w-[calc(100vw-2.5rem)] max-w-[456px] flex-col overflow-hidden rounded-3xl border border-slate-900/8 bg-white/90 shadow-[0_28px_70px_-20px_rgba(15,23,42,0.24)] backdrop-blur-2xl sm:right-7">
          <div className="flex items-center justify-between border-b border-slate-200/70 px-5 py-3.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-slate-900">
              {openDrawer === "ai"
                ? "AI Adaptive Scan & Bayesian Optimizer"
                : openDrawer === "learn"
                  ? "Learn LPBF — Virtual Lab"
                  : openDrawer === "ansys"
                    ? "ANSYS 2023 R1 FEA Studio"
                    : "Mlab 200R Studio"}
            </h2>
            <button
              onClick={() => setOpenDrawer(null)}
              className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Unified 4-Tab Studio Bar when inspecting Build / Thermal / DOE / Machine */}
          {(openDrawer === "experiment" ||
            openDrawer === "thermal" ||
            openDrawer === "doe" ||
            openDrawer === "options") && (
            <div className="grid grid-cols-4 gap-1 border-b border-slate-200/70 bg-slate-50/70 px-4 py-2">
              {(
                [
                  ["experiment", "Build", Layers],
                  ["thermal", "Thermal", Flame],
                  ["doe", "DOE Map", Grid3X3],
                  ["options", "Machine", SlidersHorizontal],
                ] as const
              ).map(([tabId, label, TabIcon]) => (
                <button
                  key={tabId}
                  onClick={() => setOpenDrawer(tabId)}
                  className={`inline-flex items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11.5px] font-semibold transition ${
                    openDrawer === tabId
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <TabIcon className="h-3 w-3" />
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="flex-1 space-y-4 overflow-y-auto p-5 select-text">
            {openDrawer === "ai" && (
              <AiLabDrawer
                config={config}
                ansysAvailable={Boolean(
                  env && env.mapdl_executables.length > 0 && env.packages["ansys-mapdl-core"]
                )}
                onApplyRecipe={(patch) => {
                  handleApplyLearnPreset(patch);
                  showToast("Applied AI recipe to Concept Laser Mlab 200R");
                }}
                onInspectFeaResult={handleInspectFeaResult}
                onOpenExperiment={() => setOpenDrawer("experiment")}
              />
            )}

            {openDrawer === "learn" && (
              <LearnLpbfDrawer
                config={config}
                metrics={metrics}
                porosity={activePorosity}
                ansysResult={ansysResult}
                telemetry={telemetry}
                liquidusTempK={
                  ansysResult?.material.liquidus_temp_k ??
                  simResult?.material.liquidus_temp_k ??
                  1928
                }
                boilingTempK={
                  ansysResult?.material.boiling_temp_k ??
                  simResult?.material.boiling_temp_k ??
                  3560
                }
                opticsCutaway={opticsCutaway}
                activePinId={activeLearnPinId}
                onSelectPin={handleSelectLearnPin}
                onApplyPreset={handleApplyLearnPreset}
                onSelectCamera={selectCamera}
                onToggleOpticsCutaway={setOpticsCutaway}
                onJumpToStage={(st) => {
                  setPhysicsSource("analytical");
                  setDepowderPreview(false);
                  sceneRef.current?.jumpToStage(st);
                }}
                onToggleDepowder={(en) => {
                  setDepowderPreview(en);
                  setHardware((h) => ({ ...h, drawerPulled: en, doorOpen: false }));
                }}
                onOpenDrawer={(d) => setOpenDrawer(d)}
              />
            )}

            {openDrawer === "experiment" && experiment && (
              <ExperimentDrawer
                experiment={experiment}
                telemetry={telemetry}
                playbackSpeed={playbackSpeed}
                depowderPreview={depowderPreview}
                stlUploading={stlUploading}
                onPlaybackSpeedChange={setPlaybackSpeed}
                onDepowderPreviewChange={(enabled) => {
                  setDepowderPreview(enabled);
                  if (enabled) selectCamera("part");
                }}
                onJumpToStage={(st) => {
                  setDepowderPreview(false);
                  sceneRef.current?.jumpToStage(st);
                }}
                onJumpToLayer={(idx) => {
                  setDepowderPreview(false);
                  sceneRef.current?.jumpToLayer(idx);
                }}
                onUploadStlFile={(file) => void handleUploadStlFile(file)}
                onLoadSampleStl={() => void handleLoadSampleStl()}
                onRotateStl={handleRotateStl}
                onSelectStrategy={(strategy) =>
                  setConfig((p) => ({ ...p, scan: { ...p.scan, strategy } }))
                }
              />
            )}

            {openDrawer === "thermal" && simResult && (
              <>
                {ansysResult && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2 text-xs">
                    <span className="font-medium text-slate-600">Physics Field Source</span>
                    <div className="flex rounded-lg bg-slate-200/70 p-0.5">
                      <button
                        onClick={() => setPhysicsSource("analytical")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${physicsSource === "analytical"
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600"
                          }`}
                      >
                        Analytical
                      </button>
                      <button
                        onClick={() => setPhysicsSource("ansys")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${physicsSource === "ansys"
                          ? "bg-orange-600 text-white shadow-xs"
                          : "text-slate-600"
                          }`}
                      >
                        ANSYS {String(ansysResult.metadata.ansys_version ?? "FEA")}
                      </button>
                    </div>
                  </div>
                )}

                {physicsSource === "ansys" && feaFrames.length > 1 && activeFeaFrame && (
                  <div className="space-y-2 rounded-xl border border-orange-200/80 bg-orange-50/50 p-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        ANSYS Transient Playback
                      </span>
                      <span className="tabular-nums text-[11px] text-slate-600">
                        Step {activeFeaFrame.step_index}/{feaFrames.length} ·{" "}
                        {activeFeaFrame.time_ms.toFixed(2)} ms ·{" "}
                        {activeFeaFrame.peak_temp_k.toFixed(0)} K
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setFeaPlaying((p) => !p)}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
                      >
                        {feaPlaying ? (
                          <>
                            <Pause className="h-3 w-3 fill-current" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3 fill-current" />
                            Play
                          </>
                        )}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={feaFrames.length - 1}
                        step={1}
                        value={Math.min(feaFrameIdx, feaFrames.length - 1)}
                        onChange={(e) => {
                          setFeaPlaying(false);
                          setFeaFrameIdx(Number(e.target.value));
                        }}
                        className="flex-1"
                        aria-label="ANSYS Transient Frame Scrubber"
                      />
                    </div>
                  </div>
                )}

                {metrics && regimeMeta && (
                  <div className="grid grid-cols-2 gap-2.5 tabular-nums">
                    {[
                      ["Width", `${metrics.width_um.toFixed(1)} µm`],
                      ["Depth", `${metrics.depth_um.toFixed(1)} µm`],
                      ["Length", `${metrics.length_um.toFixed(1)} µm`],
                      ["Aspect (D/W)", metrics.depth_to_width_ratio.toFixed(2)],
                      ["Cooling Rate", `${formatSci(metrics.cooling_rate_k_s)} K/s`],
                      ["VED", `${metrics.ved_j_mm3.toFixed(1)} J/mm³`],
                    ].map(([label, val]) => (
                      <div
                        key={label}
                        className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-2.5"
                      >
                        <div className="text-[11px] text-slate-500">{label}</div>
                        <div className="mt-0.5 text-sm font-semibold text-slate-900">{val}</div>
                      </div>
                    ))}
                  </div>
                )}

                {physicsSource === "ansys" && ansysResult?.structural_metrics && (
                  <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 text-xs tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        ANSYS SOLID185 Residual Stress
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize ${ansysResult.structural_metrics.recoater_collision_risk === "high"
                            ? "bg-rose-100 text-rose-700"
                            : ansysResult.structural_metrics.recoater_collision_risk === "moderate"
                              ? "bg-amber-100 text-amber-700"
                              : "bg-emerald-100 text-emerald-700"
                          }`}
                      >
                        Recoater: {ansysResult.structural_metrics.recoater_collision_risk}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                      <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
                        <div className="text-slate-400">Peak σ_vM</div>
                        <div className="font-semibold text-slate-900">
                          {ansysResult.structural_metrics.max_von_mises_mpa.toFixed(0)} MPa
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
                        <div className="text-slate-400">Max |u_z|</div>
                        <div className="font-semibold text-slate-900">
                          {ansysResult.structural_metrics.max_distortion_um.toFixed(1)} µm
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200/70 bg-white px-2 py-1.5">
                        <div className="text-slate-400">Upward Curl</div>
                        <div className="font-semibold text-slate-900">
                          {ansysResult.structural_metrics.max_upward_curl_um.toFixed(1)} µm
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {activeTopField && (
                  <ThermalCanvas
                    field={activeTopField}
                    solidusTempK={simResult.material.solidus_temp_k}
                    liquidusTempK={simResult.material.liquidus_temp_k}
                    boilingTempK={simResult.material.boiling_temp_k}
                    preheatTempK={config.process.preheat_temp_k}
                  />
                )}

                {activeCsField && (
                  <ThermalCanvas
                    field={activeCsField}
                    solidusTempK={simResult.material.solidus_temp_k}
                    liquidusTempK={simResult.material.liquidus_temp_k}
                    boilingTempK={simResult.material.boiling_temp_k}
                    preheatTempK={config.process.preheat_temp_k}
                    invertAxis2
                    layerThicknessUm={config.process.layer_thickness_um}
                  />
                )}

                <LabCalibrationCard
                  config={config}
                  porosity={activePorosity}
                  onApplyAbsorptivity={(fittedA) =>
                    setConfig((prev) => ({
                      ...prev,
                      laser: { ...prev.laser, absorptivity: fittedA },
                    }))
                  }
                />
              </>
            )}

            {openDrawer === "doe" && (
              <DoeProcessMap
                baseConfig={config}
                materials={
                  materials.length > 0
                    ? materials.map((m) => m.name)
                    : ["Ti-6Al-4V", "IN718", "SS316L", "AlSi10Mg"]
                }
                onInspectPoint={handleInspectDoePoint}
              />
            )}

            {openDrawer === "ansys" && (
              <AnsysStudio
                config={config}
                environment={env}
                activeJob={ansysJob}
                onConfigChange={setConfig}
                onJobSubmit={(b) => void handleSubmitAnsysJob(b)}
                onJobCancel={() => void handleCancelAnsysJob()}
                onInspectFeaResult={handleInspectFeaResult}
              />
            )}

            {openDrawer === "options" && (
              <div className="space-y-5 text-xs">
                <div className="space-y-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Mlab 200R & Laboratory Hardware
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="flex flex-col gap-1 text-slate-600">
                      Build Module
                      <select
                        value={hardware.buildModule}
                        onChange={(e) =>
                          setHardware((h) => ({
                            ...h,
                            buildModule: e.target.value as BuildModuleSize,
                          }))
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900"
                      >
                        <option value="50x50x80">50 × 50 × 80 mm</option>
                        <option value="70x70x80">70 × 70 × 80 mm</option>
                        <option value="100x100x100">100 × 100 × 100 mm</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-slate-600">
                      Inert Gas
                      <select
                        value={hardware.inertGas}
                        onChange={(e) =>
                          setHardware((h) => ({ ...h, inertGas: e.target.value as InertGasType }))
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900"
                      >
                        <option value="Ar">Argon (Ar)</option>
                        <option value="N2">Nitrogen (N₂)</option>
                      </select>
                    </label>
                  </div>

                  <label className="flex flex-col gap-1 text-slate-600">
                    Recoater Blade
                    <select
                      value={hardware.recoaterBlade}
                      onChange={(e) =>
                        setHardware((h) => ({
                          ...h,
                          recoaterBlade: e.target.value as RecoaterBladeType,
                        }))
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-900"
                    >
                      <option value="Silicone Lip">Silicone Lip</option>
                      <option value="HSS Steel">HSS Steel</option>
                      <option value="Carbon Brush">Carbon Brush</option>
                    </select>
                  </label>

                  <div className="space-y-1.5 pt-1">
                    {(
                      [
                        ["showLabRoom", "Show cleanroom lab & peripherals"],
                        ["showHandlingStation", "Show Mlab Glove-Box Handling Station"],
                        ["safetyTintOn", "OD7+ amber laser-safety viewport glass"],
                        ["chamberLightOn", "Process chamber LED illumination"],
                        ["doorOpen", "Open process chamber door"],
                        ["drawerPulled", "Slide out build module drawer"],
                      ] as const
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 text-slate-700"
                      >
                        <span>{label}</span>
                        <input
                          type="checkbox"
                          checked={hardware[key]}
                          onChange={(e) =>
                            setHardware((h) => ({ ...h, [key]: e.target.checked }))
                          }
                          className="accent-slate-900"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 border-t border-slate-200 pt-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Slicing & Exposure Parameters
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-600 tabular-nums">
                      <span>Build Layers (Simulated)</span>
                      <span className="font-semibold text-slate-900">{config.scan.num_layers}</span>
                    </div>
                    <input
                      type="range"
                      min={4}
                      max={18}
                      step={1}
                      value={config.scan.num_layers}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          scan: { ...p.scan, num_layers: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-600 tabular-nums">
                      <span>Layer Rotation Angle</span>
                      <span className="font-semibold text-slate-900">
                        {config.scan.layer_rotation_deg}°
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={90}
                      step={1}
                      value={config.scan.layer_rotation_deg}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          scan: { ...p.scan, layer_rotation_deg: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-600 tabular-nums">
                      <span>Layer Thickness</span>
                      <span className="font-semibold text-slate-900">
                        {config.process.layer_thickness_um} µm
                      </span>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={50}
                      step={5}
                      value={config.process.layer_thickness_um}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          process: { ...p.process, layer_thickness_um: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-600 tabular-nums">
                      <span>Hatch Spacing</span>
                      <span className="font-semibold text-slate-900">
                        {config.process.hatch_spacing_um} µm
                      </span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={150}
                      step={5}
                      value={config.process.hatch_spacing_um}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          process: { ...p.process, hatch_spacing_um: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 text-slate-700">
                    <span>Perimeter contour border scan</span>
                    <input
                      type="checkbox"
                      checked={config.scan.include_contour}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          scan: { ...p.scan, include_contour: e.target.checked },
                        }))
                      }
                      className="accent-slate-900"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
