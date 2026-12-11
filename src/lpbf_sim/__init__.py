"""LPBF Simulation Tool: ANSYS (PyMAPDL & PyAdditive) + Python automation framework."""

from lpbf_sim.config import DOEConfig, SimulationConfig, load_doe_config, load_simulation_config
from lpbf_sim.materials import MaterialLibrary, MaterialProperties
from lpbf_sim.results import MeltPoolMetrics, MeltPoolRegime, SimulationResult
from lpbf_sim.scan_path import ScanPath, ScanSegment, generate_scan_path

__version__ = "0.1.0"

__all__ = [
    "__version__",
    "DOEConfig",
    "MaterialLibrary",
    "MaterialProperties",
    "MeltPoolMetrics",
    "MeltPoolRegime",
    "ScanPath",
    "ScanSegment",
    "SimulationConfig",
    "SimulationResult",
    "generate_scan_path",
    "load_doe_config",
    "load_simulation_config",
]
