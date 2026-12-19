# Virtual Twin LPBF

A Laser Powder Bed Fusion (LPBF) simulation tool and WebXR 3D digital twin for the Concept Laser Mlab 200R (200 W CW Yb-fiber). Built with Python, ANSYS 2023 R1 (PyMAPDL and Additive Science), FastAPI, React, and Three.js.

<p align="center">
  <img src="docs/media/lpbf_studio_demo.gif" alt="Concept Laser Mlab 200R WebXR Digital Twin Demo" width="100%" />
</p>

Full 720p demo video: [docs/media/lpbf_studio_demo.mp4](docs/media/lpbf_studio_demo.mp4)

## Screenshots

| Concept Laser Mlab 200R Cleanroom Lab | Close-Up Melt Pool and Weld Relief |
| :---: | :---: |
| ![Cleanroom Lab](docs/media/01_hero_cleanroom_lab.png) | ![Live Melt Pool](docs/media/02_live_printing_meltpool.png) |
| **3D Optics Cutaway (XY Galvos)** | **Interactive 3D Spatial Lab Tour** |
| ![Optics Cutaway](docs/media/03_optics_cutaway_galvos.png) | ![3D Spatial Learn Tour](docs/media/05_learn_3d_spatial_tour.png) |
| **Fix-a-Defect Lab and Melt-Pool Cutaway** | **Drag and Drop Lab Tray with 3D Part Reveal** |
| ![Fix-a-Defect Lab](docs/media/06_learn_defect_fix_lab.png) | ![Drag and Drop Lab Tray](docs/media/07_drag_drop_lab_tray.png) |
| **Thermal Maps, Tang Porosity, and Calibration** | **Live ANSYS 2023 R1 FEA Studio** |
| ![Thermal Inspector](docs/media/04_thermal_inspector_calibration.png) | ![ANSYS FEA Studio](docs/media/08_ansys_live_fea_studio.png) |
| **Power vs. Speed DOE Process Map** | **CLI Matplotlib Process Map** |
| ![DOE Process Map](docs/media/09_doe_process_map.png) | ![Matplotlib DOE](docs/media/10_matplotlib_doe_process_map.png) |
| **AI Adaptive Scan and ANSYS A/B Lab** | **Gaussian Process Bayesian Optimizer** |
| ![AI Adaptive Scan](docs/media/11_ai_adaptive_scan_ab.png) | ![Bayesian Optimizer](docs/media/12_ai_bayesian_optimizer.png) |
| **AI Downskin Overhang Power Modulation (Layer 7)** | **Custom .STL CAD Upload and 3D Slicer** |
| ![AI Overhang Power Map](docs/media/13_ai_overhang_power_map.png) | ![Custom STL CAD Slicer](docs/media/14_custom_stl_cad_slicer.png) |

## Solver Backends and Physics

### 1. Analytical Eagar-Tsai Solver (`analytical`)
A pure-Python moving Gaussian heat source solver using singularity-free $u = \sqrt{\tau}$ quadrature, XZ centerline max-depth search, and King et al. normalized enthalpy ($\Delta H / h_s$). It predicts melt-pool width, depth, length, thermal gradient, cooling rate, and operating regime (`conduction`, `transition`, `keyholing`, `lack_of_fusion`, `balling_risk`) without requiring an ANSYS license.

