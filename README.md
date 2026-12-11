# LPBF Simulation Studio — Concept Laser Mlab 200R WebXR Digital Twin & ANSYS Framework

An automated, physics-grounded **Laser Powder Bed Fusion (LPBF)** simulation platform, **WebXR 3D Cleanroom Laboratory Digital Twin** for the **Concept Laser Mlab 200R** (`200 W` CW Yb-fiber), and **interactive university LPBF learning studio** built with **Python**, **ANSYS 2023 R1 (PyMAPDL & Additive Science)**, **FastAPI**, **React**, and **Three.js / WebXR**.

<p align="center">
  <img src="docs/media/lpbf_studio_demo.gif" alt="LPBF Simulation Studio — Live 3D Concept Laser Mlab 200R WebXR Digital Twin Demo" width="100%" />
</p>

> **Full 720p HD Demo Video:** [docs/media/lpbf_studio_demo.mp4](docs/media/lpbf_studio_demo.mp4)

---

## Visual Showcase

| Concept Laser Mlab 200R Cleanroom Lab | Close-Up Live Melt Pool & Weld Relief |
| :---: | :---: |
| ![Cleanroom Lab](docs/media/01_hero_cleanroom_lab.png) | ![Live Melt Pool](docs/media/02_live_printing_meltpool.png) |
| **Animated 3D Optics X-Ray Cutaway (XY Galvos)** | **Interactive 3D Spatial Lab Tour (7 Pins)** |
| ![Optics Cutaway](docs/media/03_optics_cutaway_galvos.png) | ![3D Spatial Learn Tour](docs/media/05_learn_3d_spatial_tour.png) |
| **Hands-On Fix-a-Defect Lab & Animated Cutaway** | **Drag & Drop Lab Tray + 3D Depowdered Part** |
| ![Fix-a-Defect Lab](docs/media/06_learn_defect_fix_lab.png) | ![Drag and Drop Lab Tray](docs/media/07_drag_drop_lab_tray.png) |
| **Melt-Pool Thermal Maps, Tang Porosity & Calibration** | **Live ANSYS 2023 R1 FEA Studio (PyMAPDL / SOLID185)** |
| ![Thermal Inspector](docs/media/04_thermal_inspector_calibration.png) | ![ANSYS FEA Studio](docs/media/08_ansys_live_fea_studio.png) |
| **Interactive Power × Speed DOE Process Map** | **Publication-Ready CLI Physics Figures** |
| ![DOE Process Map](docs/media/09_doe_process_map.png) | ![Matplotlib DOE & Thermal](docs/media/10_matplotlib_doe_process_map.png) |

---

## Physics-Grounded Solvers & Capabilities

### 1. Three Pluggable Solver Backends
1. **`analytical` (Pure-Python Eagar–Tsai):** Vectorized moving Gaussian heat-source solver with singularity-free $u = \sqrt{\tau}$ quadrature, XZ centerline max-depth search, King et al. normalized enthalpy ($\Delta H / h_s$), and defect regime classification (`conduction`, `transition`, `keyholing`, `lack_of_fusion`, `balling_risk`)—fast and license-free for interactive screening and GitHub Actions CI.
2. **`pymapdl` (Live ANSYS MAPDL + Offline `.mac` Export):** Nonlinear 3D transient thermal & sequential structural FEA automation via `ansys-mapdl-core` (verified live on **ANSYS 2023 R1**):
   - **Irreversible Powder → Solid Consolidation (`MPCHG`)**: Active powder elements (`MAT 2`, Sih–Barlow conductivity) permanently transition to dense alloy (`MAT 1`) once $T \ge T_{\text{liquidus}}$.
   - **Surface Radiation, Langmuir Evaporative Cooling & Marangoni $k_{\text{eff}}$**: Temperature-dependent top-surface film table (`*DIM,H_EFF_TBL`) combining convection, Stefan–Boltzmann radiation, and Hertz–Knudsen vaporization to physically clamp $T_{\max}$ near $T_{\text{boil}}$, plus Marangoni liquid convection enhancement ($2.2\times k_{\text{liquid}}$), normalized-enthalpy keyhole penetration scaling, and a graded 120 µm substrate HAZ mesh.
   - **Full Transient FEA Playback (`SET,1..N`) & Strategy Coupling**: Supports `island` (2×2 orthogonal Concept Laser chessboard), `meander`, `stripe`, and `contour_hatch` paths, streaming real ANSYS nodal frames onto the 3D powder bed with a timeline scrubber.
   - **Sequential Thermal-to-Structural Coupling (`SOLID185`)**: Switches via `ETCHG,TTS`, loads `.rth` peak thermal fields (`LDREAD,TEMP`) with temperature-dependent $E(T)$, $\alpha(T)$, and bilinear plasticity (`TB,BISO`), cools to ambient, and computes residual von Mises stress ($\sigma_{\text{vM}}$), upward Z-curl distortion ($u_z$), and recoater collision risk—exporting `Temperature_K`, `VonMises_MPa`, and `UZ_um` to `.vtk`.
