import React from "react";
import { GripVertical, X } from "lucide-react";
import type {
  InertGasType,
  PartGeometryId,
  RecoaterBladeType,
  ScanStrategy,
  SimulationConfig,
} from "../types";

export type LabDragItem =
  | { kind: "powder"; material: string; label: string; sub: string; gas: InertGasType }
  | { kind: "part"; partId: PartGeometryId; label: string; sub: string }
  | { kind: "blade"; blade: RecoaterBladeType; label: string; sub: string }
  | { kind: "gas"; gas: InertGasType; label: string; sub: string }
  | { kind: "strategy"; strategy: ScanStrategy; label: string; sub: string };

export const DRAG_POWDERS: LabDragItem[] = [
  { kind: "powder", material: "Ti-6Al-4V", label: "CL 41TI ELI", sub: "Ti-6Al-4V · Ar", gas: "Ar" },
  { kind: "powder", material: "IN718", label: "CL 100NB", sub: "IN718 · Ar/N₂", gas: "Ar" },
  { kind: "powder", material: "SS316L", label: "CL 20ES", sub: "SS316L · N₂", gas: "N2" },
  { kind: "powder", material: "AlSi10Mg", label: "CL 31AL", sub: "AlSi10Mg · Ar", gas: "Ar" },
];

export const DRAG_PARTS: LabDragItem[] = [
  { kind: "part", partId: "custom_stl", label: "Aerospace Bracket .STL", sub: "Real 3D CAD slicer" },
  { kind: "part", partId: "overhang_bridge", label: "Overhang Bridge", sub: "Stress & curl test" },
  { kind: "part", partId: "density_cube", label: "Density Cube", sub: "10×10×10 mm" },
  { kind: "part", partId: "tensile_bar", label: "ASTM Tensile Bar", sub: "Dog-bone E8" },
  { kind: "part", partId: "hollow_cylinder", label: "Thin-Wall Ring", sub: "Circular contour" },
  { kind: "part", partId: "single_pad", label: "Mesoscale Pad", sub: "Single-track pad" },
];

export const DRAG_HARDWARE: LabDragItem[] = [
  { kind: "blade", blade: "Silicone Lip", label: "Silicone Lip", sub: "Soft · Overhang safe" },
  { kind: "blade", blade: "HSS Steel", label: "HSS Steel Blade", sub: "Rigid · Flatness" },
  { kind: "blade", blade: "Carbon Brush", label: "Carbon Brush", sub: "Compliant · Delicate" },
  { kind: "gas", gas: "Ar", label: "Argon 5.0", sub: "Reactive Ti / Al" },
  { kind: "gas", gas: "N2", label: "Nitrogen 5.0", sub: "SS316L / IN718" },
];

export const DRAG_STRATEGIES: LabDragItem[] = [
  { kind: "strategy", strategy: "ai_adaptive", label: "AI Adaptive Scan", sub: "Overhang + thermal AI" },
  { kind: "strategy", strategy: "island", label: "CL Island (67°)", sub: "Chessboard low-stress" },
  { kind: "strategy", strategy: "meander", label: "Bidirectional Meander", sub: "High productivity" },
  { kind: "strategy", strategy: "stripe", label: "Parallel Stripes", sub: "Unidirectional" },
  { kind: "strategy", strategy: "contour_hatch", label: "Contour + Hatch", sub: "Smooth surface Ra" },
];

interface DragDropLabTrayProps {
  config: SimulationConfig;
  currentBlade: RecoaterBladeType;
  currentGas: InertGasType;
  onDragStartItem: (item: LabDragItem) => void;
  onDragEndItem: () => void;
  onDropItem: (item: LabDragItem) => void;
  onClose: () => void;
}

export const DragDropLabTray: React.FC<DragDropLabTrayProps> = ({
  config,
  currentBlade,
  currentGas,
  onDragStartItem,
  onDragEndItem,
  onDropItem,
  onClose,
}) => {
  const isItemActive = (item: LabDragItem): boolean => {
    if (item.kind === "powder") return config.material === item.material;
    if (item.kind === "part") return config.scan.part_geometry === item.partId;
    if (item.kind === "blade") return currentBlade === item.blade;
    if (item.kind === "gas") return currentGas === item.gas;
    return config.scan.strategy === item.strategy;
  };

  const renderCard = (item: LabDragItem) => {
    const active = isItemActive(item);
    return (
      <div
        key={`${item.kind}-${item.label}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("application/x-lpbf-item", JSON.stringify(item));
          e.dataTransfer.effectAllowed = "copy";
          onDragStartItem(item);
        }}
        onDragEnd={onDragEndItem}
        onClick={() => onDropItem(item)}
        title="Drag onto the 3D Mlab 200R printer (or click to load)"
        className={`flex cursor-grab items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs transition active:cursor-grabbing ${
          active
            ? "border-orange-300 bg-orange-50/90 text-slate-900"
            : "border-slate-200/90 bg-white/90 text-slate-700 hover:border-slate-300 hover:bg-white"
        }`}
      >
        <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11.5px] font-semibold leading-tight">{item.label}</div>
          <div className="truncate text-[10px] text-slate-500">{item.sub}</div>
        </div>
      </div>
    );
  };

  return (
    <aside className="fixed bottom-24 left-5 top-20 z-25 flex w-[246px] flex-col overflow-hidden rounded-3xl border border-slate-900/8 bg-white/88 shadow-[0_28px_70px_-20px_rgba(15,23,42,0.22)] backdrop-blur-2xl sm:left-7">
      <div className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-2.5">
        <div>
          <h3 className="text-xs font-semibold text-slate-900">Drag &amp; Drop Lab Tray</h3>
          <p className="text-[10px] text-slate-500">Drag items onto the 3D Mlab 200R</p>
        </div>
        <button
          onClick={onClose}
          className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        <div className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Powder Canisters → Dosing Bed
          </div>
          <div className="space-y-1">{DRAG_POWDERS.map(renderCard)}</div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            3D Parts → Build Plate
          </div>
          <div className="space-y-1">{DRAG_PARTS.map(renderCard)}</div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Scan Strategies → Optics
          </div>
          <div className="space-y-1">{DRAG_STRATEGIES.map(renderCard)}</div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Blades &amp; Inert Gas → Chamber
          </div>
          <div className="space-y-1">{DRAG_HARDWARE.map(renderCard)}</div>
        </div>

        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 p-2 text-[10.5px] leading-relaxed text-slate-500">
          Tip: Drag any local <strong>.stl</strong> CAD part or <strong>.yaml</strong> config from
          your desktop directly onto the 3D lab, or grab &amp; drag the{" "}
          <strong>drawer, door, or recoater blade</strong> in 3D!
        </div>
      </div>
    </aside>
  );
};
