/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  PRACTICE_PROBLEMS_DATA,
  PracticeProblemItem,
} from '../../utils/practiceProblemsData';
import { AppRoute } from '../../types/modules';
import { LineProblemInput } from '../../types/lines';
import { PlaneProblemInput } from '../../types/planes';
import {
  BookOpen,
  ArrowRight,
  LayoutGrid,
  TrendingUp,
  Square,
  Box,
  CheckCircle2,
  Sparkles,
  Search,
} from 'lucide-react';

interface PracticeProblemsViewProps {
  onNavigate: (route: AppRoute) => void;
  onApplyLine: (input: LineProblemInput) => void;
  onApplyPlane: (input: PlaneProblemInput) => void;
  onApplyPoint: (pointData: any) => void;
  isDark?: boolean;
}

export const PracticeProblemsView: React.FC<PracticeProblemsViewProps> = ({
  onNavigate,
  onApplyLine,
  onApplyPlane,
  onApplyPoint,
  isDark = false,
}) => {
  const [selectedShelf, setSelectedShelf] = useState<
    'all' | 'points' | 'lines' | 'planes' | 'solids'
  >('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const filteredProblems = PRACTICE_PROBLEMS_DATA.filter((item) => {
    const matchesShelf =
      selectedShelf === 'all' || item.shelf === selectedShelf;
    const matchesSearch =
      item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.code.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesShelf && matchesSearch;
  });

  const handleSolveProblem = (item: PracticeProblemItem) => {
    if (item.shelf === 'points' && item.pointInput) {
      onApplyPoint(item.pointInput);
      onNavigate('/projection-of-points');
    } else if (item.shelf === 'lines' && item.lineInput) {
      onApplyLine(item.lineInput);
      onNavigate('/projection-of-lines');
    } else if (item.shelf === 'planes' && item.planeInput) {
      onApplyPlane(item.planeInput);
      onNavigate('/projection-of-planes');
    } else if (item.shelf === 'solids' && item.planeInput) {
      onApplyPlane(item.planeInput);
      onNavigate('/projection-of-planes');
    } else {
      onNavigate('/projection-of-lines');
    }
  };

  const shelvesConfig = [
    {
      id: 'points' as const,
      title: 'SHELF 1: PROJECTION OF POINTS',
      subtitle: 'Quadrant coordinates & reference plane positions',
      icon: <LayoutGrid className="w-4 h-4 text-blue-500" />,
      color: 'border-blue-200 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/20',
    },
    {
      id: 'lines' as const,
      title: 'SHELF 2: PROJECTION OF STRAIGHT LINES',
      subtitle: 'True length, inclination angles θ & φ, and traces',
      icon: <TrendingUp className="w-4 h-4 text-purple-500" />,
      color: 'border-purple-200 dark:border-purple-900/50 bg-purple-50/40 dark:bg-purple-950/20',
    },
    {
      id: 'planes' as const,
      title: 'SHELF 3: PROJECTION OF PLANES',
      subtitle: 'Regular laminae change of position & auxiliary methods',
      icon: <Square className="w-4 h-4 text-indigo-500" />,
      color: 'border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20',
    },
    {
      id: 'solids' as const,
      title: 'SHELF 4: PROJECTION OF SOLIDS',
      subtitle: 'Prisms, pyramids, cylinders & cones axis inclination',
      icon: <Box className="w-4 h-4 text-amber-500" />,
      color: 'border-amber-200 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/20',
    },
  ];

  return (
    <div className="px-4 sm:px-7 py-6 sm:py-7 flex flex-col gap-7">
      {/* Header Banner */}
      <div className="rounded-[24px] bg-gradient-to-br from-[#7138E8] to-[#9565F5] p-6 text-white shadow-lg relative overflow-hidden">
        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-white/20 text-white font-mono text-[11px] font-bold">
                Curriculum Bank
              </span>
              <span className="text-white/80 text-xs font-mono">• BIS SP 46:2003</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Practice Problems Library
            </h1>
            <p className="text-xs sm:text-sm text-white/85 max-w-2xl leading-relaxed">
              Explore curated university and technical board engineering drawing problems. Select any problem to load it instantly into the unified solver and generate step-by-step guidance.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/60 pointer-events-none" />
            <input
              type="text"
              placeholder="Search problems by code or title..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-10 pl-10 pr-4 rounded-xl bg-white/15 backdrop-blur-md border border-white/25 text-white placeholder-white/60 text-xs focus:outline-none focus:ring-2 focus:ring-white/50"
            />
          </div>
        </div>
      </div>

      {/* Shelf Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedShelf('all')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            selectedShelf === 'all'
              ? 'bg-[#7138E8] text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 border border-[#ECE8F8] dark:border-slate-800 text-[#77758F] dark:text-slate-300 hover:text-[#202044]'
          }`}
        >
          All Shelves ({PRACTICE_PROBLEMS_DATA.length})
        </button>
        {shelvesConfig.map((shelf) => (
          <button
            key={shelf.id}
            type="button"
            onClick={() => setSelectedShelf(shelf.id)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
              selectedShelf === shelf.id
                ? 'bg-[#7138E8] text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-[#ECE8F8] dark:border-slate-800 text-[#77758F] dark:text-slate-300 hover:text-[#202044]'
            }`}
          >
            {shelf.icon}
            <span>{shelf.title.split(':')[1]?.trim() || shelf.title}</span>
          </button>
        ))}
      </div>

      {/* Shelves Display */}
      <div className="flex flex-col gap-8">
        {shelvesConfig
          .filter((shelf) => selectedShelf === 'all' || selectedShelf === shelf.id)
          .map((shelf) => {
            const itemsInShelf = filteredProblems.filter((p) => p.shelf === shelf.id);
            if (itemsInShelf.length === 0 && searchQuery) return null;

            return (
              <div key={shelf.id} className="flex flex-col gap-4">
                {/* Shelf Header */}
                <div className="flex items-center justify-between pb-2 border-b border-[#ECE8F8] dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
                      {shelf.icon}
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-[#202044] dark:text-slate-100 font-mono">
                        {shelf.title}
                      </h2>
                      <p className="text-[11px] text-[#77758F] dark:text-slate-400">
                        {shelf.subtitle}
                      </p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-[#F1EBFF] dark:bg-purple-950 text-[#7138E8] dark:text-purple-300 font-mono text-xs font-bold">
                    {itemsInShelf.length} Problems
                  </span>
                </div>

                {/* Grid of Cards in Shelf */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {itemsInShelf.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-[20px] bg-white dark:bg-slate-900 border border-[#ECE8F8] dark:border-slate-800 shadow-[0_10px_30px_-12px_rgba(96,53,181,0.08)] hover:shadow-[0_16px_36px_-12px_rgba(96,53,181,0.18)] hover:border-[#D5C9F7] dark:hover:border-purple-700 transition-all duration-200 p-4 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="px-2.5 py-0.5 rounded-md bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 font-mono text-[11px] font-bold">
                            {item.code}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-mono text-[10px] font-semibold">
                            {item.badge}
                          </span>
                        </div>

                        <div>
                          <h3 className="text-sm font-bold text-[#202044] dark:text-slate-100 leading-snug">
                            {item.title}
                          </h3>
                          <p className="text-xs text-[#77758F] dark:text-slate-400 mt-1.5 leading-relaxed line-clamp-3">
                            {item.description}
                          </p>
                        </div>
                      </div>

                      <div className="pt-3 border-t border-[#F0ECF9] dark:border-slate-800 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-[#77758F] dark:text-slate-400">
                          Difficulty: <strong className="text-[#202044] dark:text-slate-200">{item.difficulty}</strong>
                        </span>

                        <button
                          type="button"
                          onClick={() => handleSolveProblem(item)}
                          className="py-2 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5B24CE] text-white text-xs font-semibold transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                        >
                          <span>Solve Problem</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
};