3. **`pyadditive` (Live ANSYS Additive Science):** Auto-detects local **ANSYS 2023 R1 `additive_cl\additive.exe` (`ThermalSolver`)** or **ANSYS 2024 R1+ gRPC `additiveserver`** for Single-Bead, Porosity, and Microstructure workflows, plus offline JSON manifest export.

### 2. Mechanistic Porosity & Lab Calibration
- **Tang, Pistorius & Beuth (2017)** geometric overlap criterion $(h/W)^2 + (t/D)^2 \le 1$, keyhole instability porosity, and Plateau–Rayleigh balling porosity.
- **Lab Mlab 200R Calibration (`POST /api/calibrate`)**: Fits effective laser absorptivity $A$ to real metallographic cross-section measurements $(W, D)$ via bounded nonlinear optimization.

### 3. WebXR 3D Laboratory Twin & Interactive Learning Platform
- **Full Cleanroom Lab**: Concept Laser Mlab 200R, docked inert glove-box handling station, Argon 5.0 / Nitrogen cylinder rack with animated supply pulses, ATEX wet-separator vacuum, and 650 °C stress-relief furnace, with `WASD`/`Q-E`/VR-thumbstick locomotion and WebXR (`immersive-vr` / `immersive-ar`).
- **Animated Close-Up LPBF Physics**: 1024×1024 triple-canvas PBR relief powder bed (raised chevron weld tracks, defect-aware morphology, tear-drop blackbody wake, arcing spatter streaks, downwind vapor plume) + **3D Optics X-Ray Cutaway** with live-tilting XY galvos.
- **Interactive Learning Mode (`Learn LPBF`)**: 7 world-anchored 3D spatial pins, choreographed lab camera tour, animated micro-scale melt-pool cutaway, hands-on **Fix-a-Defect** live troubleshooting coach, **Drag-and-Drop SOP & Defect Matcher**, university concept quiz, and `.md` Lab Report export.
- **Drag-and-Drop Workflows**: Drag powder canisters, 3D parts, scan strategies, recoater blades, inert gases, or external `.yaml` config files straight onto the 3D Mlab 200R—or grab & drag the drawer, door, and recoater blade directly in 3D.

---

## Quickstart

### 1. Install (Core + Analytical Solver + Web Studio)

```bash
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# Linux / macOS:
# source .venv/bin/activate

pip install -e ".[web,dev]"
```

### 2. Launch the Interactive WebXR Application

```bash
cd frontend && npm install && npm run build && cd ..
lpbf-sim web --port 8050
```

Open `http://127.0.0.1:8050` for **LPBF Simulation Studio**.

### 3. Install Optional Live ANSYS & 3D Visualization Extras

```bash
pip install -e ".[ansys,viz]"
```