### 2. ANSYS MAPDL / PyMAPDL (`pymapdl`)
Automates 3D nonlinear transient thermal and sequential structural FEA using `ansys-mapdl-core`, tested live on ANSYS 2023 R1, with offline `.mac` APDL deck export.
- **Irreversible powder consolidation (`MPCHG`):** Active powder elements (`MAT 2` with Sih-Barlow conductivity) switch permanently to dense solid (`MAT 1`) once $T \ge T_{\text{liquidus}}$.
- **Radiation, evaporative cooling, and Marangoni flow:** Applies a temperature-dependent top-surface film table (`*DIM,H_EFF_TBL`) combining convection, Stefan-Boltzmann radiation, and Hertz-Knudsen Langmuir vaporization to bound peak surface temperatures near $T_{\text{boil}}$. Liquid thermal conductivity above $T_{\text{liquidus}}$ is scaled to capture Marangoni convection, Goldak penetration depth scales with normalized enthalpy, and the top 120 um of the substrate uses a graded fine HAZ mesh.
- **Transient playback (`SET,1..N`) and scan strategies:** Supports `island` (2x2 orthogonal chessboard), `meander`, `stripe`, and `contour_hatch` paths. Extracts top-surface temperature frames across every load step for animated playback directly on the 3D powder bed.
- **Sequential thermal-to-structural coupling (`SOLID185`):** Converts thermal elements via `ETCHG,TTS`, maps peak `.rth` temperatures (`LDREAD,TEMP`) onto temperature-dependent $E(T)$, $\alpha(T)$, and bilinear isotropic hardening (`TB,BISO`), cools to ambient, and computes residual von Mises stress, upward Z-curl distortion, and recoater collision risk. Exports `Temperature_K`, `VonMises_MPa`, and `UZ_um` to VTK.

### 3. ANSYS Additive Science (`pyadditive`)
Auto-detects local ANSYS 2023 R1 `Additive/additive_cl/additive.exe` (`ThermalSolver`) or ANSYS 2024 R1+ gRPC `additiveserver` for single-bead, porosity, and microstructure simulations, plus offline JSON manifest export.

### 4. Mechanistic Porosity and Lab Calibration
- Uses the Tang et al. (2017) geometric overlap criterion $(h/W)^2 + (t/D)^2 \le 1$ combined with keyhole instability and Plateau-Rayleigh balling porosity.
- Includes a metallographic calibration endpoint (`POST /api/calibrate`) that fits effective laser absorptivity $A$ against measured cross-section width and depth $(W, D)$ from Mlab 200R coupons.

### 5. AI Adaptive Scan Strategy and Bayesian Process Optimizer
- **Physics-informed AI adaptive scanning (`ai_adaptive`):** Compares each sliced layer against the previous solid layer to detect unsupported downskin overhangs, orders islands with a 2D decaying Gaussian thermal-superposition minimax optimizer to avoid interior thermal trapping, and modulates per-vector laser power across downskin overhangs, short turnaround vectors, and preheated regions. Per-segment power modulation couples directly into the live ANSYS MAPDL `BFE,E_CUR,HGEN` volumetric heat source, with a built-in Standard vs. AI Adaptive A/B benchmark (`POST /api/ai/ab-compare` and live ANSYS `POST /api/ansys/ab-jobs`).
- **Gaussian Process Bayesian optimizer (`POST /api/ai/optimize`):** Pure NumPy and SciPy Matérn-5/2 Gaussian Process surrogate with Expected Improvement acquisition over the Concept Laser Mlab 200R process window (70 to 200 W, 350 to 1750 mm/s, 60 to 120 um hatch). Supports `balanced_density`, `max_productivity`, and `low_stress` objectives with convergence and P-v exploration plots and one-click application to the 3D digital twin.

## WebXR Digital Twin and Learning Features

- **Cleanroom lab setup:** Models the Concept Laser Mlab 200R, docked inert glove-box handling station, Argon 5.0 and Nitrogen cylinder rack with flow indicators, ATEX wet-separator vacuum, and 650 C stress-relief furnace. Supports desktop `WASD`/`Q-E` movement and WebXR (`immersive-vr` and `immersive-ar`).
- **Real-time melt-pool visuals:** 1024x1024 triple-canvas PBR powder bed (albedo, bump relief, and thermal emissive) showing chevron weld tracks, defect-specific bead shapes, spatter streaks, downwind vapor plume, and a 3D optics cutaway with moving XY galvo mirrors.
- **Interactive LPBF learning mode:** 7 world-anchored 3D lab pins, guided camera walkthrough, animated longitudinal melt-pool cutaway, hands-on defect troubleshooting lab with live coaching, drag-and-drop SOP and defect matching exercises, concept quiz, and Markdown lab report export.
- **Drag and drop:** Drag powder canisters, 3D parts, scan strategies, recoater blades, inert gases, or external `.stl` CAD models and `.yaml` configs onto the 3D printer, or grab and drag the build drawer, chamber door, and recoater blade directly in 3D.
- **Custom .STL CAD upload and 3D slicer (`stl_slicer.py`):** Pure-NumPy binary and ASCII `.stl` parser and vectorized Z-plane slicer (`POST /api/stl/upload`, `POST /api/stl/sample`, `GET /api/stl/{id}/mesh`). Automatically checks fit across the `50x50x80`, `70x70x80`, and `100x100x100 mm` Mlab 200R build modules, supports `+90 deg` X/Y/Z orientation, handles internal holes via even-odd contour parity, highlights downskin overhangs below 45 degrees, and feeds directly into AI Adaptive Scan and live layer-by-layer 3D exposure.

