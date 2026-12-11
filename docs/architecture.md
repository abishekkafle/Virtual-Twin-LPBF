# Architecture & Physics Guide

## 1. Design Philosophy

Automating ANSYS simulations for Laser Powder Bed Fusion (LPBF) on GitHub introduces a core engineering tension:

- **High-fidelity FEA** requires commercial ANSYS licenses (`ANSYS MAPDL`, `ANSYS Additive`), which cannot run on public GitHub-hosted runners.
- **Reproducible software engineering** requires automated CI/CD, unit tests, schema validation, and runnable examples for collaborators who do not have a local ANSYS license.

`lpbf-sim` resolves this with a **pluggable 3-backend architecture** sharing a single YAML configuration schema, material database, scan-path generator, and post-processing pipeline:

```text
YAML Config ──▶ Pydantic Validation ──▶ MaterialLibrary + ScanPath
                                               │
                 ┌─────────────────────────────┼─────────────────────────────┐
                 ▼                             ▼                             ▼
       AnalyticalEagarTsaiSolver         PyMapdlSolver               PyAdditiveSolver
       (Pure Python, CI-ready)     (Live gRPC or APDL .mac)     (Additive Science gRPC)
                 │                             │                             │
                 └─────────────────────────────┴─────────────────────────────┘
                                               ▼
                     SimulationResult ──▶ JSON / CSV / Matplotlib / VTK
```

---

## 2. Physics Formulations

### 2.1 Eagar-Tsai Analytical Solver (`backend: analytical`)

For a Gaussian laser beam of power $P$, absorptivity $A$, $1/e^2$ radius $r_b = 2\sigma$, moving at speed $v$ along $+x$ over a semi-infinite solid at preheat temperature $T_0$:

$$T(\xi, y, z) = T_0 + \frac{A P}{\pi \rho c_p \sqrt{4\pi \alpha}} \int_0^{t_{\max}} \frac{d\tau}{\sqrt{\tau}\,(2\alpha\tau + \sigma^2)} \exp\!\left( -\frac{(\xi + v\tau)^2 + y^2}{4\alpha\tau + 2\sigma^2} - \frac{z^2}{4\alpha\tau} \right)$$

where $\xi = x - v t$ is the moving-frame coordinate and $\alpha = k / (\rho c_{p,\text{eff}})$. To eliminate the integrable $1/\sqrt{\tau}$ singularity at $\tau = 0$, the solver uses the substitution $u = \sqrt{\tau}$ with clustered Gauss-Legendre quadrature.

### 2.2 ANSYS MAPDL / PyMAPDL Solver (`backend: pymapdl`)

The MAPDL backend builds a 3D transient thermal finite-element model in SI units:

- **Elements:** 3D thermal solid bricks (`SOLID70` or `SOLID278`) with a finer mesh in the powder layers and coarser mesh in the substrate.
- **Materials:** Temperature-dependent bulk conductivity $k(T)$, porosity-scaled powder-bed conductivity $k_{\text{powder}}(T)$, and apparent specific heat $c_{p,\text{eff}}(T)$ capturing latent heat of fusion across $[T_{\text{solidus}}, T_{\text{liquidus}}]$.
- **Element Birth & Death:** Powder layers are initially deactivated (`EKILL`) and progressively activated (`EALIVE`) layer by layer.
- **Moving Heat Source:** Volumetric Goldak double-ellipsoid (or Beer-Lambert Gaussian) heat generation applied via `BFE,E_CUR,HGEN` at each transient time step along the scan trajectory.
- **Boundary Conditions:** Fixed preheat temperature at $z = 0$ (build plate) and surface convection at the top surface.

### 2.3 ANSYS Additive Science (`backend: pyadditive`)

Maps the same YAML machine/material specification onto `ansys-additive-core` (`SingleBeadInput`, `PorosityInput`, `MicrostructureInput`) targeting an ANSYS Additive Server (`localhost:50052` by default).

---

## 3. Regime Classification Criteria

Each run classifies the predicted melt pool into one of six operating regimes:

| Regime | Criterion |
| :--- | :--- |
| `no_melting` | $T_{\max} < T_{\text{liquidus}}$ |
| `lack_of_fusion` | $D < 1.1\,t_{\text{layer}}$ or $W < 1.05\,h_{\text{hatch}}$ |
| `keyholing` | $D / W > 0.85$ or $T_{\max} > 1.25\,T_{\text{boil}}$ |
| `balling_risk` | $L / W > 4.5$ |
| `transition` | $0.55 < D / W \le 0.85$ |
| `conduction` | Stable nominal LPBF window |
