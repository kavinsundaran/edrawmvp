/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck,
  Search,
  ArrowUpDown,
  Download,
  Trash2,
  Sun,
  Moon,
  LogOut,
  ArrowLeft,
  AlertCircle,
  Loader2,
  MessageSquare,
  Palette,
  Compass,
  Bug,
  Lightbulb,
  X,
} from 'lucide-react';
import {
  FEEDBACK_CATEGORIES,
  FeedbackCategoryId,
  FeedbackPost,
} from '../../types/feedback';
import {
  deleteFeedbackPost,
  subscribeToAllFeedbackPosts,
} from '../../services/feedbackService';
import { CapybaraLogoImg, CapybaraWordmarkImg } from '../BrandAssets';

interface AdminDashboardViewProps {
  adminEmail: string;
  adminName?: string;
  isDark: boolean;
  onToggleTheme: () => void;
  onNavigateToStudentStudio: () => void;
  onSignOut: () => void;
}

type CategoryFilter = 'all' | FeedbackCategoryId;
type SortOrder = 'newest' | 'oldest';

function getCategoryTitle(id: FeedbackCategoryId): string {
  return FEEDBACK_CATEGORIES.find((c) => c.id === id)?.shortTitle || id;
}

function getCategoryIcon(id: FeedbackCategoryId, className = 'w-4 h-4') {
  switch (id) {
    case 'ui-aesthetics':
      return <Palette className={className} />;
    case 'ed-knowledge':
      return <Compass className={className} />;
    case 'app-bugs':
      return <Bug className={className} />;
    case 'new-ideas':
      return <Lightbulb className={className} />;
  }
}

function formatRelativeTime(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return 'Recently';
  }
}

function formatExactTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function sanitizeCsvCell(value: string): string {
  const raw = String(value ?? '');
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}

