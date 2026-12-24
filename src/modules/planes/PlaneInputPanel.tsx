/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  PlaneProblemInput,
  PlaneShape,
  RestingFeature,
  SecondInclinationTarget,
} from '../../types/planes';
import {
  PLANE_PRESET_PROBLEMS,
  parsePlaneQuestion,
  createDefaultPlaneInput,
} from '../../utils/planeQuestionParser';
import {
  Sparkles,
  RotateCcw,
  BookOpen,
  SlidersHorizontal,
  Wand2,
  AlertTriangle,
} from 'lucide-react';

interface PlaneInputPanelProps {
  input: PlaneProblemInput;
  onChange: (next: PlaneProblemInput) => void;
  onOpenScanModal: () => void;
  isDark?: boolean;
}

export const PlaneInputPanel: React.FC<PlaneInputPanelProps> = ({
  input,
  onChange,
  onOpenScanModal,
}) => {
  const [questionDraft, setQuestionDraft] = useState(
    input.questionText || PLANE_PRESET_PROBLEMS[4].questionText
  );
  const [parseFeedback, setParseFeedback] = useState<{
    notes: string[];
    warnings: string[];
    missingFields: string[];
  } | null>(null);
  const [showPresets, setShowPresets] = useState(false);

  useEffect(() => {
    if (input.questionText && input.questionText !== questionDraft) {
      setQuestionDraft(input.questionText);
    }
  }, [input.questionText]);

  const handleParseText = () => {
    const res = parsePlaneQuestion(questionDraft);
    setParseFeedback({
      notes: res.extractedNotes,
      warnings: res.warnings,
      missingFields: res.missingFields,
    });
    onChange(res.input);
  };

  const isCircular = input.shape === 'CIRCLE' || input.shape === 'SEMICIRCLE';
  const isTwoDimShape = input.shape === 'RECTANGLE' || input.shape === 'ISOSCELES_TRIANGLE';
  const primaryInclination = input.initialPlane === 'HP' ? input.thetaDeg : input.phiDeg;

  // Sync secondary fields when input.isRegular changes or shape changes
  const handleRegularToggle = (isReg: boolean) => {
    if (isReg) {
      onChange({
        ...input,
        isRegular: true,
        shape: input.sidesCount === 3 ? 'EQUILATERAL_TRIANGLE' : input.sidesCount === 5 ? 'PENTAGON' : input.sidesCount === 6 ? 'HEXAGON' : 'SQUARE',
        sideLength: input.sideLength ?? 40,
        diameter: null,
      });
    } else {
      onChange({
        ...input,
        isRegular: false,
        shape: 'RECTANGLE',
        sideLength: 40,
        secondaryLength: 60,
        diameter: null,
      });
    }
  };

  return (
    <div className="rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col gap-4 shadow-2xs">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F0ECF9] dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
            <SlidersHorizontal className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-[#202044] dark:text-slate-100">
              A. Question Input &amp; Geometry
            </h2>
            <p className="text-[11px] text-[#77758F] dark:text-slate-400">
              Structured parameters for 2D plane laminae
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            const def = createDefaultPlaneInput();
            setQuestionDraft(def.questionText || '');
            setParseFeedback(null);
            onChange(def);
          }}
          title="Reset to default problem"
          className="p-1.5 rounded-lg bg-[#F8F7FC] dark:bg-slate-800 hover:bg-[#F1EBFF] text-[#77758F] hover:text-[#7138E8] cursor-pointer transition"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Natural Language Question Box */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[11px] font-bold text-[#202044] dark:text-slate-200">
            Natural Language / Textbook Question
          </label>
          <button
            type="button"
            onClick={onOpenScanModal}
            className="text-[11px] font-semibold text-[#7138E8] dark:text-purple-300 hover:underline flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            <span>Scan Image / OCR</span>
          </button>
        </div>

        <textarea
          rows={3}
          value={questionDraft}
          onChange={(e) => setQuestionDraft(e.target.value)}
          placeholder="e.g. A hexagonal lamina of 30 mm side rests on one of its edges on HP, surface inclined at 45° to HP and resting edge at 35° to VP..."
          className="w-full p-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800/70 text-xs text-[#202044] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#7138E8]/25 focus:border-[#7138E8] leading-relaxed"
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleParseText}
            className="flex-1 py-2 px-3 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition shadow-xs"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Extract &amp; Construct</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPresets((v) => !v)}
            className="py-2 px-3 rounded-xl bg-[#F1EBFF] dark:bg-slate-800 hover:bg-[#E6DAFF] text-[#6035B5] dark:text-purple-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Presets (12)</span>
          </button>
        </div>

        {parseFeedback && (parseFeedback.warnings.length > 0 || parseFeedback.missingFields.length > 0) && (
          <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-300 flex flex-col gap-1">
            {parseFeedback.missingFields.length > 0 && (
              <div className="flex items-start gap-1.5 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                <span>Missing from text: {parseFeedback.missingFields.join(', ')}. Please configure below.</span>
              </div>
            )}
            {parseFeedback.warnings.map((w, i) => (
              <div key={i} className="text-[11px]">{w}</div>
            ))}
          </div>
        )}

        {showPresets && (
          <div className="max-h-56 overflow-y-auto rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800/60 p-2 flex flex-col gap-1.5">
            {PLANE_PRESET_PROBLEMS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setQuestionDraft(preset.questionText);
                  setParseFeedback(null);
                  onChange({ ...preset.input, questionText: preset.questionText });
                  setShowPresets(false);
                }}
                className="w-full text-left p-2 rounded-lg bg-white dark:bg-slate-900 hover:bg-[#F1EBFF] dark:hover:bg-purple-950/40 border border-[#ECE8F8] dark:border-slate-800 transition cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-[#202044] dark:text-slate-100">
                    {preset.title}
                  </span>
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#F1EBFF] dark:bg-purple-950 text-[#6035B5] dark:text-purple-300 shrink-0">
                    {preset.category}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* SECTION 1: Type of Plane (Regular Yes/No & Sides / Shape & Dimensions) */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          1. Type of Plane
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-[#77758F] dark:text-slate-400">
              Is the plane regular?
            </label>
            <div className="flex items-center gap-1 p-0.5 rounded-xl bg-[#FAF9FE] dark:bg-slate-800 border border-[#E8E2F5] dark:border-slate-700 text-xs font-semibold">
              <button
                type="button"
                onClick={() => handleRegularToggle(true)}
                className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
                  input.isRegular
                    ? 'bg-[#7138E8] text-white shadow-2xs'
                    : 'text-[#77758F] dark:text-slate-300'
                }`}
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => handleRegularToggle(false)}
                className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
                  !input.isRegular
                    ? 'bg-[#7138E8] text-white shadow-2xs'
                    : 'text-[#77758F] dark:text-slate-300'
                }`}
              >
                No
              </button>
            </div>
          </div>

          {input.isRegular ? (
            <div className="grid grid-cols-2 gap-2 mt-1">
              <div>
                <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                  Number of Sides
                </label>
                <select
                  value={input.sidesCount}
                  onChange={(e) => {
                    const n = Number(e.target.value) || 4;
                    onChange({
                      ...input,
                      sidesCount: n,
                      shape: n === 3 ? 'EQUILATERAL_TRIANGLE' : n === 4 ? 'SQUARE' : n === 5 ? 'PENTAGON' : n === 6 ? 'HEXAGON' : 'POLYGON',
                    });
                  }}
                  className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold text-[#202044] dark:text-slate-100"
                >
                  <option value={3}>3 Sides (Triangle)</option>
                  <option value={4}>4 Sides (Square)</option>
                  <option value={5}>5 Sides (Pentagon)</option>
                  <option value={6}>6 Sides (Hexagon)</option>
                  <option value={7}>7 Sides (Heptagon)</option>
                  <option value={8}>8 Sides (Octagon)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                  Side Length (mm)
                </label>
                <input
                  type="number"
                  min={5}
                  max={200}
                  value={input.sideLength ?? 40}
                  onChange={(e) =>
                    onChange({
                      ...input,
                      sideLength: e.target.value === '' ? 40 : Number(e.target.value),
                    })
                  }
                  className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 mt-1">
              <div>
                <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                  Shape Selection
                </label>
                <select
                  value={input.shape}
                  onChange={(e) => {
                    const nextShape = e.target.value as PlaneShape;
                    onChange({
                      ...input,
                      shape: nextShape,
                      sideLength: nextShape === 'CIRCLE' || nextShape === 'SEMICIRCLE' ? null : 40,
                      secondaryLength: nextShape === 'RECTANGLE' || nextShape === 'ISOSCELES_TRIANGLE' ? 60 : null,
                      diameter: nextShape === 'CIRCLE' || nextShape === 'SEMICIRCLE' ? 50 : null,
                    });
                  }}
                  className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold text-[#202044] dark:text-slate-100"
                >
                  <option value="RECTANGLE">Rectangle</option>
                  <option value="CIRCLE">Circle</option>
                  <option value="SEMICIRCLE">Semicircle</option>
                  <option value="ISOSCELES_TRIANGLE">Isosceles Triangle</option>
                </select>
              </div>

              {isCircular ? (
                <div>
                  <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                    Diameter / Radius (mm)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={200}
                    value={input.diameter ?? 50}
                    onChange={(e) =>
                      onChange({
                        ...input,
                        diameter: e.target.value === '' ? 50 : Number(e.target.value),
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                  />
                </div>
              ) : input.shape === 'RECTANGLE' ? (
                <>
                  <div>
                    <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                      Length (mm)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={input.sideLength ?? 40}
                      onChange={(e) =>
                        onChange({
                          ...input,
                          sideLength: e.target.value === '' ? 40 : Number(e.target.value),
                        })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                      Breadth (mm)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={input.secondaryLength ?? 60}
                      onChange={(e) =>
                        onChange({
                          ...input,
                          secondaryLength: e.target.value === '' ? 60 : Number(e.target.value),
                        })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                      Base Width (mm)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={input.sideLength ?? 50}
                      onChange={(e) =>
                        onChange({
                          ...input,
                          sideLength: e.target.value === '' ? 50 : Number(e.target.value),
                        })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                      Altitude / Height (mm)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={input.secondaryLength ?? 60}
                      onChange={(e) =>
                        onChange({
                          ...input,
                          secondaryLength: e.target.value === '' ? 60 : Number(e.target.value),
                        })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
                    />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* SECTION 2: Position of the Plane */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          2. Position of the Plane
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Plane inclined to:
            </label>
            <select
              value={input.initialPlane}
              onChange={(e) => {
                const nextInit = e.target.value as 'HP' | 'VP';
                onChange({
                  ...input,
                  initialPlane: nextInit,
                  restingOn: nextInit,
                  thetaDeg: nextInit === 'HP' ? input.thetaDeg : 90,
                  phiDeg: nextInit === 'VP' ? input.phiDeg : 90,
                });
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold"
            >
              <option value="HP">HP (Horizontal Plane)</option>
              <option value="VP">VP (Vertical Plane)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Surface Angle ({input.initialPlane === 'HP' ? 'θ to HP' : 'φ to VP'}) (°)
            </label>
            <input
              type="number"
              min={0}
              max={90}
              value={input.initialPlane === 'HP' ? input.thetaDeg : input.phiDeg}
              onChange={(e) => {
                const val = e.target.value === '' ? 0 : Number(e.target.value);
                const clamped = Math.max(0, Math.min(90, val));
                onChange(
                  input.initialPlane === 'HP'
                    ? { ...input, thetaDeg: clamped }
                    : { ...input, phiDeg: clamped }
                );
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
            />
          </div>
        </div>
      </div>

      {/* SECTION 3: Resting Base Edge & Section 4: Inclination of Resting Base Edge */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          3 &amp; 4. Resting Base Edge &amp; Inclination
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Base edge resting on:
            </label>
            <select
              value={input.restingFeature === 'EDGE' || input.restingFeature === 'DIAMETER' ? input.restingOn : 'HP'}
              onChange={(e) => {
                const plane = e.target.value as 'HP' | 'VP';
                onChange({
                  ...input,
                  restingFeature: isCircular ? 'DIAMETER' : 'EDGE',
                  restingOn: plane,
                  initialPlane: plane,
                });
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold"
            >
              <option value="HP">HP (Horizontal Plane)</option>
              <option value="VP">VP (Vertical Plane)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Inclination of resting base edge (°)
            </label>
            <input
              type="number"
              min={0}
              max={90}
              value={input.secondAngleDeg}
              onChange={(e) => {
                const val = e.target.value === '' ? 0 : Number(e.target.value);
                const clamped = Math.max(0, Math.min(90, val));
                onChange({
                  ...input,
                  secondTarget: 'RESTING_EDGE',
                  secondAngleDeg: clamped,
                });
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
            />
          </div>
        </div>
      </div>

      {/* SECTION 5: Base Corner Position */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          5. Base Corner Position
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Resting condition type:
            </label>
            <select
              value={input.restingFeature}
              onChange={(e) => {
                const feat = e.target.value as RestingFeature;
                onChange({
                  ...input,
                  restingFeature: feat,
                  secondTarget: feat === 'CORNER' && input.secondTarget === 'RESTING_EDGE' ? 'DIAGONAL' : input.secondTarget,
                });
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold"
            >
              <option value="EDGE">Edge Resting</option>
              <option value="CORNER">Corner Resting</option>
              {isCircular && <option value="DIAMETER">Diameter Resting</option>}
            </select>
          </div>

          {input.restingFeature === 'CORNER' && (
            <div>
              <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                Base corner resting on:
              </label>
              <select
                value={input.restingOn}
                onChange={(e) =>
                  onChange({
                    ...input,
                    restingOn: e.target.value as 'HP' | 'VP',
                    initialPlane: e.target.value as 'HP' | 'VP',
                  })
                }
                className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold"
              >
                <option value="HP">HP (Horizontal Plane)</option>
                <option value="VP">VP (Vertical Plane)</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* SECTION 6: Diagonal / Diameter Inclination */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          6. Diagonal / Diameter Inclination
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Is diagonal or diameter inclined?
            </label>
            <select
              value={input.secondTarget === 'DIAGONAL' || input.secondTarget === 'DIAMETER' ? input.secondTarget : 'NONE'}
              onChange={(e) => {
                const val = e.target.value;
                onChange({
                  ...input,
                  secondTarget: val === 'NONE' ? 'RESTING_EDGE' : (val as SecondInclinationTarget),
                });
              }}
              className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-xs font-semibold"
            >
              <option value="NONE">Not Applicable (Resting Edge / Surface)</option>
              <option value="DIAGONAL">Diagonal Inclined</option>
              {isCircular && <option value="DIAMETER">Diameter Inclined</option>}
            </select>
          </div>

          {(input.secondTarget === 'DIAGONAL' || input.secondTarget === 'DIAMETER') && (
            <div>
              <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
                Inclination Angle (°)
              </label>
              <input
                type="number"
                min={0}
                max={90}
                value={input.secondAngleDeg}
                onChange={(e) => {
                  const val = e.target.value === '' ? 0 : Number(e.target.value);
                  const clamped = Math.max(0, Math.min(90, val));
                  onChange({ ...input, secondAngleDeg: clamped });
                }}
                className="w-full h-9 px-2.5 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono"
              />
            </div>
          )}
        </div>
      </div>

      {/* SECTION 7: Solving Method & Standards */}
      <div className="pt-2 border-t border-[#F0ECF9] dark:border-slate-800 flex flex-col gap-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7138E8] dark:text-purple-300">
          7. Method &amp; Standards
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Solving Method
            </label>
            <select
              value={input.solvingMethod}
              onChange={(e) =>
                onChange({
                  ...input,
                  solvingMethod: e.target.value as 'CHANGE_OF_POSITION' | 'AUXILIARY_PLANE',
                  showAuxiliary: e.target.value === 'AUXILIARY_PLANE' ? true : input.showAuxiliary,
                })
              }
              className="w-full h-9 px-2 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-[11px] font-semibold"
            >
              <option value="CHANGE_OF_POSITION">Change of Position</option>
              <option value="AUXILIARY_PLANE">Auxiliary Plane (X₁Y₁)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#77758F] dark:text-slate-400 mb-1">
              Projection Standard
            </label>
            <select
              value={input.projectionSystem}
              onChange={(e) =>
                onChange({
                  ...input,
                  projectionSystem: e.target.value as 'FIRST_ANGLE' | 'THIRD_ANGLE',
                })
              }
              className="w-full h-9 px-2 rounded-xl border border-[#E8E2F5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 text-[11px] font-semibold"
            >
              <option value="FIRST_ANGLE">First Angle (Default)</option>
              <option value="THIRD_ANGLE">Third Angle</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
          <label className="flex items-center gap-1.5 cursor-pointer text-[#202044] dark:text-slate-200">
            <input
              type="checkbox"
              checked={input.showTraces}
              onChange={(e) => onChange({ ...input, showTraces: e.target.checked })}
              className="accent-[#7138E8] rounded"
            />
            <span>Show Traces (HT/VT)</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer text-[#202044] dark:text-slate-200">
            <input
              type="checkbox"
              checked={input.showAuxiliary}
              onChange={(e) => onChange({ ...input, showAuxiliary: e.target.checked })}
              className="accent-[#7138E8] rounded"
            />
            <span>Auxiliary View</span>
          </label>
        </div>
      </div>
    </div>
  );
};
