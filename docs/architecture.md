# Architecture and Physics Notes

## 1. Overview

Running ANSYS simulations for Laser Powder Bed Fusion (LPBF) in a public GitHub repository requires handling two different environments:

- High-fidelity FEA uses licensed ANSYS solvers (`ANSYS MAPDL`, `ANSYS Additive`) on a local workstation or HPC node.
- Automated testing and interactive screening need to run quickly in CI and in the browser without a commercial license.

`lpbf-sim` uses three solver backends that share a common YAML schema, material library, scan-path generator, and result format:

```text
YAML Config -> Pydantic Validation -> MaterialLibrary + ScanPath
                                             |
               +-----------------------------+-----------------------------+
               v                             v                             v
     AnalyticalEagarTsaiSolver         PyMapdlSolver               PyAdditiveSolver
     (Pure Python, CI-ready)     (Live gRPC or APDL .mac)     (additive_cl or gRPC)
               |                             |                             |
               +-----------------------------+-----------------------------+
                                             v
                   SimulationResult -> JSON / CSV / Matplotlib / VTK
```

## 2. Physics Formulations

### 2.1 Eagar-Tsai Analytical Solver (`backend: analytical`)

For a Gaussian laser beam of power $P$, absorptivity $A$, and $1/e^2$ radius $r_b = 2\sigma$ moving at speed $v$ along $+x$ over a semi-infinite solid at preheat temperature $T_0$:

$$T(\xi, y, z) = T_0 + \frac{A P}{\pi \rho c_p \sqrt{4\pi \alpha}} \int_0^{t_{\max}} \frac{d\tau}{\sqrt{\tau}\,(2\alpha\tau + \sigma^2)} \exp\!\left( -\frac{(\xi + v\tau)^2 + y^2}{4\alpha\tau + 2\sigma^2} - \frac{z^2}{4\alpha\tau} \right)$$

Here $\xi = x - v t$ is the moving-frame coordinate and $\alpha = k / (\rho c_{p,\text{eff}})$. To remove the integrable $1/\sqrt{\tau}$ singularity at $\tau = 0$, the solver substitutes $u = \sqrt{\tau}$ with cubic-clustered Gauss-Legendre quadrature.

### 2.2 ANSYS MAPDL / PyMAPDL Solver (`backend: pymapdl`)

The MAPDL backend constructs a 3D transient thermal finite-element model in SI units with optional sequential structural coupling:

- **Mesh and elements:** Mapped conformal hexahedral mesh (`SOLID70` or `SOLID278`) with fine elements in the powder layer and a 120 um fine heat-affected zone directly beneath it in the substrate.
- **Material consolidation (`MPCHG`):** Loose powder (`MAT 2`) uses Sih-Barlow scaled thermal conductivity below $T_{\text{liquidus}}$. After each solved load step, active powder elements whose nodal temperature reaches $T_{\text{liquidus}}$ are permanently switched to dense solid (`MAT 1`) via `MPCHG,1,ALL`.
- **Liquid convection and latent heat:** Latent heat of fusion is included via apparent specific heat $c_{p,\text{eff}}(T)$ across $[T_{\text{solidus}}, T_{\text{liquidus}}]$, and liquid conductivity above $T_{\text{liquidus}}$ is scaled for Marangoni recirculation.
- **Moving heat source:** Volumetric Goldak double-ellipsoid (or Beer-Lambert Gaussian) heat generation applied with `BFE,E_CUR,HGEN`. Penetration depth scales with King normalized enthalpy in transition and keyhole regimes.
- **Boundary conditions:** Fixed preheat temperature at $z = 0$ and a temperature-dependent top-surface film table (`*DIM,H_EFF_TBL`) combining gas convection, Stefan-Boltzmann radiation, and Hertz-Knudsen Langmuir evaporative cooling.
- **Sequential structural solve (`SOLID185`):** When `coupled_structural` is enabled, elements switch via `ETCHG,TTS`, peak thermal loads are read from `.rth` (`LDREAD,TEMP`) with temperature-dependent $E(T)$, $\alpha(T)$, and `TB,BISO` plasticity, and the model cools to ambient to obtain residual von Mises stress and Z-warpage.

### 2.3 ANSYS Additive Science (`backend: pyadditive`)

Maps the same machine and material configuration to either local ANSYS 2023 R1 `Additive/additive_cl/additive.exe` (`ThermalSolver`) or an ANSYS 2024 R1+ PyAdditive gRPC server (`localhost:50052` by default) for single-bead, porosity, and microstructure runs.

## 3. Melt-Pool Regime Criteria

Each simulation classifies the melt pool into one of six operating regimes:

| Regime | Criterion |
| :--- | :--- |
| `no_melting` | $T_{\max} < T_{\text{liquidus}}$ or zero melt dimensions |
| `lack_of_fusion` | $D < 1.05\,t_{\text{layer}}$ or $W < 1.0\,h_{\text{hatch}}$ |
| `keyholing` | $D / W > 0.75$ or $\Delta H / h_s > 10.0$ |
| `balling_risk` | $L / W > 5.0$ |
| `transition` | $0.50 < D / W \le 0.75$ or $\Delta H / h_s > 6.0$ |
| `conduction` | Stable nominal LPBF window |

## 4. AI Adaptive Scanning and Bayesian Optimization

### 4.1 Physics-Informed AI Adaptive Scan Strategy (`ai_scanner.py`)

For each sliced layer $k$, the controller performs three steps:

1. **Downskin overhang detection:** Samples points along each scan vector against the layer $k-1$ solid footprint to compute its unsupported fraction $f_{\text{ovh}} \in [0, 1]$.
2. **Thermal-superposition sequencing:** Models residual preheat from previously scanned islands using a 2D decaying Gaussian thermal kernel and orders islands via centrality-weighted greedy scheduling followed by minimax 2-opt swap refinement to reduce peak preheat and avoid interior thermal trapping.
3. **Closed-loop power modulation:** Scales vector laser power by $P_{\text{mod}} = P_{\text{nom}} \cdot \text{clip}(\gamma_{\text{ovh}} \gamma_{\text{short}} \gamma_{\text{preheat}}, 0.65, 1.0)$. In mesoscale FEA mode (`strategy: ai_adaptive`), modulated per-segment power is passed directly into each ANSYS MAPDL load step (`BFE,E_CUR,HGEN`).

### 4.2 Gaussian Process Bayesian Process Optimizer (`ai_optimizer.py`)

Searches $(P, v, h)$ inside the Mlab 200R operating envelope using an exact Matérn-5/2 Gaussian Process surrogate (Cholesky posterior) and analytical Expected Improvement over Latin-Hypercube candidate pools. Objective scores combine Eagar-Tsai melt-pool depth, Tang et al. lack-of-fusion overlap, keyhole and balling penalties, volumetric build rate $v \cdot h \cdot t$, and thermal gradient.

### 4.3 Custom STL CAD Slicer (`stl_slicer.py`)

Parses binary and ASCII `.stl` triangle meshes in pure NumPy without native CAD library dependencies. Meshes are optionally auto-scaled to fit the active Mlab 200R build module (`50x50x80`, `70x70x80`, or `100x100x100 mm`), grounded to $z = 0$, and analyzed for signed volume, surface area, and downskin overhang fraction ($n_z < -\cos 45^\circ$ above $z = 0.25\text{ mm}$). Each Z slice plane intersects triangles vectorially, chains edge segments into simplified closed polygon loops, and uses even-odd parity so internal bores and cooling passages hatch cleanly and extrude with real holes in Three.js.
