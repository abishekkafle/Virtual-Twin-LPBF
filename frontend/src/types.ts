export type BackendType = "analytical" | "pymapdl" | "pyadditive";
export type HeatSourceModel = "gaussian" | "goldak";
export type PartGeometryId =
  | "density_cube"
  | "tensile_bar"
  | "overhang_bridge"
  | "hollow_cylinder"
  | "single_pad"
  | "custom_stl";
export type ScanStrategy =
  | "single_track"
  | "raster"
  | "meander"
  | "stripe"
  | "island"
  | "contour_hatch"
  | "ai_adaptive";
export type ElementType = "SOLID70" | "SOLID278";
export type AdditiveSimType = "single_bead" | "porosity" | "microstructure";
export type ProcessStage =
  | "IDLE"
  | "PURGE"
  | "PREHEAT"
  | "BUILD"
  | "COOLDOWN"
  | "DEPOWDER"
  | "COMPLETE"
  | "PAUSED"
  | "E_STOP";

export type MeltPoolRegime =
  | "no_melting"
  | "lack_of_fusion"
  | "conduction"
  | "transition"
  | "keyholing"
  | "balling_risk";

export interface SimulationConfig {
  name: string;
  description: string;
  backend: BackendType;
  material: string;
  laser: {
    power_w: number;
    num_lasers: 1 | 2 | 4;
    scan_speed_mm_s: number;
    beam_diameter_um: number;
    absorptivity: number;
    heat_source_model: HeatSourceModel;
    penetration_depth_um: number | null;
  };
  process: {
    layer_thickness_um: number;
    hatch_spacing_um: number;
    preheat_temp_k: number;
    ambient_temp_k: number;
    convection_coeff_w_m2k: number;
    emissivity: number;
    powder_porosity: number;
  };
  scan: {
    part_geometry: PartGeometryId;
    custom_stl_id?: string | null;
    strategy: ScanStrategy;
    include_contour: boolean;
    island_size_mm: number;
    track_length_mm: number;
    num_tracks: number;
    num_layers: number;
    layer_rotation_deg: number;
    dwell_time_ms: number;
    inter_layer_dwell_s: number;
  };
  domain: {
    length_mm: number;
    width_mm: number;
    substrate_height_mm: number;
    fine_mesh_um: number;
    coarse_mesh_um: number;
    time_step_us: number;
  };
  ansys: {
    nproc: number;
    launch_gui: boolean;
    export_apdl_only: boolean;
    fidelity?: "fast" | "standard" | "fine";
    element_type: ElementType;
    use_birth_death: boolean;
    use_phase_consolidation?: boolean;
    use_radiation_evaporation?: boolean;
    use_marangoni_k?: boolean;
    use_keyhole_scaling?: boolean;
    coupled_structural?: boolean;
    cleanup_on_exit: boolean;
    exec_file: string | null;
    additional_switches: string;
  };
  additive: {
    simulation_type: AdditiveSimType;
    bead_length_mm: number;
    sample_size_mm: number;
    host: string;
    port: number;
    export_manifest_only: boolean;
  };
}

export interface MeltPoolMetrics {
  width_um: number;
  depth_um: number;
  length_um: number;
  depth_to_width_ratio: number;
  length_to_width_ratio: number;
  peak_temp_k: number;
  cooling_rate_k_s: number;
  thermal_gradient_k_m: number;
  ved_j_mm3: number;
  led_j_mm: number;
  regime: MeltPoolRegime;
}

export interface ThermalField2D {
  plane_name: string;
  axis1_label: string;
  axis2_label: string;
  axis1_um: number[];
  axis2_um: number[];
  temperature_k: number[][];
}

export interface ScanSegmentDTO {
  layer_index: number;
  track_index: number;
  x0_mm: number;
  y0_mm: number;
  z0_mm: number;
  x1_mm: number;
  y1_mm: number;
  z1_mm: number;
  start_time_ms: number;
  end_time_ms: number;
  laser_on: boolean;
  power_w: number;
}