> **ANSYS 2023 R1 (`AWP_ROOT231`) users:** Verify your local MAPDL & Additive Science executables anytime with `lpbf-sim doctor`. On Windows, `lpbf-sim` automatically launches MAPDL with `-smp` to avoid MPI hangs and auto-detects `Additive/additive_cl/additive.exe`.

---

## CLI Usage

```bash
# 1. Inspect local ANSYS MAPDL, ANSYS Additive, and Python packages
lpbf-sim doctor

# 2. List built-in LPBF alloys (Ti-6Al-4V, IN718, SS316L, AlSi10Mg)
lpbf-sim materials

# 3. Run a single-track mesoscale simulation (analytical backend)
lpbf-sim run configs/ti64_single_track.yaml -o outputs/ti64_single

# 4. Run live ANSYS MAPDL nonlinear transient thermal FEA
lpbf-sim run configs/ti64_single_track.yaml --backend pymapdl -o outputs/ti64_mapdl

# 5. Export a self-contained ANSYS APDL (.mac) macro + scan-path CSV (no license needed)
lpbf-sim export-apdl configs/in718_multitrack_hatch.yaml -o outputs/in718_apdl

# 6. Run a 36-case 316L DOE process-map sweep (Power x Scan Speed)
lpbf-sim doe configs/ss316l_doe_sweep.yaml -o outputs/ss316l_doe
```

---

## Repository Structure

```text
├── .github/workflows/
│   ├── ci.yml                     # Python lint, pytest, CLI smoke + React/TS build
│   └── ansys-self-hosted.yml      # Optional self-hosted runner for live ANSYS jobs
├── configs/                       # Version-controlled YAML simulation & DOE recipes
├── docs/
│   ├── architecture.md            # Physics equations & ANSYS integration details
│   └── media/                     # Screenshots, Matplotlib figures, MP4 demo & GIF
├── frontend/                      # React + TypeScript + Tailwind + Three.js WebXR app
├── src/lpbf_sim/
│   ├── config.py                  # Pydantic v2 YAML config schemas
│   ├── materials.py               # Temperature-dependent thermal, vaporization & elastoplastic tables
│   ├── parts.py                   # 5 benchmark 3D LPBF parts & layer slicing
│   ├── scan_path.py               # Island, meander, stripe & contour+hatch vector generators
│   ├── porosity.py                # Tang et al. mechanistic porosity & absorptivity calibration
│   ├── results.py                 # MeltPoolMetrics, StructuralMetrics & TransientThermalFrame
│   ├── jobs.py                    # Thread-safe async ANSYS background job manager
│   ├── doe.py / postprocess.py    # Parametric DOE sweep & Matplotlib plotting
│   ├── api.py / cli.py            # FastAPI REST API & Typer CLI (`lpbf-sim`)
│   └── solvers/
│       ├── analytical.py          # Vectorized Eagar-Tsai moving Gaussian solver
│       ├── pymapdl_solver.py      # Live PyMAPDL (SOLID70/SOLID185) + APDL (.mac) generator
│       └── pyadditive_solver.py   # Live ANSYS Additive Science (additive_cl & gRPC)
└── tests/                         # 26 CI-safe unit, physics, API & mocked ANSYS tests
```

---

## Deploying to GitHub

```bash
git init
git add .
git commit -m "Initial LPBF Simulation Studio — Mlab 200R WebXR Twin & ANSYS Automation"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

- **GitHub Actions CI (`.github/workflows/ci.yml`)** automatically validates Python lint (`ruff`), `pytest` (26 tests including mocked PyMAPDL/PyAdditive/API), CLI smoke checks, and the TypeScript/Vite frontend build without requiring an ANSYS license.
- **Clean `.gitignore`**: ANSYS scratch/result binaries (`.db`, `.rst`, `.rth`, `.esav`, `.err`), `outputs/`, `.venv/`, `frontend/node_modules/`, and `frontend/dist/` are excluded automatically.

## License

MIT — see [LICENSE](LICENSE).
