/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  ShieldCheck,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  AlertCircle,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '../../firebase';
import { useAuth, formatFirebaseAuthError } from '../../contexts/AuthContext';
import { GoogleLogoSvg } from './LoginPage';

interface AdminLoginPageProps {
  onSwitchToStudentLogin: () => void;
  onAdminAuthenticated?: () => void;
  onReturnToStudentStudio?: () => void;
}

export const AdminLoginPage: React.FC<AdminLoginPageProps> = ({
  onSwitchToStudentLogin,
  onAdminAuthenticated,
  onReturnToStudentStudio,
}) => {
  const {
    firebaseUser,
    isAdmin,
    signInAsAdminWithEmail,
    signInAsAdminWithGoogle,
    signOutStudent,
    redirectError,
    clearRedirectError,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const activeError = errorMsg || redirectError;
  const isSignedInAsNonAdmin = Boolean(firebaseUser && !isAdmin);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    clearRedirectError();
    setResetMessage(null);
    setIsSubmitting(true);
    try {
      await signInAsAdminWithEmail(email, password);
      onAdminAuthenticated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in as administrator.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    clearRedirectError();
    setResetMessage(null);
    setIsGoogleLoading(true);
    try {
      await signInAsAdminWithGoogle();
      onAdminAuthenticated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google admin sign-in failed.');
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    setErrorMsg(null);
    setResetMessage(null);
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setErrorMsg('Enter your administrator email address above before requesting a password reset.');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, trimmed);
      setResetMessage(`Password reset email sent to ${trimmed}. Check your inbox.`);
    } catch (err) {
      setErrorMsg(formatFirebaseAuthError(err));
    }
  };

  return (
    <div>
      <div className="mb-6">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#7138E8] dark:text-purple-300 mb-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>Administrator Portal · Master Feedback Console</span>
        </div>
        <h2 className="text-2xl font-bold text-[#202044] dark:text-slate-100 tracking-tight">
          Admin Sign In
        </h2>
        <p className="text-sm text-[#77758F] dark:text-slate-400 mt-1.5 leading-relaxed">
          Sign in with an authorized administrator account to inspect and moderate student feedback synced from Firebase.
        </p>
      </div>

      {isSignedInAsNonAdmin && (
        <div className="mb-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-3.5 py-3 text-xs text-amber-900 dark:text-amber-200 space-y-2">
          <div className="font-semibold">
            Currently signed in as {firebaseUser?.email || 'a student account'} (non-admin)
          </div>
          <p className="leading-relaxed opacity-90">
            Sign in below with an authorized administrator email, or return to your Student Studio.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {onReturnToStudentStudio && (
              <button
                type="button"
                onClick={onReturnToStudentStudio}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 cursor-pointer whitespace-nowrap shrink-0"
              >
                Return to Student Studio
              </button>
            )}
            <button
              type="button"
              onClick={() => void signOutStudent()}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-amber-900 dark:text-amber-200 hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              Sign out student session
            </button>
          </div>
        </div>
      )}

      {activeError && (
        <div
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{activeError}</span>
        </div>
      )}

      {resetMessage && (
        <div
          role="status"
          className="mb-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{resetMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="admin-signin-email"
            className="block text-xs font-semibold text-[#202044] dark:text-slate-200 mb-1.5"
          >
            Administrator Email
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-[#77758F] dark:text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="admin-signin-email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@capybara.edu"
              className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#E5DFF5] dark:border-slate-700 text-sm text-[#202044] dark:text-slate-100 placeholder:text-[#9693AA] dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-[#7138E8] focus:ring-2 focus:ring-[#7138E8]/20 transition-all"
              required
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label
              htmlFor="admin-signin-password"
              className="text-xs font-semibold text-[#202044] dark:text-slate-200"
            >
              Password
            </label>
            <button
              type="button"
              onClick={handleForgotPassword}
              className="text-[11px] font-medium text-[#7138E8] dark:text-purple-300 hover:underline cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
          <div className="relative">
            <Lock className="w-4 h-4 text-[#77758F] dark:text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="admin-signin-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter administrator password"
              className="w-full h-11 pl-10 pr-11 rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#E5DFF5] dark:border-slate-700 text-sm text-[#202044] dark:text-slate-100 placeholder:text-[#9693AA] dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-[#7138E8] focus:ring-2 focus:ring-[#7138E8]/20 transition-all"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-[#77758F] hover:text-[#202044] dark:hover:text-slate-200 cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={isSubmitting || isGoogleLoading}
          className="w-full h-11 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-60 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-[0_10px_24px_-8px_rgba(113,56,232,0.55)] whitespace-nowrap shrink-0"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Verifying Admin Access...</span>
            </>
          ) : (
            <>
              <span>Sign In to Admin Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      <div className="my-5 flex items-center gap-3">
        <div className="h-px flex-1 bg-[#ECE8F8] dark:bg-slate-800" />
        <span className="text-xs text-[#77758F] dark:text-slate-400">or</span>
        <div className="h-px flex-1 bg-[#ECE8F8] dark:bg-slate-800" />
      </div>

      <button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={isSubmitting || isGoogleLoading}
        className="w-full h-11 rounded-xl bg-white dark:bg-slate-950 hover:bg-[#F8F7FC] dark:hover:bg-slate-800 border border-[#E5DFF5] dark:border-slate-700 text-sm font-semibold text-[#202044] dark:text-slate-100 transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
      >
        {isGoogleLoading ? (
          <Loader2 className="w-4 h-4 animate-spin text-[#7138E8]" />
        ) : (
          <GoogleLogoSvg />
        )}
        <span>Continue with Google (Admin)</span>
      </button>

      <div className="mt-6 pt-5 border-t border-[#F0ECF9] dark:border-slate-800 text-center">
        <button
          type="button"
          onClick={onSwitchToStudentLogin}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#77758F] dark:text-slate-300 hover:text-[#7138E8] dark:hover:text-purple-300 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Student Sign In</span>
        </button>
      </div>
    </div>
  );
};
