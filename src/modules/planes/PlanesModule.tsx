/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { PlaneProblemInput } from '../../types/planes';
import { AppRoute } from '../../types/modules';
import { PointInput } from '../../types/projection';
import { LineProblemInput } from '../../types/lines';
import { computePlaneProjection } from '../../utils/planesGeometryEngine';
import { createDefaultPlaneInput } from '../../utils/planeQuestionParser';
import { PlaneInputPanel } from './PlaneInputPanel';
import { PlaneThreeDView } from './PlaneThreeDView';
import { PlaneOrthographicViews } from './PlaneOrthographicViews';
import {
  PlaneExtractedParametersCard,
  PlaneConstructionStepsCard,
  PlaneValidationResultsCard,
} from './PlaneAnalysisPanels';
import { ScanQuestionModal } from '../../components/ScanQuestionModal';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import {
  Sparkles,
  Box,
  Layers,
  SlidersHorizontal,
  CheckCircle2,
  BookOpen,
} from 'lucide-react';

interface PlanesModuleProps {
  hpColor: string;
  vpColor: string;
  onChangeHpColor?: (c: string) => void;
  onChangeVpColor?: (c: string) => void;
  isDark?: boolean;
  initialPlaneInput?: PlaneProblemInput;
  onNavigateModule?: (route: AppRoute) => void;
  onApplyScannedPoint?: (pt: PointInput) => void;
  onApplyScannedLine?: (ln: LineProblemInput) => void;
}

