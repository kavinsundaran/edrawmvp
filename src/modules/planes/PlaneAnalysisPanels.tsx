/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { ComputedPlane } from '../../types/planes';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  BookOpen,
  ShieldCheck,
  Table2,
  HelpCircle,
} from 'lucide-react';
import { StepByStepNarrationPlayer } from '../../components/tts/StepByStepNarrationPlayer';

export const PlaneExtractedParametersCard: React.FC<{ computed: ComputedPlane }> = ({
  computed,
}) => {
  return (
    <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col gap-3 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
            <Table2 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-[#202044] dark:text-slate-100">
              B. Extracted Parameters (Given vs Derived)
            </h2>
            <p className="text-[11px] text-[#77758F] dark:text-slate-400">
              {computed.summary.orientationCategory} · {computed.summary.methodLabel}
            </p>
          </div>
        </div>

        <span
          className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold ${
            computed.isValid
              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
              : 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
          }`}
        >
          {computed.validationStatus}
        </span>
      </div>

      {computed.givenVsDerived.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {computed.givenVsDerived.map((item, idx) => (
            <div
              key={idx}
              className="p-2.5 rounded-xl bg-[#FAF9FE] dark:bg-slate-800/60 border border-[#ECE8F8] dark:border-slate-800 flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] text-[#77758F] dark:text-slate-400 truncate">
                  {item.parameter}
                </span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[9px] font-mono font-bold ${
                    item.source === 'GIVEN'
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                      : 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300'
                  }`}
                >
                  {item.source}
                </span>
              </div>
              <div className="text-xs font-mono font-bold text-[#202044] dark:text-slate-100 truncate">
                {item.value}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const PlaneConstructionStepsCard: React.FC<{ computed: ComputedPlane }> = ({
  computed,
}) => {
  if (!computed.isValid || computed.steps.length === 0) return null;

  return (
    <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col gap-3 shadow-2xs">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F0ECF9] dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
            <BookOpen className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#202044] dark:text-slate-100">
              G. Step-by-Step Geometric Construction
            </h2>
            <p className="text-[11px] text-[#77758F] dark:text-slate-400">
              Descriptive geometry procedure dynamically derived from this problem
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {computed.steps.map((step) => (
          <div
            key={step.stepNumber}
            className="rounded-xl border border-[#ECE8F8] dark:border-slate-800 bg-[#FAF9FE] dark:bg-slate-800/50 p-3.5 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-[#7138E8] text-white text-[10px] font-mono font-bold">
                  STEP {step.stepNumber}
                </span>
                <h3 className="text-xs font-bold text-[#202044] dark:text-slate-100">
                  {step.title}
                </h3>
              </div>
              <span className="text-[10px] font-mono text-[#7138E8] dark:text-purple-300">
                Stage {step.stageRef}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
              <div>
                <span className="font-bold text-[#202044] dark:text-slate-200">What is constructed: </span>
                <span className="text-[#55536E] dark:text-slate-300">{step.whatIsConstructed}</span>
              </div>
              <div>
                <span className="font-bold text-[#202044] dark:text-slate-200">Why necessary: </span>
                <span className="text-[#55536E] dark:text-slate-300">{step.whyNecessary}</span>
              </div>
              <div>
                <span className="font-bold text-[#6035B5] dark:text-purple-300">Geometric Principle: </span>
                <span className="text-[#55536E] dark:text-slate-300">{step.geometricPrinciple}</span>
              </div>
              <div>
                <span className="font-bold text-[#202044] dark:text-slate-200">Elements Involved: </span>
                <span className="font-mono text-[#55536E] dark:text-slate-300">{step.involvedElements}</span>
              </div>
            </div>

            <div className="pt-1.5 border-t border-[#ECE8F8] dark:border-slate-700/60 text-[11px] text-emerald-800 dark:text-emerald-300">
              <strong>Observe in Drawing:</strong> {step.whatToObserve}
            </div>
          </div>
        ))}
      </div>

      {/* Step-by-Step Audio Narration Player */}
      <StepByStepNarrationPlayer
        title="Step-by-Step Audio Guidance"
        steps={computed.steps.map((st) => ({
          stepNumber: st.stepNumber,
          title: st.title,
          text: `Step ${st.stepNumber}: ${st.title}. ${st.whatIsConstructed}. ${st.whyNecessary}. Principle: ${st.geometricPrinciple}.`,
        }))}
      />
    </div>
  );
};

export const PlaneValidationResultsCard: React.FC<{ computed: ComputedPlane }> = ({
  computed,
}) => {
  return (
    <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col gap-3 shadow-2xs">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F0ECF9] dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#202044] dark:text-slate-100">
              H. Solution Validation Results
            </h2>
            <p className="text-[11px] text-[#77758F] dark:text-slate-400">
              Independent geometric verification of dimensions, correspondence, and angles
            </p>
          </div>
        </div>
      </div>

      {/* Diagnostic Messages for Incomplete / Contradictory / Impossible */}
      {computed.validationMessages.length > 0 && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col gap-2 text-xs text-rose-900 dark:text-rose-200">
          {computed.validationMessages.map((msg, i) => (
            <div key={i} className="flex items-start gap-2">
              <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <span>{msg}</span>
            </div>
          ))}
          {computed.clarificationQuestions.length > 0 && (
            <div className="pt-2 border-t border-rose-200/70 dark:border-rose-800/70 flex flex-col gap-1 text-[11px]">
              {computed.clarificationQuestions.map((q, i) => (
                <div key={i} className="flex items-start gap-1.5 font-medium">
                  <HelpCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{q}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Verification Checks List */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {computed.validationChecks.map((chk) => (
          <div
            key={chk.id}
            className={`p-3 rounded-xl border flex items-start gap-2.5 text-xs ${
              chk.severity === 'pass'
                ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/60'
                : chk.severity === 'warning'
                ? 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/60'
                : 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/60'
            }`}
          >
            {chk.severity === 'pass' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : chk.severity === 'warning' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="font-bold text-[#202044] dark:text-slate-100">{chk.label}</div>
              <div className="text-[11px] text-[#55536E] dark:text-slate-300 mt-0.5 leading-relaxed">
                {chk.detail}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
