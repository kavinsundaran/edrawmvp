/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useRef, useState } from 'react';
import { ComputedPlane, PlaneStageData, Point2D } from '../../types/planes';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Download,
  Eye,
  EyeOff,
  Compass,
  Layers,
} from 'lucide-react';

interface PlaneOrthographicViewsProps {
  computed: ComputedPlane;
  hpColor?: string;
  vpColor?: string;
  isDark?: boolean;
  requestedViews?: 'BOTH' | 'TOP_ONLY' | 'FRONT_ONLY';
}

function buildClosedSmoothPath(pts: Point2D[]): string {
  if (pts.length < 3) return '';
  // Catmull-Rom closed spline for smooth projected ellipses of circular laminae
  const n = pts.length;
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d + ' Z';
}

function renderStageGeometry(
  pts: Point2D[],
  isClosedCurve: boolean,
  semiStraightIdx: number | undefined,
  strokeColor: string,
  fillColor: string,
  strokeWidth = 2.4
) {
  if (pts.length < 2) return null;
  if (isClosedCurve && pts.length >= 6) {
    const d = buildClosedSmoothPath(pts);
    return (
      <path
        d={d}
        fill={fillColor}
        fillOpacity={0.14}
        stroke={strokeColor}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    );
  }

  const ptsStr = pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  return (
    <polygon
      points={ptsStr}
      fill={fillColor}
      fillOpacity={0.14}
      stroke={strokeColor}
      strokeWidth={strokeWidth}
      strokeLinejoin="round"
    />
  );
}