## Quickstart

### 1. Install Python Backend

```bash
python -m venv .venv
# Windows PowerShell
.venv\Scripts\Activate.ps1
# Linux / macOS
# source .venv/bin/activate

pip install -e ".[web,dev]"
```

### 2. Build Frontend and Start Web App

```bash
cd frontend && npm install && npm run build && cd ..
lpbf-sim web --port 8050
```

Open `http://127.0.0.1:8050` in your browser.

### 3. Optional Local ANSYS and VTK Extras

```bash
pip install -e ".[ansys,viz]"
```

Run `lpbf-sim doctor` to check detected `AWP_ROOT` installations and PyANSYS packages. On Windows, MAPDL launches with `-smp` by default to prevent MPI startup hangs, and `additive_cl/additive.exe` is detected automatically on ANSYS 2023 R1.

## CLI Usage

```bash
# Check local ANSYS and Python environment
lpbf-sim doctor

# List built-in alloys (Ti-6Al-4V, IN718, SS316L, AlSi10Mg)
lpbf-sim materials

# Run analytical single-track simulation
lpbf-sim run configs/ti64_single_track.yaml -o outputs/ti64_single

# Run live ANSYS MAPDL transient thermal FEA
lpbf-sim run configs/ti64_single_track.yaml --backend pymapdl -o outputs/ti64_mapdl

# Export standalone APDL macro (.mac) and scan path CSV
lpbf-sim export-apdl configs/in718_multitrack_hatch.yaml -o outputs/in718_apdl

# Run a 36-case SS316L Power x Speed DOE sweep
lpbf-sim doe configs/ss316l_doe_sweep.yaml -o outputs/ss316l_doe
```

## Project Layout

```text
.github/workflows/
  ci.yml                     # Ruff lint, pytest, CLI smoke tests, and frontend build
  ansys-self-hosted.yml      # Optional self-hosted runner for live ANSYS jobs
configs/                     # YAML simulation and DOE configs
docs/
  architecture.md            # Physics equations and solver architecture
  media/                     # Screenshots, Matplotlib plots, MP4 video, and GIF
frontend/                    # React, TypeScript, Tailwind, and Three.js WebXR app
src/lpbf_sim/
  config.py                  # Pydantic v2 configuration models
  materials.py               # Thermal, vaporization, and elastoplastic material tables
  parts.py                   # 5 benchmark 3D LPBF parts and layer slicing
  stl_slicer.py              # Binary/ASCII .STL parser, overhang detector, and 2D Z-slicer
  scan_path.py               # Island, meander, stripe, contour-hatch, and AI adaptive generators
  ai_scanner.py              # Overhang detection, thermal-superposition ordering, power modulation
  ai_optimizer.py            # Matern-5/2 Gaussian Process Bayesian process optimizer
  porosity.py                # Tang et al. porosity model and absorptivity fitting
  results.py                 # MeltPoolMetrics, StructuralMetrics, and transient frames
  jobs.py                    # Async background ANSYS job and A/B benchmark manager
  doe.py, postprocess.py     # DOE runner and Matplotlib plotting
  api.py, cli.py             # FastAPI backend and Typer CLI
  solvers/
    analytical.py            # Vectorized Eagar-Tsai solver
    pymapdl_solver.py        # Live PyMAPDL (SOLID70/SOLID185) and APDL deck builder
    pyadditive_solver.py     # Live ANSYS Additive Science (additive_cl and gRPC)
tests/                       # 37 unit, physics, AI, STL slicer, API, and mocked ANSYS tests
```

## License

MIT License. See [LICENSE](LICENSE).
