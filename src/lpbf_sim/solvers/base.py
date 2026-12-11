"""Base solver interface, backend registry, and local ANSYS environment diagnostics."""

from __future__ import annotations

import importlib.util
import os
import platform
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from lpbf_sim.config import SimulationConfig
from lpbf_sim.results import SimulationResult


class BaseSolver(ABC):
    """Abstract base class implemented by all LPBF solver backends."""

    backend_name: str = "base"

    @abstractmethod
    def run(self, config: SimulationConfig, output_dir: Path) -> SimulationResult:
        """Execute the LPBF simulation and return standardized metrics/artifacts."""


@dataclass
class EnvironmentReport:
    """Diagnostic summary of local Python and ANSYS installations."""

    python_version: str
    os_name: str
    ansys_roots: dict[str, str] = field(default_factory=dict)
    mapdl_executables: list[str] = field(default_factory=list)
    additive_installs: list[str] = field(default_factory=list)
    packages: dict[str, bool] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "python_version": self.python_version,
            "os_name": self.os_name,
            "ansys_roots": self.ansys_roots,
            "mapdl_executables": self.mapdl_executables,
            "additive_installs": self.additive_installs,
            "packages": self.packages,
        }


def inspect_environment() -> EnvironmentReport:
    """Detect installed ANSYS roots, executables, and optional PyANSYS packages."""
    ansys_roots = {
        k: v for k, v in sorted(os.environ.items()) if k.upper().startswith("AWP_ROOT") and v
    }

    mapdl_exes: list[str] = []
    additive_dirs: list[str] = []

    for root in ansys_roots.values():
        root_path = Path(root)
        # Windows and Linux MAPDL executable checks
        for candidate in (
            root_path / "ansys" / "bin" / "winx64" / "ANSYS.exe",
            root_path / "ansys" / "bin" / "ansys",
        ):
            if candidate.exists():
                mapdl_exes.append(str(candidate))
        # Also detect versioned ANSYS*.exe (e.g., ANSYS231.exe)
        win_bin = root_path / "ansys" / "bin" / "winx64"
        if win_bin.exists():
            for exe in sorted(win_bin.glob("ANSYS*.exe")):
                if str(exe) not in mapdl_exes:
                    mapdl_exes.append(str(exe))

        for add_candidate in (
            root_path / "Additive" / "additive_cl",
            root_path / "Additive",
            root_path / "AddPrint",
        ):
            if add_candidate.exists():
                additive_dirs.append(str(add_candidate))
                break

    package_checks = {
        "numpy": "numpy",
        "scipy": "scipy",
        "matplotlib": "matplotlib",
        "pydantic": "pydantic",
        "typer": "typer",
        "pyvista": "pyvista",
        "ansys-mapdl-core": "ansys.mapdl.core",
        "ansys-additive-core": "ansys.additive.core",
        "ansys-fluent-core": "ansys.fluent.core",
    }
    def _has_module(mod_name: str) -> bool:
        try:
            return importlib.util.find_spec(mod_name) is not None
        except (ModuleNotFoundError, ValueError):
            return False

    packages = {
        label: _has_module(module_name)
        for label, module_name in package_checks.items()
    }

    return EnvironmentReport(
        python_version=platform.python_version(),
        os_name=f"{platform.system()} {platform.release()}",
        ansys_roots=ansys_roots,
        mapdl_executables=mapdl_exes,
        additive_installs=additive_dirs,
        packages=packages,
    )


def get_solver(backend: str) -> BaseSolver:
    """Instantiate a solver backend by name."""
    from lpbf_sim.solvers.analytical import AnalyticalEagarTsaiSolver
    from lpbf_sim.solvers.pyadditive_solver import PyAdditiveSolver
    from lpbf_sim.solvers.pymapdl_solver import PyMapdlSolver

    mapping: dict[str, type[BaseSolver]] = {
        "analytical": AnalyticalEagarTsaiSolver,
        "pymapdl": PyMapdlSolver,
        "pyadditive": PyAdditiveSolver,
    }
    key = backend.strip().lower()
    if key not in mapping:
        raise ValueError(f"Unsupported backend '{backend}'. Choose from: {', '.join(mapping)}")
    return mapping[key]()