export const PlanesModule: React.FC<PlanesModuleProps> = ({
  hpColor,
  vpColor,
  isDark = false,
  initialPlaneInput,
  onNavigateModule,
  onApplyScannedPoint,
  onApplyScannedLine,
}) => {
  const [input, setInput] = useState<PlaneProblemInput>(
    () => initialPlaneInput || createDefaultPlaneInput()
  );
  const [activeTab, setActiveTab] = useState<'all' | '3d' | '2d' | 'steps'>('all');
  const [mobileSection, setMobileSection] = useState<'all' | 'inputs' | 'views' | 'analysis'>('all');
  const [isScanModalOpen, setIsScanModalOpen] = useState<boolean>(false);

  useEffect(() => {
    if (initialPlaneInput) {
      setInput(initialPlaneInput);
    }
  }, [initialPlaneInput]);

  const computed = useMemo(() => {
    return computePlaneProjection(input);
  }, [input]);

  return (
    <div className="w-full px-3 sm:px-5 py-4 bg-[#F8F7FC]/60 dark:bg-slate-950/40">
      {/* Compact Workspace Toolbar */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        {/* Mobile & Tablet Panel Filter Tabs */}
        <div className="flex lg:hidden items-center gap-1 p-1 rounded-xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 text-xs font-semibold overflow-x-auto max-w-full">
          {(
            [
              { id: 'all', label: 'All Panels', icon: null },
              { id: 'inputs', label: 'Inputs', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
              { id: 'analysis', label: 'Params & Check', icon: <CheckCircle2 className="w-3.5 h-3.5" /> },
              { id: 'views', label: '3D & 2D', icon: <Box className="w-3.5 h-3.5" /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setMobileSection(item.id)}
              className={`px-2.5 py-1 rounded-lg flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                mobileSection === item.id
                  ? 'bg-[#7138E8] text-white'
                  : 'text-[#77758F] dark:text-slate-300'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Active Plane Summary Pill (Desktop) */}
        <div className="hidden lg:flex items-center gap-2 text-xs text-[#77758F] dark:text-slate-400">
          <span className="px-2.5 py-1 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 font-mono font-bold text-[11px] whitespace-nowrap">
            V3 · BIS SP 46
          </span>
          <span className="font-mono text-[11px] text-[#202044] dark:text-slate-300 tabular-nums whitespace-nowrap">
            <strong>{computed.summary.shapeName}</strong> · θ = {computed.summary.effectiveThetaDeg}° · φ = {computed.summary.effectivePhiDeg}° · {computed.summary.methodLabel}
          </span>
        </div>

        {/* Right Quick Controls */}
        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => setIsScanModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-white text-xs font-semibold shadow-xs cursor-pointer transition-opacity hover:opacity-95 whitespace-nowrap"
            style={{
              background: 'linear-gradient(90deg, #7138E8 0%, #9565F5 100%)',
            }}
            title="Scan or paste textbook plane question to extract and plot"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-200" />
            <span>Scan Q ➔ Ans</span>
          </button>

          <div className="flex items-center p-1 rounded-xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 text-[11px] font-semibold overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                activeTab === 'all'
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/70 text-[#7138E8] dark:text-purple-300'
                  : 'text-[#77758F] dark:text-slate-400 hover:text-[#202044] dark:hover:text-slate-200'
              }`}
            >
              All Sections
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('3d')}
              className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                activeTab === '3d'
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/70 text-[#7138E8] dark:text-purple-300'
                  : 'text-[#77758F] dark:text-slate-400 hover:text-[#202044] dark:hover:text-slate-200'
              }`}
            >
              <Box className="w-3 h-3" />
              <span>3D</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('2d')}
              className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                activeTab === '2d'
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/70 text-[#7138E8] dark:text-purple-300'
                  : 'text-[#77758F] dark:text-slate-400 hover:text-[#202044] dark:hover:text-slate-200'
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>2D Orthographic</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('steps')}
              className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                activeTab === 'steps'
                  ? 'bg-[#7138E8] text-white shadow-2xs'
                  : 'text-[#77758F] dark:text-slate-400 hover:text-[#202044] dark:hover:text-slate-200'
              }`}
            >
              <BookOpen className="w-3 h-3" />
              <span>Steps &amp; Check</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Responsive CAD Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[325px_minmax(0,1fr)] xl:grid-cols-[355px_minmax(0,1fr)] gap-4 items-start">
        {/* SECTION A: Adaptive Question Input & Geometry Controls */}
        <div
          className={`${
            mobileSection === 'all' || mobileSection === 'inputs' ? 'block' : 'hidden lg:block'
          }`}
        >
          <PlaneInputPanel
            input={input}
            onChange={setInput}
            onOpenScanModal={() => setIsScanModalOpen(true)}
            isDark={isDark}
          />
        </div>

        {/* RIGHT WORKSPACE: Sections B through H */}
        <div className="min-w-0 flex flex-col gap-4">
          {/* SECTION B: Extracted Parameters (Given vs Derived) */}
          <div
            className={`flex-col gap-4 ${
              mobileSection === 'all' || mobileSection === 'analysis' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            <PlaneExtractedParametersCard computed={computed} />

            {/* Surface validation error prominently if invalid */}
            {!computed.isValid && <PlaneValidationResultsCard computed={computed} />}
          </div>

          {/* SECTIONS C, D, E, F: 3D Representation & Orthographic Projections */}
          <div
            className={`flex-col gap-5 ${
              mobileSection === 'all' || mobileSection === 'views' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {(activeTab === 'all' || activeTab === '3d') && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1 flex-wrap gap-1">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-[#77758F] dark:text-slate-400 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span>C. 3D Representation &amp; Stage Animation</span>
                  </h2>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-[#77758F] dark:text-slate-400">
                    <span className="flex items-center gap-1">
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-sm"
                        style={{ backgroundColor: hpColor }}
                      />
                      HP
                    </span>
                    <span>·</span>
                    <span className="flex items-center gap-1">
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-sm"
                        style={{ backgroundColor: vpColor }}
                      />
                      VP
                    </span>
                    <span>· XY Line</span>
                  </div>
                </div>
                <ErrorBoundary fallbackTitle="3D Plane Simulation Encountered an Issue">
                  <PlaneThreeDView
                    computed={computed}
                    hpColor={hpColor}
                    vpColor={vpColor}
                    isDark={isDark}
                  />
                </ErrorBoundary>
              </div>
            )}

            {(activeTab === 'all' || activeTab === '2d') && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1 flex-wrap gap-1">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-[#77758F] dark:text-slate-400 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#7138E8]" />
                    <span>D · E · F. Orthographic Projections (Top, Front &amp; Auxiliary Views)</span>
                  </h2>
                  <span className="text-[11px] font-mono text-[#77758F] dark:text-slate-400">
                    {input.projectionSystem === 'THIRD_ANGLE' ? 'Third-Angle' : 'First-Angle'} ·{' '}
                    {computed.stages.length} Stages · BIS SP 46:2003
                  </span>
                </div>
                <PlaneOrthographicViews
                  computed={computed}
                  hpColor={hpColor}
                  vpColor={vpColor}
                  isDark={isDark}
                  requestedViews={input.requestedViews}
                />
              </div>
            )}
          </div>

          {/* SECTIONS G & H: Step-by-Step Construction & Solution Validation */}
          {(activeTab === 'all' || activeTab === 'steps') && (
            <div
              className={`flex-col gap-4 ${
                mobileSection === 'all' || mobileSection === 'analysis' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              <PlaneConstructionStepsCard computed={computed} />
              {computed.isValid && <PlaneValidationResultsCard computed={computed} />}
            </div>
          )}
        </div>
      </div>

      {/* Multimodal Scan Question Parser Modal */}
      <ScanQuestionModal
        isOpen={isScanModalOpen}
        onClose={() => setIsScanModalOpen(false)}
        initialTopic="planes"
        isDark={isDark}
        onApplyPlane={(scannedPlane) => {
          setInput(scannedPlane);
        }}
        onApplyPoint={(pt) => {
          if (onApplyScannedPoint) {
            onApplyScannedPoint(pt);
          } else if (onNavigateModule) {
            onNavigateModule('/projection-of-points');
          }
        }}
        onApplyLine={(ln) => {
          if (onApplyScannedLine) {
            onApplyScannedLine(ln);
          } else if (onNavigateModule) {
            onNavigateModule('/projection-of-lines');
          }
        }}
      />
    </div>
  );
};