function renderFormattedFeedbackText(content: string): React.ReactNode {
  const tokenRegex = /(@[A-Za-z0-9_.\- ]{1,40}\((?:CAPYID|EDID)-\d{4}\)|@(?:CAPYID|EDID)-\d{4})/gi;
  const parts = content.split(tokenRegex);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (
      /^@[A-Za-z0-9_.\- ]{1,40}\((?:CAPYID|EDID)-\d{4}\)$/i.test(part) ||
      /^@(?:CAPYID|EDID)-\d{4}$/i.test(part)
    ) {
      return (
        <span
          key={idx}
          className="font-semibold text-[#6035B5] dark:text-purple-300"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({
  adminEmail,
  adminName,
  isDark,
  onToggleTheme,
  onNavigateToStudentStudio,
  onSignOut,
}) => {
  const [posts, setPosts] = useState<FeedbackPost[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setIsLoading(true);
    setLoadError(null);

    const unsubscribe = subscribeToAllFeedbackPosts(
      (incomingPosts) => {
        setPosts(incomingPosts);
        setIsLoading(false);
        setLoadError(null);
      },
      (errMsg) => {
        setIsLoading(false);
        if (errMsg.toLowerCase().includes('permission')) {
          setLoadError(
            'Unable to retrieve master feedback due to Firestore permissions. Verify your admin email is verified and security rules are deployed.'
          );
        } else {
          setLoadError(errMsg || 'Unable to sync feedback from Firebase right now.');
        }
      }
    );

    return () => unsubscribe();
  }, []);

  const categoryCounts = useMemo(() => {
    const counts: Record<FeedbackCategoryId, number> = {
      'ui-aesthetics': 0,
      'ed-knowledge': 0,
      'app-bugs': 0,
      'new-ideas': 0,
    };
    for (const post of posts) {
      counts[post.category] = (counts[post.category] || 0) + 1;
    }
    return counts;
  }, [posts]);

  const filteredPosts = useMemo(() => {
    let list = posts;
    if (categoryFilter !== 'all') {
      list = list.filter((p) => p.category === categoryFilter);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) =>
          p.content.toLowerCase().includes(q) ||
          p.authorName.toLowerCase().includes(q) ||
          p.authorEdid.toLowerCase().includes(q) ||
          p.postId.toLowerCase().includes(q) ||
          getCategoryTitle(p.category).toLowerCase().includes(q)
      );
    }

    const sorted = [...list].sort((a, b) =>
      sortOrder === 'newest' ? b.createdAtMs - a.createdAtMs : a.createdAtMs - b.createdAtMs
    );
    return sorted;
  }, [posts, categoryFilter, searchQuery, sortOrder]);

  const handleDeletePost = async (postId: string) => {
    setDeletingId(postId);
    setActionError(null);
    try {
      await deleteFeedbackPost(postId);
      setConfirmDeleteId(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete feedback post.';
      setActionError(
        msg.toLowerCase().includes('permission')
          ? 'Delete blocked by Firestore permissions. Confirm your account is authorized in /admins or uses the verified admin email.'
          : msg
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Post ID',
      'Category',
      'Author Name',
      'CAPYID',
      'Author UID',
      'Mentions',
      'Created At',
      'Feedback Content',
    ];
    const rows = filteredPosts.map((p) => [
      sanitizeCsvCell(p.postId),
      sanitizeCsvCell(getCategoryTitle(p.category)),
      sanitizeCsvCell(p.authorName),
      sanitizeCsvCell(p.authorEdid),
      sanitizeCsvCell(p.authorUid),
      sanitizeCsvCell(p.mentions.join(', ')),
      sanitizeCsvCell(new Date(p.createdAtMs).toISOString()),
      sanitizeCsvCell(p.content),
    ]);
    const csv = [headers.map(sanitizeCsvCell).join(','), ...rows.map((r) => r.join(','))].join(
      '\n'
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `capybara-master-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const hasActiveFilters = categoryFilter !== 'all' || searchQuery.trim().length > 0;

  return (
    <div
      className={`min-h-screen font-['Space_Grotesk',sans-serif] ${
        isDark ? 'dark bg-slate-950 text-slate-100' : 'bg-[#F8F7FC] text-[#202044]'
      } transition-colors duration-200`}
    >
      {/* Top Admin Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E8E2F5] dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 aspect-square rounded-xl bg-[#F4F3F8] dark:bg-slate-800 border border-[#E5E0F3] dark:border-slate-700 p-0.5 flex items-center justify-center shrink-0">
              <CapybaraLogoImg colorHex={isDark ? '#F8FAFC' : '#1D1D2B'} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <CapybaraWordmarkImg
                  colorHex={isDark ? '#F8FAFC' : '#1D1D2B'}
                  className="h-5 w-auto object-contain select-none shrink-0"
                />
                <span className="text-xs font-semibold text-[#7138E8] dark:text-purple-300 flex items-center gap-1 whitespace-nowrap">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Admin Dashboard</span>
                </span>
              </div>
              <p className="text-[11px] text-[#77758F] dark:text-slate-400 truncate mt-0.5 font-mono">
                {adminName ? `${adminName} · ` : ''}
                {adminEmail} · Synced Firebase: capybara-database-bbd4a
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onNavigateToStudentStudio}
              className="h-9 px-3 rounded-xl border border-[#E5DFF5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 hover:bg-[#F1EBFF] dark:hover:bg-slate-700 text-xs font-semibold text-[#202044] dark:text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Student Studio</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle color theme"
              className="w-9 h-9 rounded-xl bg-[#F1EBFF] dark:bg-slate-800 hover:bg-[#E6DAFF] dark:hover:bg-slate-700 text-[#7138E8] dark:text-amber-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="h-9 px-3 rounded-xl border border-[#E5DFF5] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-xs font-semibold text-[#77758F] hover:text-rose-600 dark:text-slate-300 dark:hover:text-rose-400 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Page Heading */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-[#202044] dark:text-slate-100">
              Admin Master Feedback Overview
            </h1>
            <p className="text-sm text-[#77758F] dark:text-slate-400 mt-1">
              Live feedback stream retrieved from Firestore across all four community categories.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-[#77758F] dark:text-slate-400">
            Collection: feedback_posts · Live listener active
          </div>
        </div>

        {/* Flat Single-Surface Summary Metric Strip */}
        <section
          aria-label="Feedback category counts"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 rounded-2xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 divide-y sm:divide-y-0 sm:divide-x divide-[#ECE8F8] dark:divide-slate-800 overflow-hidden"
        >
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`p-4 text-left transition-colors cursor-pointer ${
              categoryFilter === 'all'
                ? 'bg-[#F3EEFF] dark:bg-purple-950/40'
                : 'hover:bg-[#FAF9FE] dark:hover:bg-slate-800/50'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#77758F] dark:text-slate-400">
              <span>All Feedback</span>
              <MessageSquare className="w-4 h-4 text-[#7138E8] dark:text-purple-300 shrink-0" />
            </div>
            <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#202044] dark:text-slate-100">
              {posts.length}
            </div>
            <div className="mt-0.5 text-[11px] text-[#77758F] dark:text-slate-400">
              Combined master feed
            </div>
          </button>

          {FEEDBACK_CATEGORIES.map((cat) => {
            const selected = categoryFilter === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`p-4 text-left transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[#F3EEFF] dark:bg-purple-950/40'
                    : 'hover:bg-[#FAF9FE] dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#77758F] dark:text-slate-400">
                  <span className="truncate">{cat.shortTitle}</span>
                  <span className="text-[#7138E8] dark:text-purple-300 shrink-0">
                    {getCategoryIcon(cat.id)}
                  </span>
                </div>
                <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#202044] dark:text-slate-100">
                  {categoryCounts[cat.id]}
                </div>
                <div className="mt-0.5 text-[11px] text-[#77758F] dark:text-slate-400 truncate">
                  {cat.id}
                </div>
              </button>
            );
          })}
        </section>

        {/* Admin's Master Feedback Column */}
        <section
          aria-label="Master Feedback Column"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-[#E8E2F5] dark:border-slate-800 shadow-[0_14px_40px_-16px_rgba(96,53,181,0.08)] overflow-hidden"
        >
          {/* Column Header & Controls */}
          <div className="p-4 sm:p-5 border-b border-[#ECE8F8] dark:border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#202044] dark:text-slate-100">
                  Master Feedback Column
                </h2>
                <p className="text-xs text-[#77758F] dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                  Showing {filteredPosts.length} of {posts.length}{' '}
                  {posts.length === 1 ? 'record' : 'records'}
                  {categoryFilter !== 'all' ? ` · Filtered: ${getCategoryTitle(categoryFilter)}` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))
                  }
                  className="h-9 px-3 rounded-xl border border-[#E5DFF5] dark:border-slate-700 bg-[#FAF9FE] dark:bg-slate-800 hover:bg-[#F1EBFF] dark:hover:bg-slate-700 text-xs font-semibold text-[#202044] dark:text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-[#7138E8] dark:text-purple-300" />
                  <span>{sortOrder === 'newest' ? 'Newest first' : 'Oldest first'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={filteredPosts.length === 0}
                  className="h-9 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* Category Filter Tabs & Search */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Filter Master Feedback by category"
                className="flex flex-wrap items-center gap-1.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === 'all'}
                  onClick={() => setCategoryFilter('all')}
                  className={`h-8 px-3 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    categoryFilter === 'all'
                      ? 'bg-[#7138E8] text-white'
                      : 'bg-[#F8F7FC] dark:bg-slate-800 text-[#6035B5] dark:text-slate-300 border border-[#E5DFF5] dark:border-slate-700 hover:bg-[#F1EBFF] dark:hover:bg-slate-700'
                  }`}
                >
                  All ({posts.length})
                </button>
                {FEEDBACK_CATEGORIES.map((cat) => {
                  const selected = categoryFilter === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setCategoryFilter(cat.id)}
                      className={`h-8 px-3 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        selected
                          ? 'bg-[#7138E8] text-white'
                          : 'bg-[#F8F7FC] dark:bg-slate-800 text-[#6035B5] dark:text-slate-300 border border-[#E5DFF5] dark:border-slate-700 hover:bg-[#F1EBFF] dark:hover:bg-slate-700'
                      }`}
                    >
                      {cat.shortTitle} ({categoryCounts[cat.id]})
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full lg:w-80 shrink-0">
                <Search className="w-4 h-4 text-[#77758F] dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search content, author, CAPYID, or ID..."
                  aria-label="Search master feedback records"
                  className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#E5DFF5] dark:border-slate-700 text-xs text-[#202044] dark:text-slate-100 placeholder:text-[#9693AA] dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-[#7138E8] focus:ring-2 focus:ring-[#7138E8]/20"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#77758F] hover:text-[#202044] dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {actionError && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{actionError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="text-xs font-semibold hover:underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>

          {/* Column Body */}
          {loadError ? (
            <div className="p-8 sm:p-10">
              <div className="max-w-xl mx-auto rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 p-4 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-3">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Unable to load Master Feedback Column</div>
                  <p className="mt-1 leading-relaxed opacity-90">{loadError}</p>
                </div>
              </div>
            </div>
          ) : isLoading ? (
            <div className="p-12 flex flex-col items-center justify-center gap-2.5 text-xs text-[#77758F] dark:text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-[#7138E8]" />
              <span>Retrieving feedback records from capybara-database-bbd4a...</span>
            </div>
          ) : filteredPosts.length === 0 ? (
            <div className="p-12 text-center flex flex-col items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center">
                <MessageSquare className="w-5 h-5" />
              </div>
              <div className="text-sm font-bold text-[#202044] dark:text-slate-100">
                {hasActiveFilters
                  ? 'No feedback records match your current filters'
                  : 'No student feedback submitted yet'}
              </div>
              <p className="text-xs text-[#77758F] dark:text-slate-400 max-w-md">
                {hasActiveFilters
                  ? 'Adjust the category tab or clear your search query to view all synchronized records.'
                  : 'As soon as verified students post in UI & Aesthetics, ED Knowledge, App Bugs, or New Ideas, their entries will appear here in real time.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter('all');
                    setSearchQuery('');
                  }}
                  className="mt-1 h-8 px-3 rounded-xl border border-[#E5DFF5] dark:border-slate-700 text-xs font-semibold text-[#7138E8] dark:text-purple-300 hover:bg-[#F1EBFF] dark:hover:bg-slate-800 cursor-pointer"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#ECE8F8] dark:divide-slate-800">
              {filteredPosts.map((post) => {
                const isEdited = post.updatedAtMs - post.createdAtMs > 5000;
                const isConfirming = confirmDeleteId === post.postId;
                const isDeleting = deletingId === post.postId;

                return (
                  <article
                    key={post.postId}
                    className="p-4 sm:px-6 sm:py-5 hover:bg-[#FAF9FE] dark:hover:bg-slate-800/35 transition-colors"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-2">
                        {/* Plain Zero-Pill Metadata Line */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className="font-bold text-[#202044] dark:text-slate-100">
                            {post.authorName}
                          </span>
                          <span className="text-[#9693AA] dark:text-slate-500">·</span>
                          <span className="font-mono tabular-nums text-[#6035B5] dark:text-purple-300 font-semibold">
                            {post.authorEdid}
                          </span>
                          <span className="text-[#9693AA] dark:text-slate-500">·</span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[#202044] dark:text-slate-200">
                            {getCategoryIcon(post.category, 'w-3.5 h-3.5 text-[#7138E8] dark:text-purple-300')}
                            <span>{getCategoryTitle(post.category)}</span>
                          </span>
                          <span className="text-[#9693AA] dark:text-slate-500">·</span>
                          <span
                            className="font-mono tabular-nums text-[11px] text-[#77758F] dark:text-slate-400"
                            title={formatExactTimestamp(post.createdAtMs)}
                          >
                            {formatRelativeTime(post.createdAtMs)} ({formatExactTimestamp(post.createdAtMs)})
                          </span>
                          {isEdited && (
                            <>
                              <span className="text-[#9693AA] dark:text-slate-500">·</span>
                              <span className="text-[11px] text-[#77758F] dark:text-slate-400">
                                Edited
                              </span>
                            </>
                          )}
                        </div>

                        {/* Feedback Body */}
                        <p className="text-sm text-[#202044] dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                          {renderFormattedFeedbackText(post.content)}
                        </p>

                        {/* Secondary Technical Reference Line */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-[#77758F] dark:text-slate-400">
                          <span>ID: {post.postId}</span>
                          {post.mentions.length > 0 && (
                            <>
                              <span>·</span>
                              <span>Mentions: {post.mentions.join(', ')}</span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Admin Moderation Action */}
                      <div className="flex items-center gap-2 shrink-0 sm:pt-0.5">
                        {isConfirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeletePost(post.postId)}
                              className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-8 px-2.5 rounded-lg border border-[#E5DFF5] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-[#77758F] dark:text-slate-300 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(post.postId)}
                            title="Delete feedback post as administrator"
                            aria-label={`Delete feedback from ${post.authorName}`}
                            className="h-8 px-2.5 rounded-lg border border-[#E5DFF5] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-xs font-semibold text-[#77758F] hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
