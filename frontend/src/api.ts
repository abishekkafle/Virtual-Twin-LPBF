import type {
  AnsysJobDTO,
  BayesianObjectiveMode,
  BayesianOptResponseDTO,
  CalibrationResponseDTO,
  DOEResponse,
  EnvironmentReport,
  ExportAPDLResponse,
  FastABCompareDTO,
  MaterialDTO,
  PartSpecDTO,
  PresetDTO,
  SimulationConfig,
  SimulationResponse,
} from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const api = {
  getEnvironment: () => request<EnvironmentReport>("/api/environment"),
  getMaterials: () => request<MaterialDTO[]>("/api/materials"),
  getParts: () => request<PartSpecDTO[]>("/api/parts"),
  getPresets: () => request<PresetDTO[]>("/api/presets"),
  runSimulation: (config: SimulationConfig) =>
    request<SimulationResponse>("/api/simulate", {
      method: "POST",
      body: JSON.stringify(config),
    }),
  runDOE: (payload: {
    name: string;
    base_config: SimulationConfig;
    power_min_w: number;
    power_max_w: number;
    power_steps: number;
    speed_min_mm_s: number;
    speed_max_mm_s: number;
    speed_steps: number;
  }) =>
    request<DOEResponse>("/api/doe", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  exportAPDL: (config: SimulationConfig) =>
    request<ExportAPDLResponse>("/api/export-apdl", {
      method: "POST",
      body: JSON.stringify(config),
    }),
  submitAnsysJob: (config: SimulationConfig, backend: "pymapdl" | "pyadditive" = "pymapdl") =>
    request<AnsysJobDTO>("/api/ansys/jobs", {
      method: "POST",
      body: JSON.stringify({ backend, config }),
    }),
  getAnsysJob: (jobId: string) => request<AnsysJobDTO>(`/api/ansys/jobs/${jobId}`),
  cancelAnsysJob: (jobId: string) =>
    request<{ job_id: string; cancel_requested: boolean }>(`/api/ansys/jobs/${jobId}/cancel`, {
      method: "POST",
    }),
  calibrateLabModel: (
    config: SimulationConfig,
    measured_width_um: number,
    measured_depth_um: number
  ) =>
    request<CalibrationResponseDTO>("/api/calibrate", {
      method: "POST",
      body: JSON.stringify({ config, measured_width_um, measured_depth_um }),
    }),
  parseYamlConfig: (yaml_text: string) =>
    request<SimulationConfig>("/api/parse-yaml", {
      method: "POST",
      body: JSON.stringify({ yaml_text }),
    }),
  runBayesianOptimize: (
    config: SimulationConfig,
    objective: BayesianObjectiveMode = "balanced_density",
    n_init = 6,
    n_iter = 10
  ) =>
    request<BayesianOptResponseDTO>("/api/ai/optimize", {
      method: "POST",
      body: JSON.stringify({ config, objective, n_init, n_iter }),
    }),
  runFastABCompare: (config: SimulationConfig, baseline_strategy = "meander") =>
    request<FastABCompareDTO>("/api/ai/ab-compare", {
      method: "POST",
      body: JSON.stringify({ config, baseline_strategy }),
    }),
  submitAnsysABJob: (config: SimulationConfig, baseline_strategy = "meander") =>
    request<AnsysJobDTO>("/api/ansys/ab-jobs", {
      method: "POST",
      body: JSON.stringify({ config, baseline_strategy }),
    }),
};
