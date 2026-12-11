import React from "react";
import type { MeltPoolMetrics, PorosityDTO, SimulationConfig } from "../types";
import { REGIME_META } from "../utils/colormap";

interface MeltPoolPhysicsDiagramProps {
  config: SimulationConfig;
  metrics: MeltPoolMetrics | null;
  porosity: PorosityDTO | null;
  liquidusTempK: number;
  boilingTempK: number;
}

/**
 * Animated longitudinal micro-scale LPBF melt-pool physics cutaway.
 * Continuously animates laser photon wavefronts, Argon cross-flow, powder feed,
 * Marangoni thermocapillary circulation, rising vapor plume & spatter, and
 * keyhole cavity dynamics in sync with live P, v, h, t and solver metrics.
 */
export const MeltPoolPhysicsDiagram: React.FC<MeltPoolPhysicsDiagramProps> = ({
  config,
  metrics,
  porosity,
  liquidusTempK,
  boilingTempK,
}) => {
  const widthUm = metrics?.width_um ?? 110;
  const depthUm = metrics?.depth_um ?? 55;
  const lengthUm = metrics?.length_um ?? 220;
  const peakT = metrics?.peak_temp_k ?? 2700;
  const regime = metrics?.regime ?? "conduction";
  const layerUm = config.process.layer_thickness_um;
  const regimeMeta = REGIME_META[regime];

  const isKeyhole = regime === "keyholing" || depthUm / Math.max(widthUm, 1) > 0.75;
  const isLoF = regime === "lack_of_fusion" || depthUm < layerUm * 1.05;
  const isBalling = regime === "balling_risk";
  const isNoMelt = regime === "no_melting";

  // Animation speed scales physically with laser scan speed v!
  const speedNorm = Math.max(0.4, Math.min(2.4, config.laser.scan_speed_mm_s / 900));
  const flowDur = (1.6 / speedNorm).toFixed(2);
  const marangoniDur = (isKeyhole ? 0.65 : 1.15).toFixed(2);

  // SVG coordinate system: 380 x 214
  const surfY = 76;
  const scaleUmToPx = 0.56;
  const layerPx = Math.max(12, Math.min(28, layerUm * scaleUmToPx));
  const subY = surfY + layerPx;

  const laserX = 238;
  const beamPx = Math.max(14, Math.min(34, config.laser.beam_diameter_um * 0.28));
  const poolFrontPx = Math.max(16, Math.min(44, beamPx * 0.95));
  const poolTailPx = isNoMelt ? 0 : Math.max(36, Math.min(165, lengthUm * 0.42));
  const poolDepthPx = isNoMelt ? 0 : Math.max(12, Math.min(92, depthUm * scaleUmToPx));

  const khDepthPx = isKeyhole
    ? Math.min(poolDepthPx * 0.72, 56)
    : regime === "transition"
      ? Math.min(poolDepthPx * 0.24, 18)
      : 0;

  const poolPath = isNoMelt
    ? ""
    : `M ${laserX - poolTailPx} ${surfY}
       Q ${laserX - poolTailPx * 0.55} ${surfY + poolDepthPx * 0.85},
         ${laserX - 6} ${surfY + poolDepthPx}
       Q ${laserX + poolFrontPx * 0.72} ${surfY + poolDepthPx * 0.92},
         ${laserX + poolFrontPx} ${surfY}
       Z`;

  const hazPath = isNoMelt
    ? ""
    : `M ${laserX - poolTailPx - 20} ${surfY}
       Q ${laserX - poolTailPx * 0.55} ${surfY + (poolDepthPx + 18) * 0.9},
         ${laserX - 4} ${surfY + poolDepthPx + 18}
       Q ${laserX + poolFrontPx * 0.78 + 10} ${surfY + (poolDepthPx + 14) * 0.9},
         ${laserX + poolFrontPx + 12} ${surfY}
       Z`;

  // Powder spheres ahead of the laser (animated sliding into melt front in laser frame!)
  const powderDots: { cx: number; cy: number; r: number }[] = [];
  for (let x = laserX + poolFrontPx + 6; x < 394; x += 12) {
    for (let row = 0; row < 2; row++) {
      const cy = surfY + 5 + row * Math.max(7, layerPx * 0.48);
      if (cy < subY - 2) {
        powderDots.push({ cx: x + (row % 2) * 5, cy, r: 4.0 });
      }
    }
  }

  return (
    <div className="space-y-2 rounded-xl border border-slate-200/90 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-slate-900">
            Live Micro-Scale Melt-Pool Physics
          </div>
          <div className="text-[10.5px] text-slate-500">
            Animated XZ cutaway · Laser scan → ({config.laser.scan_speed_mm_s} mm/s)
          </div>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${regimeMeta.bg} ${regimeMeta.text} ${regimeMeta.border}`}
        >
          {regimeMeta.label}
        </span>
      </div>

      <svg
        viewBox="0 0 380 214"
        className="w-full overflow-hidden rounded-lg border border-slate-200/80 bg-slate-50"
        role="img"
        aria-label="Animated LPBF melt-pool longitudinal physics cutaway"
      >
        <defs>
          <linearGradient id="mpLaserGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.12" />
            <stop offset="65%" stopColor="#38bdf8" stopOpacity="0.52" />
            <stop offset="100%" stopColor="#f97316" stopOpacity="0.88" />
          </linearGradient>
          <radialGradient id="mpMoltenGrad" cx="68%" cy="22%" r="76%">
            <stop offset="0%" stopColor="#fef9c3" />
            <stop offset="28%" stopColor="#fb923c" />
            <stop offset="68%" stopColor="#ea580c" />
            <stop offset="100%" stopColor="#991b1b" />
          </radialGradient>
          <linearGradient id="mpPlumeGrad" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#fb923c" stopOpacity="0.55" />
            <stop offset="55%" stopColor="#94a3b8" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#cbd5e1" stopOpacity="0.0" />
          </linearGradient>
          <clipPath id="mpPowderClip">
            <rect
              x={laserX + poolFrontPx - 2}
              y={surfY}
              width={380 - (laserX + poolFrontPx - 2)}
              height={layerPx}
            />
          </clipPath>
        </defs>

        {/* Chamber Argon Cross-Flow Header + Animated Laminar Streamlines */}
        <rect x="0" y="0" width="380" height={surfY} fill="#f8fafc" />
        {[16, 32, 48].map((ay, idx) => (
          <line
            key={ay}
            x1="12"
            y1={ay}
            x2="365"
            y2={ay}
            stroke="#38bdf8"
            strokeWidth="1.1"
            strokeOpacity={0.35 + idx * 0.08}
            strokeDasharray="10 18"
          >
            <animate
              attributeName="stroke-dashoffset"
              from="0"
              to="28"
              dur={`${1.1 + idx * 0.2}s`}
              repeatCount="indefinite"
            />
          </line>
        ))}
        <text x="326" y="13" fontSize="8" fill="#0369a1" fontWeight="600">
          ← Ar flow
        </text>

        {/* Substrate Baseplate (Solid Alloy) */}
        <rect x="0" y={subY} width="380" height={214 - subY} fill="#cbd5e1" />
        <text x="10" y="202" fontSize="8.5" fill="#475569" fontWeight="600">
          Dense Substrate / Previous Layers ({config.material})
        </text>

        {/* Solidified Track Behind Laser (Consolidated MAT 1) */}
        {!isNoMelt && (
          <path
            d={
              isBalling
                ? `M 0 ${surfY + 2} Q 26 ${surfY - 7}, 50 ${surfY + 2} Q 76 ${surfY - 7}, 100 ${surfY + 2} L ${Math.max(100, laserX - poolTailPx)} ${surfY + 2} L ${Math.max(100, laserX - poolTailPx)} ${subY} L 0 ${subY} Z`
                : `M 0 ${surfY - 2} L ${Math.max(10, laserX - poolTailPx + 6)} ${surfY - 2} L ${Math.max(10, laserX - poolTailPx + 6)} ${subY} L 0 ${subY} Z`
            }
            fill="#94a3b8"
            stroke="#64748b"
            strokeWidth="0.9"
          />
        )}

        {/* Unmelted Powder Layer Band Ahead of Laser (Animated conveyor in laser reference frame!) */}
        <rect
          x={laserX + poolFrontPx - 2}
          y={surfY}
          width={380 - (laserX + poolFrontPx - 2)}
          height={layerPx}
          fill="#e2e8f0"
        />
        <g clipPath="url(#mpPowderClip)">
          <g>
            <animateTransform
              attributeName="transform"
              type="translate"
              from="0 0"
              to="-12 0"
              dur={`${flowDur}s`}
              repeatCount="indefinite"
            />
            {powderDots.map((d, idx) => (
              <circle
                key={idx}
                cx={d.cx}
                cy={d.cy}
                r={d.r}
                fill="#94a3b8"
                stroke="#64748b"
                strokeWidth="0.6"
              />
            ))}
          </g>
        </g>

        {/* Heat-Affected Zone (HAZ) */}
        {hazPath && <path d={hazPath} fill="#fdba74" fillOpacity="0.4" />}

        {/* Molten Pool (T >= T_liquidus) */}
        {poolPath && (
          <path
            d={poolPath}
            fill="url(#mpMoltenGrad)"
            stroke="#7c2d12"
            strokeWidth="1.2"
          />
        )}

        {/* Animated Rising Vapor Plume & Ejecta Spatter Droplets */}
        {!isNoMelt && (
          <g>
            <path
              d={`M ${laserX - 10} ${surfY}
                  Q ${laserX - 24} ${surfY - 28}, ${laserX - 40} ${surfY - 58}
                  L ${laserX - 10} ${surfY - 60}
                  Q ${laserX + 2} ${surfY - 26}, ${laserX + 10} ${surfY} Z`}
              fill="url(#mpPlumeGrad)"
            >
              <animate
                attributeName="opacity"
                values="0.65;0.95;0.72;0.9;0.65"
                dur="1.4s"
                repeatCount="indefinite"
              />
            </path>

            {/* Ballistic spatter sparks arcing upward & downwind */}
            {(isKeyhole ? [0, 1, 2, 3, 4] : [0, 1, 2]).map((si) => {
              const dx = -(28 + si * 18);
              const dy = -(26 + (si % 3) * 14);
              return (
                <circle key={si} cx={laserX - 2} cy={surfY - 2} r={isKeyhole ? 2.1 : 1.6} fill="#fef08a">
                  <animate
                    attributeName="cx"
                    values={`${laserX - 2};${laserX + dx * 0.5};${laserX + dx}`}
                    dur={`${0.75 + si * 0.16}s`}
                    begin={`${si * 0.18}s`}
                    repeatCount="indefinite"
                  />
                  <animate
                    attributeName="cy"
                    values={`${surfY - 2};${surfY + dy};${surfY + dy * 0.4}`}
                    dur={`${0.75 + si * 0.16}s`}
                    begin={`${si * 0.18}s`}
                    repeatCount="indefinite"
                  />
                  <animate
                    attributeName="opacity"
                    values="1;0.95;0"
                    dur={`${0.75 + si * 0.16}s`}
                    begin={`${si * 0.18}s`}
                    repeatCount="indefinite"
                  />
                </circle>
              );
            })}
          </g>
        )}

        {/* Animated Keyhole Vapor Recoil Cavity */}
        {khDepthPx > 4 && (
          <path
            d={`M ${laserX - beamPx * 0.42} ${surfY}
                Q ${laserX - beamPx * 0.25} ${surfY + khDepthPx},
                  ${laserX} ${surfY + khDepthPx}
                Q ${laserX + beamPx * 0.28} ${surfY + khDepthPx * 0.8},
                  ${laserX + beamPx * 0.42} ${surfY} Z`}
            fill="#fff7ed"
            fillOpacity="0.92"
            stroke="#f97316"
            strokeWidth="1"
          >
            <animate
              attributeName="fill-opacity"
              values="0.82;0.98;0.85"
              dur="0.45s"
              repeatCount="indefinite"
            />
          </path>
        )}

        {/* Animated Keyhole Pinch-Off Pore Bubble drifting into solidifying root */}
        {isKeyhole && (
          <g>
            <circle
              cx={laserX - 16}
              cy={surfY + poolDepthPx - 10}
              r="4.2"
              fill="#1e293b"
              stroke="#fef08a"
              strokeWidth="1"
            >
              <animate
                attributeName="cx"
                values={`${laserX - 4};${laserX - 28};${laserX - 44}`}
                dur="1.6s"
                repeatCount="indefinite"
              />
              <animate
                attributeName="opacity"
                values="0.2;1;0.85"
                dur="1.6s"
                repeatCount="indefinite"
              />
            </circle>
            <text
              x={laserX - 68}
              y={surfY + poolDepthPx + 14}
              fontSize="8"
              fill="#991b1b"
              fontWeight="700"
            >
              Keyhole pore pinch-off
            </text>
          </g>
        )}

        {/* Lack-of-Fusion Unmelted Gap Warning */}
        {isLoF && !isNoMelt && (
          <g>
            <rect
              x={laserX - poolTailPx * 0.5}
              y={subY - 5}
              width="38"
              height="6"
              rx="2"
              fill="#475569"
              opacity="0.78"
            >
              <animate
                attributeName="opacity"
                values="0.45;0.9;0.45"
                dur="1.2s"
                repeatCount="indefinite"
              />
            </rect>
            <text
              x={laserX - poolTailPx * 0.65}
              y={subY + 13}
              fontSize="8"
              fill="#b45309"
              fontWeight="700"
            >
              Lack-of-fusion gap (D &lt; t)
            </text>
          </g>
        )}

        {/* Animated Marangoni Thermocapillary Flow Loops inside Liquid Pool! */}
        {!isNoMelt && poolDepthPx > 16 && (
          <g opacity="0.92">
            <path
              d={`M ${laserX - 6} ${surfY + 6}
                  Q ${laserX - poolTailPx * 0.48} ${surfY + 5},
                    ${laserX - poolTailPx * 0.56} ${surfY + poolDepthPx * 0.5}
                  Q ${laserX - poolTailPx * 0.32} ${surfY + poolDepthPx * 0.72},
                    ${laserX - 10} ${surfY + poolDepthPx * 0.42}`}
              fill="none"
              stroke="#ffffff"
              strokeWidth="1.35"
              strokeDasharray="6 5"
            >
              <animate
                attributeName="stroke-dashoffset"
                from="22"
                to="0"
                dur={`${marangoniDur}s`}
                repeatCount="indefinite"
              />
            </path>
            <text
              x={Math.max(16, laserX - poolTailPx * 0.72)}
              y={surfY + Math.min(poolDepthPx * 0.65, 42)}
              fontSize="7.5"
              fill="#fff7ed"
              fontWeight="600"
            >
              Marangoni flow
            </text>
          </g>
        )}

        {/* Incoming Focused Gaussian Laser Beam + Animated Photon Energy Wavefronts */}
        <polygon
          points={`${laserX - beamPx * 0.9},0 ${laserX + beamPx * 0.9},0 ${laserX + beamPx * 0.45},${surfY} ${laserX - beamPx * 0.45},${surfY}`}
          fill="url(#mpLaserGrad)"
        />
        <line
          x1={laserX}
          y1="0"
          x2={laserX}
          y2={surfY}
          stroke="#e0f2fe"
          strokeWidth="2.2"
          strokeDasharray="6 8"
          strokeOpacity="0.85"
        >
          <animate
            attributeName="stroke-dashoffset"
            from="14"
            to="0"
            dur="0.45s"
            repeatCount="indefinite"
          />
        </line>
        <text x={laserX + beamPx * 0.55 + 4} y="16" fontSize="8.5" fill="#0369a1" fontWeight="600">
          {config.laser.power_w} W · {config.laser.beam_diameter_um} µm
        </text>

        {/* Layer Thickness (t) Dimension Guide */}
        <line x1="354" y1={surfY} x2="354" y2={subY} stroke="#0f172a" strokeWidth="1" />
        <line x1="350" y1={surfY} x2="358" y2={surfY} stroke="#0f172a" strokeWidth="1" />
        <line x1="350" y1={subY} x2="358" y2={subY} stroke="#0f172a" strokeWidth="1" />
        <text x="316" y={surfY + layerPx * 0.5 + 3} fontSize="8.5" fill="#0f172a" fontWeight="600">
          t={layerUm}µm
        </text>

        {/* Depth (D) Dimension Guide */}
        {!isNoMelt && (
          <g>
            <line
              x1={laserX + poolFrontPx + 10}
              y1={surfY}
              x2={laserX + poolFrontPx + 10}
              y2={surfY + poolDepthPx}
              stroke="#ea580c"
              strokeWidth="1.2"
            />
            <text
              x={laserX + poolFrontPx + 14}
              y={surfY + poolDepthPx * 0.65}
              fontSize="8.5"
              fill="#c2410c"
              fontWeight="700"
            >
              D={depthUm.toFixed(0)}µm
            </text>
          </g>
        )}

        <text x="8" y={surfY - 7} fontSize="8.5" fill="#334155" fontWeight="600">
          Solidified Bead (MAT 1)
        </text>
        <text x="278" y={surfY - 7} fontSize="8.5" fill="#475569" fontWeight="600">
          Powder Bed (MAT 2)
        </text>
      </svg>

      {/* Physics Readout Strip */}
      <div className="grid grid-cols-3 gap-1.5 text-[10.5px] tabular-nums">
        <div className="rounded-lg bg-slate-50 px-2 py-1">
          <div className="text-slate-400">Peak T / T_boil</div>
          <div className="font-semibold text-slate-800">
            {peakT.toFixed(0)} / {boilingTempK.toFixed(0)} K
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 px-2 py-1">
          <div className="text-slate-400">T_liq / D/W</div>
          <div className="font-semibold text-slate-800">
            {liquidusTempK.toFixed(0)} K · {(depthUm / Math.max(widthUm, 1)).toFixed(2)}
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 px-2 py-1">
          <div className="text-slate-400">Tang LoF</div>
          <div
            className={`font-semibold ${
              (porosity?.tang_lof_index ?? 1) <= 1.0 ? "text-emerald-700" : "text-amber-700"
            }`}
          >
            {porosity ? porosity.tang_lof_index.toFixed(2) : "—"} (
            {porosity ? `${porosity.relative_density_pct.toFixed(1)}%` : "—"})
          </div>
        </div>
      </div>
    </div>
  );
};