export interface ExperimentVectorDTO {
  index: number;
  x0_mm: number;
  y0_mm: number;
  x1_mm: number;
  y1_mm: number;
  vector_type: "contour" | "infill";
  island_id: number;
  length_mm: number;
  power_w?: number;
  power_factor?: number;
  overhang_fraction?: number;
  predicted_preheat_k?: number;
  zone?: "core" | "overhang" | "edge_short" | "preheat_comp" | "contour";
}

export interface ExperimentLayerDTO {
  layer_index: number;
  z_mm: number;
  z_fraction: number;
  rotation_deg: number;
  contour_loops: [number, number][][];
  vector_count: number;
  vectors: ExperimentVectorDTO[];
}

export interface PartSpecDTO {
  id: PartGeometryId;
  name: string;
  description: string;
  footprint_x_mm: number;
  footprint_y_mm: number;
  height_mm: number;
  default_layers?: number;
  plate_size_mm?: number;
}

export interface AiScanSummaryDTO {
  enabled: boolean;
  nominal_power_w: number;
  mean_power_w: number;
  min_power_w: number;
  max_power_w: number;
  overhang_vector_count: number;
  overhang_vector_pct: number;
  short_edge_vector_count: number;
  preheat_comp_vector_count: number;
  hotspot_reduction_pct: number;
  uniformity_gain_pct: number;
  baseline_peak_preheat_k: number;
  ai_peak_preheat_k: number;
  baseline_preheat_std_k: number;
  ai_preheat_std_k: number;
}

export interface StlSummaryDTO {
  stl_id: string;
  filename: string;
  name: string;
  footprint_x_mm: number;
  footprint_y_mm: number;
  height_mm: number;
  triangle_count: number;
  volume_mm3: number;
  surface_area_mm2: number;
  overhang_area_mm2: number;
  overhang_area_pct: number;
  scale_applied: number;
  fits_modules: {
    "50x50x80": boolean;
    "70x70x80": boolean;
    "100x100x100": boolean;
  };
}

export interface StlMeshDTO {
  summary: StlSummaryDTO;
  triangle_count_rendered: number;
  positions_mm: number[];
  overhang_flags: number[];
}

export interface ExperimentPlanDTO {
  part: PartSpecDTO & { plate_size_mm: number; stl_summary?: StlSummaryDTO | null };
  strategy: ScanStrategy;
  num_lasers?: 1 | 2 | 4;
  include_contour: boolean;
  layer_rotation_deg: number;
  num_layers: number;
  total_vectors: number;
  total_islands: number;
  visual_scan_length_mm: number;
  estimated_real_scan_length_m: number;
  estimated_lasing_time_s: number;
  estimated_total_build_time_min: number;
  estimated_energy_kj: number;
  predicted_relative_density_pct: number | null;
  ai_summary?: AiScanSummaryDTO | null;
  layers: ExperimentLayerDTO[];
}

export interface PorosityDTO {
  relative_density_pct: number;
  total_porosity_pct: number;
  lof_porosity_pct: number;
  keyhole_porosity_pct: number;
  balling_porosity_pct: number;
  gas_porosity_pct: number;
  tang_lof_index: number;
  overlap_depth_um: number;
  dominant_defect: string;
}

export interface CalibrationResponseDTO {
  measured_width_um: number;
  measured_depth_um: number;
  baseline_absorptivity: number;
  baseline_width_um: number;
  baseline_depth_um: number;
  baseline_width_err_pct: number;
  baseline_depth_err_pct: number;
  fitted_absorptivity: number;
  calibrated_width_um: number;
  calibrated_depth_um: number;
  calibrated_width_err_pct: number;
  calibrated_depth_err_pct: number;
  rmse_pct: number;
}

export interface SimulationResponse {
  case_name: string;
  backend: BackendType;
  material: {
    name: string;
    solidus_temp_k: number;
    liquidus_temp_k: number;
    boiling_temp_k: number;
    ansys_additive_name: string;
  };
  runtime_s: number;
  metrics: MeltPoolMetrics | null;
  porosity?: PorosityDTO | null;
  metadata: Record<string, unknown>;
  top_surface_field: ThermalField2D | null;
  cross_section_field: ThermalField2D | null;
  scan_path: {
    total_time_ms: number;
    domain_length_mm: number;
    domain_width_mm: number;
    segments: ScanSegmentDTO[];
  };
  experiment: ExperimentPlanDTO;
  apdl_macro: string;
  additive_manifest: Record<string, unknown>;
}