export const PlaneOrthographicViews: React.FC<PlaneOrthographicViewsProps> = ({
  computed,
  hpColor = '#2563eb',
  vpColor = '#dc2626',
  isDark = false,
  requestedViews = 'BOTH',
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [startPan, setStartPan] = useState({ x: 0, y: 0 });

  const [showConstruction, setShowConstruction] = useState(true);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [showTraces, setShowTraces] = useState(true);
  const [focusedStage, setFocusedStage] = useState<'ALL' | 1 | 2 | 3>('ALL');

  const mmScale = 2.1;

  // Compute dynamic bounding box across all stages & auxiliary view so everything always fits cleanly
  const bounds = useMemo(() => {
    const allPts: Point2D[] = [{ x: 0, y: 0 }, { x: 450, y: 0 }];
    const stages =
      focusedStage === 'ALL'
        ? computed.stages
        : computed.stages.filter((s) => s.stageNumber === focusedStage);

    stages.forEach((st) => {
      st.topView.forEach((p) => allPts.push(p));
      st.frontView.forEach((p) => allPts.push(p));
    });

    if (computed.auxiliaryView) {
      allPts.push(computed.auxiliaryView.axisP1, computed.auxiliaryView.axisP2);
      computed.auxiliaryView.projectedPoints.forEach((p) => allPts.push(p));
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of allPts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const padX = 45;
    const padY = 48;
    const vbMinX = (minX - padX) * mmScale;
    const vbMaxX = (maxX + padX) * mmScale;
    // Remember SVG Y is inverted relative to engineering Y
    const vbMinY = -(maxY + padY) * mmScale;
    const vbMaxY = -(minY - padY) * mmScale;

    return {
      minX: vbMinX,
      minY: vbMinY,
      width: Math.max(480, vbMaxX - vbMinX),
      height: Math.max(360, vbMaxY - vbMinY),
      xyLeft: (minX - 30) * mmScale,
      xyRight: (maxX + 30) * mmScale,
    };
  }, [computed, focusedStage]);

  const toSvg = (p: Point2D): Point2D => ({
    x: p.x * mmScale,
    y: -p.y * mmScale,
  });

  const exportAsPng = () => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const svgData = new XMLSerializer().serializeToString(svgEl);
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = Math.round((1600 * bounds.height) / bounds.width);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    const blob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      ctx.fillStyle = isDark ? '#0f172a' : '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const link = document.createElement('a');
      link.download = `capybara-planes-${computed.input.shape.toLowerCase()}-${Date.now()}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    img.src = url;
  };

  if (!computed.isValid || computed.stages.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 p-6 text-center text-xs text-amber-800 dark:text-amber-300">
        Orthographic projections are paused until the geometric validation checks pass. See Validation Results below.
      </div>
    );
  }

  const stagesToRender =
    focusedStage === 'ALL'
      ? computed.stages
      : computed.stages.filter((s) => s.stageNumber === focusedStage);

  const finalStage = computed.finalStage || computed.stages[computed.stages.length - 1];
  const isFirstAngle = computed.input.projectionSystem === 'FIRST_ANGLE';

  // Isolated Single-View SVG Renderer for D (Top View) & E (Front View) cards
  const renderFocusedViewCard = (
    viewType: 'TOP' | 'FRONT',
    stage: PlaneStageData
  ) => {
    const pts = viewType === 'TOP' ? stage.topView : stage.frontView;
    const labels = viewType === 'TOP' ? stage.labelsTop : stage.labelsFront;
    const color = viewType === 'TOP' ? hpColor : vpColor;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs) - 24;
    const maxX = Math.max(...xs) + 24;
    const minY = Math.min(...ys, 0) - 22;
    const maxY = Math.max(...ys, 0) + 22;
    const vbX = minX * mmScale;
    const vbY = -maxY * mmScale;
    const vbW = Math.max(160, (maxX - minX) * mmScale);
    const vbH = Math.max(140, (maxY - minY) * mmScale);

    return (
      <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col gap-2 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-xs" style={{ backgroundColor: color }} />
            <h3 className="text-xs font-bold text-[#202044] dark:text-slate-100">
              {viewType === 'TOP' ? 'D. Final Top View (Plan)' : 'E. Final Front View (Elevation)'}
            </h3>
          </div>
          <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
            {viewType === 'TOP'
              ? isFirstAngle
                ? 'Below XY (HP)'
                : 'Above XY (HP)'
              : isFirstAngle
              ? 'Above XY (VP)'
              : 'Below XY (VP)'}
          </span>
        </div>

        <svg
          viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
          className="w-full h-52 rounded-xl bg-[#FAF9FE] dark:bg-slate-950/60 border border-[#F0ECF9] dark:border-slate-800"
        >
          {/* XY Reference line */}
          <line
            x1={vbX + 8}
            y1={0}
            x2={vbX + vbW - 8}
            y2={0}
            stroke={isDark ? '#cbd5e1' : '#0f172a'}
            strokeWidth={1.6}
          />
          <text
            x={vbX + 12}
            y={-5}
            fontSize={10}
            fontWeight="bold"
            fill={isDark ? '#cbd5e1' : '#0f172a'}
          >
            X
          </text>
          <text
            x={vbX + vbW - 18}
            y={-5}
            fontSize={10}
            fontWeight="bold"
            fill={isDark ? '#cbd5e1' : '#0f172a'}
          >
            Y
          </text>

          {/* Projectors to XY */}
          {showConstruction &&
            pts.map((p, i) => {
              if (stage.isClosedCurve && i % 3 !== 0) return null;
              const sp = toSvg(p);
              return (
                <line
                  key={`fp-${i}`}
                  x1={sp.x}
                  y1={sp.y}
                  x2={sp.x}
                  y2={0}
                  stroke={isDark ? '#475569' : '#94a3b8'}
                  strokeWidth={0.9}
                  strokeDasharray="3 3"
                />
              );
            })}

          {renderStageGeometry(
            pts.map(toSvg),
            stage.isClosedCurve,
            stage.semiCircleStraightEdgeIndex,
            color,
            color,
            2.4
          )}

          {showAnnotations &&
            pts.map((p, i) => {
              if (stage.isClosedCurve && i % 3 !== 0) return null;
              const sp = toSvg(p);
              return (
                <g key={`fpt-${i}`}>
                  <circle cx={sp.x} cy={sp.y} r={3.2} fill={color} />
                  <text
                    x={sp.x + 5}
                    y={sp.y - 5}
                    fontSize={11}
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="bold"
                    fill={color}
                  >
                    {labels[i]}
                  </text>
                </g>
              );
            })}
        </svg>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Main Multi-Stage Construction Drafting Sheet */}
      <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
        {/* Toolbar */}
        <div className="px-4 py-2.5 border-b border-[#F0ECF9] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-[#FAF9FE] dark:bg-slate-900/90 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-[#202044] dark:text-slate-100 mr-1 flex items-center gap-1.5">
              <Compass className="w-4 h-4 text-[#7138E8]" />
              <span>Orthographic Construction Sheet</span>
            </span>
            <span className="px-2 py-0.5 rounded-md bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-200 font-mono text-[10px] font-semibold">
              {isFirstAngle ? '1st Angle (FV↑ / TV↓)' : '3rd Angle (TV↑ / FV↓)'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Stage Filter */}
            <div className="flex items-center rounded-lg bg-white dark:bg-slate-800 border border-[#E8E2F5] dark:border-slate-700 p-0.5 text-[11px]">
              {(['ALL', 1, 2, 3] as const).map((st) => {
                if (typeof st === 'number' && st > computed.stages.length) return null;
                return (
                  <button
                    key={String(st)}
                    type="button"
                    onClick={() => setFocusedStage(st)}
                    className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer transition ${
                      focusedStage === st
                        ? 'bg-[#7138E8] text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {st === 'ALL' ? 'All Stages' : `Stage ${st}`}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowConstruction((v) => !v)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                showConstruction
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-200 border-[#D9CCF8] dark:border-purple-800'
                  : 'bg-white dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
              }`}
            >
              {showConstruction ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              <span>Construction</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAnnotations((v) => !v)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                showAnnotations
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-200 border-[#D9CCF8] dark:border-purple-800'
                  : 'bg-white dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
              }`}
            >
              {showAnnotations ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              <span>Labels</span>
            </button>

            {(computed.traces.hasHT || computed.traces.hasVT) && (
              <button
                type="button"
                onClick={() => setShowTraces((v) => !v)}
                className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                  showTraces
                    ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                    : 'bg-white dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>Traces</span>
              </button>
            )}

            <div className="flex items-center gap-0.5 ml-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.4, z * 1.15))}
                className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-[#E8E2F5] dark:border-slate-700 hover:bg-slate-100 cursor-pointer"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.55, z * 0.87))}
                className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-[#E8E2F5] dark:border-slate-700 hover:bg-slate-100 cursor-pointer"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-[#E8E2F5] dark:border-slate-700 hover:bg-slate-100 cursor-pointer"
                title="Reset Pan & Zoom"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={exportAsPng}
                className="px-2.5 py-1 rounded-lg bg-[#7138E8] hover:bg-[#5E28D1] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                title="Download High-Res PNG"
              >
                <Download className="w-3 h-3" />
                <span>PNG</span>
              </button>
            </div>
          </div>
        </div>

        {/* SVG Drawing Area */}
        <div
          className="relative w-full h-[460px] bg-cad-grid overflow-hidden cursor-grab active:cursor-grabbing select-none"
          onMouseDown={(e) => {
            setIsPanning(true);
            setStartPan({ x: e.clientX - pan.x, y: e.clientY - pan.y });
          }}
          onMouseMove={(e) => {
            if (!isPanning) return;
            setPan({ x: e.clientX - startPan.x, y: e.clientY - startPan.y });
          }}
          onMouseUp={() => setIsPanning(false)}
          onMouseLeave={() => setIsPanning(false)}
        >
          <svg
            ref={svgRef}
            viewBox={`${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`}
            className="w-full h-full"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
          >
            {/* XY Reference Line */}
            <line
              x1={bounds.xyLeft}
              y1={0}
              x2={bounds.xyRight}
              y2={0}
              stroke={isDark ? '#e2e8f0' : '#0f172a'}
              strokeWidth={2}
            />
            {showAnnotations && (
              <>
                <text
                  x={bounds.xyLeft - 14}
                  y={4}
                  fontSize={13}
                  fontWeight="bold"
                  fontFamily="JetBrains Mono, monospace"
                  fill={isDark ? '#e2e8f0' : '#0f172a'}
                >
                  X
                </text>
                <text
                  x={bounds.xyRight + 6}
                  y={4}
                  fontSize={13}
                  fontWeight="bold"
                  fontFamily="JetBrains Mono, monospace"
                  fill={isDark ? '#e2e8f0' : '#0f172a'}
                >
                  Y
                </text>
              </>
            )}

            {/* Stages */}
            {stagesToRender.map((stage) => (
              <g key={stage.stageNumber}>
                {/* Stage Header Tag */}
                {showAnnotations && (
                  <text
                    x={stage.stageOriginX * mmScale}
                    y={bounds.minY + 22}
                    fontSize={11}
                    fontWeight="bold"
                    fontFamily="Space Grotesk, sans-serif"
                    fill="#7138E8"
                  >
                    STAGE {stage.stageNumber}
                  </text>
                )}

                {/* Construction Lines: Projectors, Loci, Angle Refs */}
                {showConstruction &&
                  stage.constructionLines.map((cl, idx) => {
                    const p1 = toSvg({ x: cl.x1, y: cl.y1 });
                    const p2 = toSvg({ x: cl.x2, y: cl.y2 });
                    const isLocus = cl.kind === 'LOCUS';
                    const isAngleRef = cl.kind === 'ANGLE_REF';
                    return (
                      <line
                        key={`cl-${stage.stageNumber}-${idx}`}
                        x1={p1.x}
                        y1={p1.y}
                        x2={p2.x}
                        y2={p2.y}
                        stroke={
                          isAngleRef
                            ? '#f59e0b'
                            : isLocus
                            ? isDark
                              ? '#64748b'
                              : '#94a3b8'
                            : isDark
                            ? '#475569'
                            : '#cbd5e1'
                        }
                        strokeWidth={isAngleRef ? 1.4 : 1.0}
                        strokeDasharray={isLocus ? '4 4' : isAngleRef ? '6 3' : undefined}
                      />
                    );
                  })}

                {/* Compass Arcs */}
                {showConstruction &&
                  stage.constructionArcs.map((arc, idx) => {
                    const c = toSvg({ x: arc.cx, y: arc.cy });
                    const r = arc.r * mmScale;
                    const sRad = (arc.startAngleDeg * Math.PI) / 180;
                    const eRad = (arc.endAngleDeg * Math.PI) / 180;
                    const x1 = c.x + r * Math.cos(sRad);
                    const y1 = c.y - r * Math.sin(sRad);
                    const x2 = c.x + r * Math.cos(eRad);
                    const y2 = c.y - r * Math.sin(eRad);
                    return (
                      <path
                        key={`arc-${stage.stageNumber}-${idx}`}
                        d={`M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 0 0 ${x2.toFixed(2)} ${y2.toFixed(2)}`}
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth={1.3}
                        strokeDasharray="4 3"
                      />
                    );
                  })}

                {/* Angle Labels */}
                {showAnnotations &&
                  stage.angleArcs.map((aa, idx) => {
                    const c = toSvg({ x: aa.cx, y: aa.cy });
                    return (
                      <text
                        key={`aa-${stage.stageNumber}-${idx}`}
                        x={c.x + 28}
                        y={c.y - 12}
                        fontSize={11}
                        fontWeight="bold"
                        fontFamily="JetBrains Mono, monospace"
                        fill="#d97706"
                      >
                        {aa.label}
                      </text>
                    );
                  })}

                {/* Top View Polygon/Curve */}
                {requestedViews !== 'FRONT_ONLY' &&
                  renderStageGeometry(
                    stage.topView.map(toSvg),
                    stage.isClosedCurve,
                    stage.semiCircleStraightEdgeIndex,
                    hpColor,
                    hpColor,
                    stage.stageNumber === finalStage.stageNumber ? 2.6 : 1.9
                  )}

                {/* Front View Polygon/Curve */}
                {requestedViews !== 'TOP_ONLY' &&
                  renderStageGeometry(
                    stage.frontView.map(toSvg),
                    stage.isClosedCurve,
                    stage.semiCircleStraightEdgeIndex,
                    vpColor,
                    vpColor,
                    stage.stageNumber === finalStage.stageNumber ? 2.6 : 1.9
                  )}

                {/* Vertex Points & Labels */}
                {showAnnotations &&
                  stage.topView.map((pt, i) => {
                    if (stage.isClosedCurve && i % 3 !== 0) return null;
                    const sp = toSvg(pt);
                    return (
                      <g key={`tv-${stage.stageNumber}-${i}`}>
                        {requestedViews !== 'FRONT_ONLY' && (
                          <>
                            <circle cx={sp.x} cy={sp.y} r={3} fill={hpColor} />
                            <text
                              x={sp.x + 4}
                              y={sp.y + 12}
                              fontSize={10.5}
                              fontFamily="JetBrains Mono, monospace"
                              fontWeight="bold"
                              fill={hpColor}
                            >
                              {stage.labelsTop[i]}
                            </text>
                          </>
                        )}
                      </g>
                    );
                  })}

                {showAnnotations &&
                  stage.frontView.map((pt, i) => {
                    if (stage.isClosedCurve && i % 3 !== 0) return null;
                    const sp = toSvg(pt);
                    return (
                      <g key={`fv-${stage.stageNumber}-${i}`}>
                        {requestedViews !== 'TOP_ONLY' && (
                          <>
                            <circle cx={sp.x} cy={sp.y} r={3} fill={vpColor} />
                            <text
                              x={sp.x + 4}
                              y={sp.y - 6}
                              fontSize={10.5}
                              fontFamily="JetBrains Mono, monospace"
                              fontWeight="bold"
                              fill={vpColor}
                            >
                              {stage.labelsFront[i]}
                            </text>
                          </>
                        )}
                      </g>
                    );
                  })}
              </g>
            ))}

            {/* Plane Traces (HT & VT) */}
            {showTraces && computed.input.showTraces && computed.traces.htLine && (
              <g>
                <line
                  x1={toSvg(computed.traces.htLine[0]).x}
                  y1={toSvg(computed.traces.htLine[0]).y}
                  x2={toSvg(computed.traces.htLine[1]).x}
                  y2={toSvg(computed.traces.htLine[1]).y}
                  stroke="#d97706"
                  strokeWidth={2}
                  strokeDasharray="8 4 2 4"
                />
                {showAnnotations && (
                  <text
                    x={toSvg(computed.traces.htLine[1]).x + 5}
                    y={toSvg(computed.traces.htLine[1]).y}
                    fontSize={11}
                    fontWeight="bold"
                    fontFamily="JetBrains Mono, monospace"
                    fill="#d97706"
                  >
                    HT
                  </text>
                )}
              </g>
            )}

            {showTraces && computed.input.showTraces && computed.traces.vtLine && (
              <g>
                <line
                  x1={toSvg(computed.traces.vtLine[0]).x}
                  y1={toSvg(computed.traces.vtLine[0]).y}
                  x2={toSvg(computed.traces.vtLine[1]).x}
                  y2={toSvg(computed.traces.vtLine[1]).y}
                  stroke="#9333ea"
                  strokeWidth={2}
                  strokeDasharray="8 4 2 4"
                />
                {showAnnotations && (
                  <text
                    x={toSvg(computed.traces.vtLine[1]).x + 5}
                    y={toSvg(computed.traces.vtLine[1]).y}
                    fontSize={11}
                    fontWeight="bold"
                    fontFamily="JetBrains Mono, monospace"
                    fill="#9333ea"
                  >
                    VT
                  </text>
                )}
              </g>
            )}

            {/* Auxiliary View X1Y1 */}
            {computed.auxiliaryView && (
              <g>
                <line
                  x1={toSvg(computed.auxiliaryView.axisP1).x}
                  y1={toSvg(computed.auxiliaryView.axisP1).y}
                  x2={toSvg(computed.auxiliaryView.axisP2).x}
                  y2={toSvg(computed.auxiliaryView.axisP2).y}
                  stroke="#059669"
                  strokeWidth={1.8}
                />
                {showAnnotations && (
                  <>
                    <text
                      x={toSvg(computed.auxiliaryView.axisP1).x - 14}
                      y={toSvg(computed.auxiliaryView.axisP1).y + 4}
                      fontSize={11}
                      fontWeight="bold"
                      fill="#059669"
                    >
                      X₁
                    </text>
                    <text
                      x={toSvg(computed.auxiliaryView.axisP2).x + 5}
                      y={toSvg(computed.auxiliaryView.axisP2).y + 4}
                      fontSize={11}
                      fontWeight="bold"
                      fill="#059669"
                    >
                      Y₁
                    </text>
                  </>
                )}

                {showConstruction &&
                  computed.auxiliaryView.projectors.map(([pA, pB], idx) => {
                    const sA = toSvg(pA);
                    const sB = toSvg(pB);
                    return (
                      <line
                        key={`auxp-${idx}`}
                        x1={sA.x}
                        y1={sA.y}
                        x2={sB.x}
                        y2={sB.y}
                        stroke="#10b981"
                        strokeWidth={0.95}
                        strokeDasharray="3 3"
                      />
                    );
                  })}

                {renderStageGeometry(
                  computed.auxiliaryView.projectedPoints.map(toSvg),
                  computed.auxiliaryView.isClosedCurve,
                  undefined,
                  '#059669',
                  '#10b981',
                  2.2
                )}

                {showAnnotations &&
                  computed.auxiliaryView.projectedPoints.map((pt, idx) => {
                    if (computed.auxiliaryView?.isClosedCurve && idx % 3 !== 0) return null;
                    const sp = toSvg(pt);
                    return (
                      <g key={`auxpt-${idx}`}>
                        <circle cx={sp.x} cy={sp.y} r={2.8} fill="#059669" />
                        <text
                          x={sp.x + 4}
                          y={sp.y - 5}
                          fontSize={10}
                          fontFamily="JetBrains Mono, monospace"
                          fontWeight="bold"
                          fill="#059669"
                        >
                          {computed.auxiliaryView?.labels[idx]}
                        </text>
                      </g>
                    );
                  })}
              </g>
            )}
          </svg>
        </div>
      </div>

      {/* Dedicated D. Top View & E. Front View Side-by-Side Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {requestedViews !== 'FRONT_ONLY' && renderFocusedViewCard('TOP', finalStage)}
        {requestedViews !== 'TOP_ONLY' && renderFocusedViewCard('FRONT', finalStage)}
      </div>

      {/* Dedicated F. Auxiliary View Card (when applicable) */}
      {computed.auxiliaryView && (
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
              F. Auxiliary View — {computed.auxiliaryView.title}
            </h3>
            <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
              Reference Line X₁Y₁ • True Distance Transfer
            </span>
          </div>
          <p className="text-xs text-emerald-800 dark:text-emerald-300 leading-relaxed">
            Constructed by drawing auxiliary ground line X₁Y₁ at {Math.round(computed.auxiliaryView.angleDeg * 100) / 100}° and transferring true perpendicular distances directly onto orthogonal auxiliary projectors.
          </p>
        </div>
      )}
    </div>
  );
};
