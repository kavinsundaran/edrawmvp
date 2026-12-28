/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import { LineProblemInput } from '../../types/lines';
import { PlaneProblemInput } from '../../types/planes';
import { computeLineProjection } from '../../utils/linesMath';
import { LineInputForm } from './LineInputForm';
import { LineQuadrantCard, LineParametersCard } from './LineResultCard';
import { LineThreeDView } from './LineThreeDView';
import { LineTwoDOrthographicView } from './LineTwoDOrthographicView';
import { SideBySideEngineeringWorkspace } from './SideBySideEngineeringWorkspace';
import { ScanQuestionModal } from '../../components/ScanQuestionModal';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { MasterRegressionSuiteModal } from './MasterRegressionSuiteModal';
import {
  Sparkles,
  ShieldCheck,
  Box,
  Layers,
  SlidersHorizontal,
  CheckCircle2,
  Compass,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

interface LinesModuleProps {
  hpColor: string;
  vpColor: string;
  onChangeHpColor: (c: string) => void;
  onChangeVpColor: (c: string) => void;
  isDark?: boolean;
  initialLineInput?: LineProblemInput;
  onApplyPlane?: (planeInput: PlaneProblemInput) => void;
}

const DEFAULT_LINE_INPUT: LineProblemInput = {
  mode: 'END_POINTS',
  nameA: 'A',
  nameB: 'B',
  color: '#2563eb',
  endA: {
    name: 'A',
    hpRelation: 'ABOVE',
    distanceHp: 35,
    vpRelation: 'IN_FRONT',
    distanceVp: 20,
  },
  endB: {
    name: 'B',
    hpRelation: 'ABOVE',
    distanceHp: 10,
    vpRelation: 'IN_FRONT',
    distanceVp: 20,
  },
  dep: 0,
  trueLength: 25,
  thetaDeg: 90,
  phiDeg: 0,
  endBQuadrant: 'ABOVE_FRONT',
  frontViewLength: 25,
  topViewLength: 0,
  apparentInputType: 'LENGTHS_DEP',
  targetQuadrantB: 'FIRST',
};

export const LinesModule: React.FC<LinesModuleProps> = ({
  hpColor,
  vpColor,
  onChangeHpColor,
  onChangeVpColor,
  isDark = false,
  initialLineInput,
  onApplyPlane,
}) => {
  const [input, setInput] = useState<LineProblemInput>(initialLineInput || DEFAULT_LINE_INPUT);
  const [isInputExpanded, setIsInputExpanded] = useState<boolean>(false);
  const [isScanModalOpen, setIsScanModalOpen] = useState<boolean>(false);
  const [isRegressionModalOpen, setIsRegressionModalOpen] = useState<boolean>(false);

  useEffect(() => {
    if (initialLineInput) {
      setInput(initialLineInput);
    }
  }, [initialLineInput]);

  // Reactively compute all 3D coordinates, projections, lengths, angles, and traces
  const computedLine = useMemo(() => {
    return computeLineProjection(input);
  }, [input]);

  const handleReset = () => {
    setInput(DEFAULT_LINE_INPUT);
  };

  const handleSelectQuadrantB = (quadrant: any) => {
    setInput((prev) => ({
      ...prev,
      mode: 'APPARENT_VALUES',
      targetQuadrantB: quadrant,
    }));
  };

  return (
    <div className="w-full px-3 sm:px-6 py-5 bg-[#F8F7FC]/60 dark:bg-slate-950/40 flex flex-col gap-6">
      {/* Compact Full-Width Workspace Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 p-3.5 rounded-2xl shadow-xs">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#7138E8] text-white flex items-center justify-center shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-bold text-[#202044] dark:text-slate-100">
                Projection of Straight Lines Workspace
              </h1>
              <span className="px-2 py-0.5 rounded-md bg-[#F1EBFF] dark:bg-purple-950 text-[#7138E8] dark:text-purple-300 font-mono font-bold text-[11px]">
                V2 · Full-Width
              </span>
            </div>
            <p className="text-xs text-[#77758F] dark:text-slate-400 font-mono">
              Line <strong>{computedLine.nameA}{computedLine.nameB}</strong> · TL {computedLine.trueLength.toFixed(1)} mm · θ {computedLine.thetaDeg.toFixed(1)}° · φ {computedLine.phiDeg.toFixed(1)}°
            </p>
          </div>
        </div>

        {/* Right Quick Controls & Input Toggle */}
        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => setIsInputExpanded(!isInputExpanded)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F1EBFF] dark:bg-purple-950/60 hover:bg-[#E6DAFF] text-[#7138E8] dark:text-purple-300 text-xs font-semibold shadow-2xs cursor-pointer transition whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{isInputExpanded ? 'Hide Parameters' : 'Edit Parameters'}</span>
            {isInputExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setIsRegressionModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 hover:bg-[#F1EBFF] text-[#7138E8] dark:text-purple-300 text-xs font-semibold shadow-2xs cursor-pointer transition whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Master Tests (10)</span>
          </button>

          <button
            type="button"
            onClick={() => setIsScanModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-white text-xs font-semibold shadow-xs cursor-pointer transition-opacity hover:opacity-95 whitespace-nowrap"
            style={{
              background: 'linear-gradient(90deg, #7138E8 0%, #9565F5 100%)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-200" />
            <span>Scan Q ➔ Ans</span>
          </button>
        </div>
      </div>

      {/* Collapsible Input Form Drawer */}
      {isInputExpanded && (
        <div className="bg-white dark:bg-slate-900 border border-[#7138E8]/30 p-4 rounded-2xl shadow-md animate-fadeIn">
          <LineInputForm
            input={input}
            onChange={setInput}
            onReset={handleReset}
            hpColor={hpColor}
            vpColor={vpColor}
            isDark={isDark}
          />
        </div>
      )}

      {/* FULL-WIDTH UNIFIED SOLUTION WORKSPACE */}
      <div className="w-full flex flex-col gap-6">
        {/* Section 1 & 2: Quadrant Status & Key Parameters */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 w-full">
          <LineQuadrantCard
            line={computedLine}
            hpColor={hpColor}
            vpColor={vpColor}
            isDark={isDark}
            onSelectQuadrantB={handleSelectQuadrantB}
            activeQuadrantB={input.targetQuadrantB}
          />

          <LineParametersCard
            line={computedLine}
            hpColor={hpColor}
            vpColor={vpColor}
            isDark={isDark}
          />
        </div>

        {/* Section 3 & 4: 3D Geometrical Representation & 2D Projection */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 w-full">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <h2
                style={{ fontFamily: "'Bebas Neue', sans-serif" }}
                className="text-lg sm:text-xl tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 shadow-xs" />
                <span>3D GEOMETRICAL REPRESENTATION</span>
              </h2>
            </div>
            <ErrorBoundary fallbackTitle="3D Line Simulation Encountered an Issue">
              <LineThreeDView
                line={computedLine}
                hpColor={hpColor}
                vpColor={vpColor}
                onChangeHpColor={onChangeHpColor}
                onChangeVpColor={onChangeVpColor}
                isDark={isDark}
              />
            </ErrorBoundary>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1 flex-wrap gap-1">
              <h2
                style={{ fontFamily: "'Bebas Neue', sans-serif" }}
                className="text-lg sm:text-xl tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shadow-xs" />
                <span>2D ENGINEERING DRAWING &amp; PROJECTION</span>
              </h2>
            </div>
            <LineTwoDOrthographicView
              line={computedLine}
              hpColor={hpColor}
              vpColor={vpColor}
              isDark={isDark}
            />
          </div>
        </div>

        {/* Section 5: Synchronized Step-by-Step Construction Explanation (Full-Width Two-Column Workspace) */}
        <div className="flex flex-col gap-3 w-full">
          <div className="flex items-center justify-between px-1">
            <h2
              style={{ fontFamily: "'Bebas Neue', sans-serif" }}
              className="text-lg sm:text-xl tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-[#7138E8] shadow-xs" />
              <span>SYNCHRONIZED FULL-WIDTH STEP-BY-STEP GUIDANCE &amp; ANIMATION</span>
            </h2>
            <span className="text-[11px] font-mono text-purple-600 dark:text-purple-300 font-bold">
              Text (40%) + Animation (60%) Full-Width Grid
            </span>
          </div>

          <SideBySideEngineeringWorkspace
            line={computedLine}
            hpColor={hpColor}
            vpColor={vpColor}
            isDark={isDark}
          />
        </div>
      </div>

      {/* Multimodal Scan Question Parser Modal */}
      <ScanQuestionModal
        isOpen={isScanModalOpen}
        onClose={() => setIsScanModalOpen(false)}
        initialTopic="lines"
        isDark={isDark}
        onApplyPoint={() => {}}
        onApplyLine={(scannedLine) => {
          setInput(scannedLine);
        }}
        onApplyPlane={onApplyPlane}
      />

      {/* Master Straight Line Solver & Regression Suite Modal */}
      <MasterRegressionSuiteModal
        isOpen={isRegressionModalOpen}
        onClose={() => setIsRegressionModalOpen(false)}
        onApplyLine={(scannedLine) => {
          setInput(scannedLine);
        }}
        isDark={isDark}
      />
    </div>
  );
};