export interface EnvironmentReport {
  python_version: string;
  os_name: string;
  ansys_roots: Record<string, string>;
  mapdl_executables: string[];
  additive_installs: string[];
  packages: Record<string, boolean>;
}

export type MachineState = "IDLE" | "PURGING" | "RECOATING" | "LASING" | "PAUSED" | "E_STOP";
export type BuildModuleSize = "50x50x80" | "70x70x80" | "100x100x100";
export type InertGasType = "Ar" | "N2";
export type RecoaterBladeType = "Silicone Lip" | "HSS Steel" | "Carbon Brush";

export interface MlabHardwareState {
  buildModule: BuildModuleSize;
  inertGas: InertGasType;
  recoaterBlade: RecoaterBladeType;
  o2Ppm: number;
  chamberPressureMbar: number;
  gasFlowLMin: number;
  doorLocked: boolean;
  doorOpen: boolean;
  drawerPulled: boolean;
  showHandlingStation: boolean;
  showLabRoom: boolean;
  chamberLightOn: boolean;
  safetyTintOn: boolean;
}

export interface MaterialDTO {
  name: string;
  powder_grade?: string;
  recommended_gas?: string;
  is_reactive?: boolean;
  aliases: string[];
  ansys_additive_name: string;
  density_kg_m3: number;
  solidus_temp_k: number;
  liquidus_temp_k: number;
  boiling_temp_k: number;
  latent_heat_j_kg: number;
  default_absorptivity: number;
  conductivity_table: { temp_k: number; k_solid: number; k_powder: number }[];
  specific_heat_table: { temp_k: number; cp: number }[];
}

export interface PresetDTO {
  id: string;
  filename: string;
  config: SimulationConfig;
}

export interface DOERow {
  case_id: number;
  case_name: string;
  material: string;
  backend: string;
  power_w: number;
  scan_speed_mm_s: number;
  hatch_spacing_um: number;
  layer_thickness_um: number;
  runtime_s: number;
  width_um: number;
  depth_um: number;
  length_um: number;
  depth_to_width_ratio: number;
  length_to_width_ratio: number;
  peak_temp_k: number;
  cooling_rate_k_s: number;
  thermal_gradient_k_m: number;
  ved_j_mm3: number;
  led_j_mm: number;
  regime: MeltPoolRegime;
}

export interface DOEResponse {
  name: string;
  material: string;
  backend: string;
  powers_w: number[];
  speeds_mm_s: number[];
  total_runs: number;
  rows: DOERow[];
}

export interface ExportAPDLResponse {
  filename: string;
  csv_filename: string;
  line_count: number;
  step_count: number;
  apdl_macro: string;
  scan_path_csv: string;
  additive_manifest: Record<string, unknown>;
}

export type AnsysJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface TransientThermalFrameDTO {
  step_index: number;
  time_ms: number;
  laser_x_um: number;
  laser_y_um: number;
  laser_on: boolean;
  peak_temp_k: number;
  top_surface_field: ThermalField2D;
}

export interface StructuralMetricsDTO {
  max_von_mises_mpa: number;
  mean_consolidated_stress_mpa: number;
  max_distortion_um: number;
  max_upward_curl_um: number;
  recoater_clearance_ratio: number;
  recoater_collision_risk: "low" | "moderate" | "high";
}

export interface AnsysJobResultDTO {
  case_name: string;
  backend: "pymapdl" | "pyadditive" | "pymapdl_ab";
  material: {
    name: string;
    solidus_temp_k: number;
    liquidus_temp_k: number;
    boiling_temp_k: number;
    ansys_additive_name: string;
  };
  runtime_s: number;
  metrics: MeltPoolMetrics | null;
  structural_metrics?: StructuralMetricsDTO | null;
  porosity?: PorosityDTO | null;
  metadata: Record<string, unknown>;
  top_surface_field: ThermalField2D | null;
  cross_section_field: ThermalField2D | null;
  transient_frames?: TransientThermalFrameDTO[];
  generated_files?: string[];
  ab_benchmark?: boolean;
  baseline_strategy?: string;
  ai_strategy?: string;
  baseline?: AnsysJobResultDTO;
  ai_adaptive?: AnsysJobResultDTO;
  deltas?: {
    peak_temp_delta_k: number;
    temp_std_reduction_pct: number;
    step_peak_stability_gain_pct: number;
    baseline_mean_power_w: number;
    ai_mean_power_w: number;
    baseline_von_mises_mpa?: number;
    ai_von_mises_mpa?: number;
    stress_reduction_pct?: number;
    baseline_curl_um?: number;
    ai_curl_um?: number;
    warpage_reduction_pct?: number;
  };
}

