/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { ComputedLine } from '../../types/lines';
import { StepByStepNarrationPlayer, NarrationStep } from '../../components/tts/StepByStepNarrationPlayer';
import { RotatingLineConstructionEngine } from './RotatingLineConstructionEngine';
import { Box, Compass, Sparkles } from 'lucide-react';

interface SideBySideEngineeringWorkspaceProps {
  line: ComputedLine;
  hpColor: string;
  vpColor: string;
  isDark?: boolean;
}

export const SideBySideEngineeringWorkspace: React.FC<SideBySideEngineeringWorkspaceProps> = ({
  line,
  hpColor,
  vpColor,
  isDark = true,
}) => {
  const [activeStepIndex, setActiveStepIndex] = useState<number>(0);

  // Derive exact dynamic construction steps directly from RotatingLineConstructionEngine steps model
  const lblA = line.nameA.toLowerCase();
  const lblB = line.nameB.toLowerCase();
  const tl = Math.max(1, line.trueLength);
  const theta = Math.max(0, Math.min(90, line.thetaDeg));
  const phi = Math.max(0, Math.min(90, line.phiDeg));
  const zA = line.zA;
  const yA = line.yA;

  const steps: NarrationStep[] = [
    {
      stepNumber: 1,
      title: 'Step 1: Initial Reference Line XY',
      text: 'Draw the horizontal reference line XY. In First-Angle projection, the region above XY represents the Vertical Plane for Front View, and the region below XY represents the Horizontal Plane for Top View.',
    },
    {
      stepNumber: 2,
      title: `Step 2: Locate Endpoint ${line.nameA} (${lblA}′ and ${lblA})`,
      text: `Mark Front View ${lblA}′ at ${Math.abs(zA).toFixed(1)} millimeters ${zA >= 0 ? 'above' : 'below'} XY, and Top View ${lblA} at ${Math.abs(yA).toFixed(1)} millimeters ${yA >= 0 ? 'below' : 'above'} XY on a single vertical projector.`,
    },
    {
      stepNumber: 3,
      title: `Step 3: First Rotation — Inclination with HP (θ = ${theta.toFixed(1)}°)`,
      text: `From ${lblA}′, draw True Length ${tl.toFixed(1)} millimeters inclined at theta ${theta.toFixed(1)} degrees to XY to establish the temporary front view and project down for plan length.`,
    },
    {
      stepNumber: 4,
      title: `Step 4: Second Rotation — Inclination with VP (φ = ${phi.toFixed(1)}°)`,
      text: `From ${lblA}, draw True Length ${tl.toFixed(1)} millimeters inclined at phi ${phi.toFixed(1)} degrees to XY to establish the temporary top view and project up for elevation length.`,
    },
    {
      stepNumber: 5,
      title: 'Step 5: Horizontal Loci Lines',
      text: `Draw continuous horizontal locus lines parallel to XY through the rotated endpoints to preserve height and distance from the reference planes during rotation.`,
    },
    {
      stepNumber: 6,
      title: `Step 6: Rotate Temporary Top View to Obtain Final Plan (${lblA}${lblB})`,
      text: `Keep ${lblA} fixed as center, take compass radius equal to temporary plan length, and swing an arc to intersect the Locus of ${lblB} at final endpoint ${lblB}.`,
    },
    {
      stepNumber: 7,
      title: `Step 7: Project & Rotate for Final Front View (${lblA}′${lblB}′)`,
      text: `Project vertically from final top-view point ${lblB} to intersect the horizontal Locus of ${lblB}′ at final front-view endpoint ${lblB}′.`,
    },
    {
      stepNumber: 8,
      title: 'Step 8: Final Projections & Traces (VT and HT)',
      text: `Darken final Front View ${lblA}′${lblB}′ and Top View ${lblA}${lblB}. Construct Vertical Trace VT and Horizontal Trace HT by extending the projections to meet XY.`,
    },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[480px_minmax(0,1fr)] xl:grid-cols-[540px_minmax(0,1fr)] gap-6 items-start w-full">
      {/* LEFT COLUMN: Step-by-Step Written Guidance + Gemini TTS Audio Player */}
      <div className="flex flex-col gap-4 w-full">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 shadow-2xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
                <Compass className="w-4 h-4" />
              </div>
              <h2 className="text-sm font-bold text-[#202044] dark:text-slate-100">
                Synchronized Step-by-Step Guidance &amp; Gemini TTS
              </h2>
            </div>
            <span className="px-2 py-0.5 rounded-md bg-[#F1EBFF] dark:bg-purple-950 text-[#7138E8] dark:text-purple-300 font-mono font-bold text-[11px]">
              Sync Active
            </span>
          </div>
          <p className="text-xs text-[#77758F] dark:text-slate-400 leading-relaxed">
            Follow the active drafting step on the left while watching the geometric construction animation on the right. Click <strong>Listen</strong> or <strong>Play All</strong> to hear Gemini TTS narrate each step with natural voice accents.
          </p>
        </div>

        <StepByStepNarrationPlayer
          title="Audio Narration Guidance"
          steps={steps}
          activeStepIndex={activeStepIndex}
          onStepChange={setActiveStepIndex}
        />
      </div>

      {/* RIGHT COLUMN: Rotating Line Construction Animation Workspace */}
      <div className="min-w-0 flex flex-col gap-4 w-full">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 shadow-2xs">
          <div className="flex items-center justify-between mb-3 px-1">
            <h2
              style={{ fontFamily: "'Bebas Neue', sans-serif" }}
              className="text-lg sm:text-xl tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shadow-xs" />
              <span>CONSTRUCTION ANIMATION WORKSPACE</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              BIS SP 46:2003 • Synchronized Step {activeStepIndex + 1} of {steps.length}
            </span>
          </div>

          <RotatingLineConstructionEngine
            line={line}
            hpColor={hpColor}
            vpColor={vpColor}
            isDark={isDark}
            activeStep={activeStepIndex + 1}
            onActiveStepChange={(s) => setActiveStepIndex(s - 1)}
          />
        </div>
      </div>
    </div>
  );
};