export interface AnsysJobDTO {
  job_id: string;
  backend: "pymapdl" | "pyadditive" | "pymapdl_ab";
  case_name: string;
  material: string;
  fidelity: string;
  status: AnsysJobStatus;
  progress_pct: number;
  message: string;
  logs: string[];
  elapsed_s: number;
  error: string | null;
  result?: AnsysJobResultDTO | null;
}

export type BayesianObjectiveMode = "balanced_density" | "max_productivity" | "low_stress";

export interface BayesianIterationDTO {
  iteration: number;
  phase: "init_lhs" | "gp_ei";
  power_w: number;
  scan_speed_mm_s: number;
  hatch_spacing_um: number;
  ved_j_mm3: number;
  build_rate_mm3_s: number;
  relative_density_pct: number;
  tang_lof_index: number;
  regime: MeltPoolRegime;
  score: number;
  best_score_so_far: number;
  expected_improvement: number;
}

export interface BayesianOptResponseDTO {
  material: string;
  objective: BayesianObjectiveMode;
  total_evaluations: number;
  runtime_s: number;
  bounds: {
    power_w: [number, number];
    scan_speed_mm_s: [number, number];
    hatch_spacing_um: [number, number];
  };
  baseline: {
    power_w: number;
    scan_speed_mm_s: number;
    hatch_spacing_um: number;
    ved_j_mm3: number;
    build_rate_mm3_s: number;
    relative_density_pct: number;
    tang_lof_index: number;
    regime: MeltPoolRegime;
    score: number;
  };
  best_recipe: {
    power_w: number;
    scan_speed_mm_s: number;
    hatch_spacing_um: number;
    recommended_strategy: ScanStrategy;
    ved_j_mm3: number;
    build_rate_mm3_s: number;
    relative_density_pct: number;
    tang_lof_index: number;
    keyhole_porosity_pct: number;
    regime: MeltPoolRegime;
    width_um: number;
    depth_um: number;
    peak_temp_k: number;
    score: number;
  };
  deltas: {
    density_gain_pct: number;
    build_rate_gain_pct: number;
    score_gain: number;
  };
  iterations: BayesianIterationDTO[];
}

export interface FastABCompareDTO {
  material: string;
  part_geometry: PartGeometryId;
  baseline_strategy: string;
  ai_strategy: string;
  baseline: {
    strategy: string;
    nominal_power_w: number;
    mean_power_w: number;
    peak_preheat_residual_k: number;
    preheat_std_k: number;
    effective_peak_temp_k: number;
    melt_pool_width_um: number;
    melt_pool_depth_um: number;
    regime: MeltPoolRegime;
    relative_density_pct: number;
    estimated_energy_kj: number;
    total_vectors: number;
  };
  ai_adaptive: {
    strategy: string;
    nominal_power_w: number;
    mean_power_w: number;
    min_power_w: number;
    max_power_w: number;
    peak_preheat_residual_k: number;
    preheat_std_k: number;
    effective_peak_temp_k: number;
    melt_pool_width_um: number;
    melt_pool_depth_um: number;
    regime: MeltPoolRegime;
    relative_density_pct: number;
    estimated_energy_kj: number;
    total_vectors: number;
    overhang_vector_count: number;
    overhang_vector_pct: number;
    short_edge_vector_count: number;
  };
  improvements: {
    hotspot_reduction_pct: number;
    uniformity_gain_pct: number;
    peak_temp_delta_k: number;
    energy_saving_pct: number;
    overhang_vectors_protected: number;
  };
}
