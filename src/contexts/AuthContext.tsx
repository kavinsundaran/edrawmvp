/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import {
  User,
  EmailAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInWithCredential,
  GoogleAuthProvider,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  sendEmailVerification,
  updateProfile,
  signOut,
} from 'firebase/auth';
import { auth, googleProvider, isFirestoreOfflineError } from '../firebase';
import {
  StudentProfile,
  PendingRegistrationDetails,
  fetchStudentProfile,
  ensureStudentAccountInFirestore,
  normalizeEdidInput,
  resolveEmailForEdidSignIn,
  syncEdidEncryptedEmail,
  savePendingRegistration,
  loadPendingRegistration,
  updateStudentProfileDetails,
} from '../services/studentAccountService';
import { checkUserIsAdmin } from '../services/adminService';
import { clearAllUserBatchData } from '../utils/batchOcr/storage';

interface RegisterPayload {
  fullName: string;
  email: string;
  college: string;
  studentDetails: string;
  password: string;
}

interface AuthContextValue {
  firebaseUser: User | null;
  studentProfile: StudentProfile | null;
  isAdmin: boolean;
  isAdminChecking: boolean;
  isAuthReady: boolean;
  needsEmailVerification: boolean;
  newlyIssuedProfile: StudentProfile | null;
  redirectError: string | null;
  clearRedirectError: () => void;
  dismissNewlyIssuedProfile: () => void;
  signInWithEmailOrEdid: (identifier: string, password: string) => Promise<void>;
  signInAsAdminWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (payload: RegisterPayload) => Promise<void>;
  signInWithGoogle: (optionalDetails?: Partial<PendingRegistrationDetails>) => Promise<void>;
  signInAsAdminWithGoogle: () => Promise<void>;
  checkEmailVerificationAndActivate: () => Promise<boolean>;
  resendVerificationEmail: () => Promise<void>;
  signOutStudent: () => Promise<void>;
  deleteStudentAccount: (password?: string) => Promise<void>;
  updateStudentDetails: (updates: {
    fullName: string;
    college: string;
    studentDetails: string;
  }) => Promise<void>;
  refreshStudentProfile: () => Promise<void>;
  connectionError: string | null;
  isRetryingProfile: boolean;
  retryProfileHydration: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const GOOGLE_REDIRECT_DETAILS_KEY = 'capybara_google_redirect_details';
const ADMIN_REDIRECT_KEY = 'capybara_admin_redirect';

function isTopLevelWindow(): boolean {
  try {
    return typeof window !== 'undefined' && window.self === window.top;
  } catch {
    return false;
  }
}
async function signInWithGoogleForPlatform() {
  if (Capacitor.getPlatform() === 'android') {
    const result = await FirebaseAuthentication.signInWithGoogle();

    const idToken = result.credential?.idToken;

    if (!idToken) {
      throw new Error('Google Sign-In did not return an ID token.');
    }

    const credential = GoogleAuthProvider.credential(idToken);

    return await signInWithCredential(auth, credential);
  }

  return await signInWithPopup(auth, googleProvider);
}
export function formatFirebaseAuthError(err: unknown): string {
  const code = (err as any)?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
    const host =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname
        : 'this domain';
    return `Domain "${host}" is not authorized for Google Sign-In yet. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains, then refresh and try again.`;
  }
  if (code === 'auth/operation-not-allowed' || msg.includes('operation-not-allowed')) {
    return 'This sign-in provider is not enabled in Firebase Console yet. Enable it under Authentication → Sign-in method.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Please sign in with your email or CAPYID-XXXX.';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'Invalid email, CAPYID, or password. If you registered with Google, click "Continue with Google" below.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account with this email already exists using a different sign-in method. Please sign in with your email and password.';
  }
  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address or CAPYID-XXXX.';
  }
  if (code === 'auth/weak-password') {
    return 'Password is too weak. Use at least 8 characters with letters and numbers.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Google sign-in popup was closed before completing.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'Previous Google sign-in window was cancelled. Please click "Continue with Google" once more.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Google popup sign-in is not supported in this browser environment. Try opening the site directly in Chrome, Safari, or Edge.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google/Firebase Authentication. Check your connection or disable strict tracking blockers and retry.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many attempts detected. Please wait a moment and try again.';
  }
  if (msg.startsWith('{') && msg.includes('operationType')) {
    return 'Database access error. Please ensure your email is verified and try again.';
  }
  return msg || 'Authentication failed. Please try again.';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [isAdminChecking, setIsAdminChecking] = useState<boolean>(false);
  const [isAuthReady, setIsAuthReady] = useState<boolean>(false);
  const [needsEmailVerification, setNeedsEmailVerification] = useState<boolean>(false);
  const [newlyIssuedProfile, setNewlyIssuedProfile] = useState<StudentProfile | null>(null);
  const [redirectError, setRedirectError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [isRetryingProfile, setIsRetryingProfile] = useState<boolean>(false);

  const pendingPasswordRef = useRef<string | null>(null);
  const pendingGoogleDetailsRef = useRef<Partial<PendingRegistrationDetails> | null>(null);
  const isRegisteringRef = useRef<boolean>(false);
  const isAdminLoginCheckingRef = useRef<boolean>(false);
  const hydrationInFlightRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);

  const resolveAdminStatus = useCallback(async (user: User): Promise<boolean> => {
    setIsAdminChecking(true);
    try {
      const adminOk = await checkUserIsAdmin(user);
      setIsAdmin(adminOk);
      return adminOk;
    } catch {
      setIsAdmin(false);
      return false;
    } finally {
      setIsAdminChecking(false);
    }
  }, []);

  const hydrateVerifiedUser = useCallback(async (user: User) => {
    if (hydrationInFlightRef.current?.uid === user.uid) {
      return hydrationInFlightRef.current.promise;
    }

    const promise = (async () => {
      setConnectionError(null);
      const adminPromise = resolveAdminStatus(user);

      let existing: StudentProfile | null = null;
      try {
        existing = await fetchStudentProfile(user.uid);
      } catch (err) {
        if (!isFirestoreOfflineError(err)) {
          throw err;
        }
        // Retry once after a brief pause in case the network or long-poll channel was still warming up.
        await new Promise((r) => setTimeout(r, 1500));
        existing = await fetchStudentProfile(user.uid);
      }

      if (existing) {
        if (pendingPasswordRef.current && user.email) {
          await syncEdidEncryptedEmail(existing.edid, user.email, pendingPasswordRef.current).catch(
            () => {}
          );
          pendingPasswordRef.current = null;
        }
        await adminPromise;
        setConnectionError(null);
        setStudentProfile(existing);
        setNeedsEmailVerification(false);
        return;
      }

      const savedPending = loadPendingRegistration(user.uid);
      let googlePending = pendingGoogleDetailsRef.current;
      pendingGoogleDetailsRef.current = null;

      if (!googlePending) {
        try {
          const rawRedirectDetails = sessionStorage.getItem(GOOGLE_REDIRECT_DETAILS_KEY);
          if (rawRedirectDetails) {
            googlePending = JSON.parse(rawRedirectDetails) as Partial<PendingRegistrationDetails>;
            sessionStorage.removeItem(GOOGLE_REDIRECT_DETAILS_KEY);
          }
        } catch {}
      }

      const isGoogle = user.providerData.some((p) => p.providerId === 'google.com');
      const fallbackName =
        savedPending?.fullName ||
        googlePending?.fullName ||
        user.displayName ||
        (user.email ? user.email.split('@')[0] : 'Student');

      const { profile, isNewlyAssigned } = await ensureStudentAccountInFirestore({
        uid: user.uid,
        email: user.email || '',
        fullName: fallbackName,
        college: savedPending?.college || googlePending?.college || '',
        studentDetails: savedPending?.studentDetails || googlePending?.studentDetails || '',
        authProvider: isGoogle ? 'google' : 'password',
        passwordForEdidLock: pendingPasswordRef.current || undefined,
      });

      await adminPromise;
      pendingPasswordRef.current = null;
      setConnectionError(null);
      setStudentProfile(profile);
      setNeedsEmailVerification(false);
      if (isNewlyAssigned) {
        setNewlyIssuedProfile(profile);
      }
    })();

    hydrationInFlightRef.current = { uid: user.uid, promise };
    try {
      await promise;
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        setConnectionError(
          'Could not reach Cloud Firestore to load your profile. Check your internet connection or disable strict tracking/ad blockers, then try again.'
        );
      }
      throw err;
    } finally {
      if (hydrationInFlightRef.current?.promise === promise) {
        hydrationInFlightRef.current = null;
      }
    }
  }, [resolveAdminStatus]);

  useEffect(() => {
    let active = true;

    // Handle redirect completion (used as fallback when popups are blocked on Netlify/mobile)
    getRedirectResult(auth)
      .then(async (result) => {
        if (!active || !result?.user) return;
        let isAdminRedirect = false;
        try {
          isAdminRedirect = sessionStorage.getItem(ADMIN_REDIRECT_KEY) === '1';
          sessionStorage.removeItem(ADMIN_REDIRECT_KEY);
        } catch {}

        if (isAdminRedirect) {
          if (!result.user.emailVerified) {
            setFirebaseUser(result.user);
            setNeedsEmailVerification(true);
            return;
          }
          const adminOk = await resolveAdminStatus(result.user);
          if (!adminOk) {
            await signOut(auth);
            setFirebaseUser(null);
            setStudentProfile(null);
            setIsAdmin(false);
            setRedirectError(
              'This Google account does not have Capybara Admin privileges. Please sign in with an authorized administrator email.'
            );
            return;
          }
        }

        setFirebaseUser(result.user);
        if (result.user.emailVerified) {
          await hydrateVerifiedUser(result.user);
        }
      })
      .catch((err) => {
        try {
          sessionStorage.removeItem(GOOGLE_REDIRECT_DETAILS_KEY);
          sessionStorage.removeItem(ADMIN_REDIRECT_KEY);
        } catch {}
        if (!active) return;
        setRedirectError(formatFirebaseAuthError(err));
      });

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (isRegisteringRef.current || isAdminLoginCheckingRef.current) {
        return;
      }

      if (!user) {
        setFirebaseUser(null);
        setStudentProfile(null);
        setIsAdmin(false);
        setIsAdminChecking(false);
        setNeedsEmailVerification(false);
        setNewlyIssuedProfile(null);
        setConnectionError(null);
        setIsAuthReady(true);
        return;
      }

      setFirebaseUser(user);

      if (!user.emailVerified) {
        setStudentProfile(null);
        setIsAdmin(false);
        setNeedsEmailVerification(true);
        setIsAuthReady(true);
        return;
      }

      try {
        await hydrateVerifiedUser(user);
      } catch (err) {
        if (!isFirestoreOfflineError(err)) {
          console.error('Error hydrating verified user:', err);
        }
      } finally {
        setIsAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [hydrateVerifiedUser, resolveAdminStatus]);

  const signInWithEmailOrEdid = useCallback(async (identifier: string, password: string) => {
    const trimmed = identifier.trim();
    if (!trimmed) {
      throw new Error('Please enter your registered email address or CAPYID.');
    }
    if (!password) {
      throw new Error('Please enter your password.');
    }

    let emailToUse = trimmed;
    const edid = normalizeEdidInput(trimmed);
    if (edid) {
      emailToUse = await resolveEmailForEdidSignIn(edid, password);
    } else if (!trimmed.includes('@')) {
      throw new Error('Enter a valid email address or a CAPYID formatted as CAPYID-XXXX.');
    }

    pendingPasswordRef.current = password;
    try {
      const cred = await signInWithEmailAndPassword(auth, emailToUse, password);
      if (!cred.user.emailVerified) {
        setFirebaseUser(cred.user);
        setNeedsEmailVerification(true);
      }
    } catch (err) {
      pendingPasswordRef.current = null;
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const signInAsAdminWithEmail = useCallback(
    async (email: string, password: string) => {
      const trimmedEmail = email.trim().toLowerCase();
      if (!trimmedEmail || !trimmedEmail.includes('@')) {
        throw new Error('Please enter a valid administrator email address.');
      }
      if (!password) {
        throw new Error('Please enter your administrator password.');
      }

      isAdminLoginCheckingRef.current = true;
      pendingPasswordRef.current = password;
      try {
        const cred = await signInWithEmailAndPassword(auth, trimmedEmail, password);
        if (!cred.user.emailVerified) {
          setFirebaseUser(cred.user);
          setIsAdmin(false);
          setNeedsEmailVerification(true);
          return;
        }
        const adminOk = await resolveAdminStatus(cred.user);
        if (!adminOk) {
          pendingPasswordRef.current = null;
          await signOut(auth);
          setFirebaseUser(null);
          setStudentProfile(null);
          setIsAdmin(false);
          throw new Error(
            'This account does not have Capybara Admin privileges. Use an authorized admin email or return to Student Sign In.'
          );
        }
        setFirebaseUser(cred.user);
        await hydrateVerifiedUser(cred.user);
      } catch (err) {
        pendingPasswordRef.current = null;
        if (err instanceof Error && err.message.includes('Capybara Admin privileges')) {
          throw err;
        }
        throw new Error(formatFirebaseAuthError(err));
      } finally {
        isAdminLoginCheckingRef.current = false;
      }
    },
    [hydrateVerifiedUser, resolveAdminStatus]
  );

  const registerWithEmail = useCallback(async (payload: RegisterPayload) => {
    const cleanName = payload.fullName.trim();
    const cleanEmail = payload.email.trim().toLowerCase();
    const cleanCollege = payload.college.trim();
    const cleanDetails = payload.studentDetails.trim();

    if (!cleanName) throw new Error('Please enter your full name.');
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('Please enter a valid email address.');
    }
    if (payload.password.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }
    if (!/[A-Za-z]/.test(payload.password) || !/[0-9]/.test(payload.password)) {
      throw new Error('Password must include both letters and numbers.');
    }

    isRegisteringRef.current = true;
    pendingPasswordRef.current = payload.password;

    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, payload.password);
      await updateProfile(cred.user, { displayName: cleanName });
      savePendingRegistration(cred.user.uid, {
        fullName: cleanName,
        college: cleanCollege,
        studentDetails: cleanDetails,
      });

      if (!cred.user.emailVerified) {
        await sendEmailVerification(cred.user);
        setFirebaseUser(cred.user);
        setStudentProfile(null);
        setNeedsEmailVerification(true);
      } else {
        setFirebaseUser(cred.user);
        await hydrateVerifiedUser(cred.user);
      }
    } catch (err) {
      pendingPasswordRef.current = null;
      throw new Error(formatFirebaseAuthError(err));
    } finally {
      isRegisteringRef.current = false;
    }
  }, [hydrateVerifiedUser]);

  const signInWithGoogle = useCallback(
    async (optionalDetails?: Partial<PendingRegistrationDetails>) => {
      setRedirectError(null);
      pendingGoogleDetailsRef.current = optionalDetails || null;
      try {
        const cred = await signInWithGoogleForPlatform();
        if (cred.user && cred.user.emailVerified) {
          await hydrateVerifiedUser(cred.user);
        }
      } catch (err) {
        const code = (err as any)?.code || '';
        const shouldFallbackToRedirect =
          isTopLevelWindow() &&
          (code === 'auth/popup-blocked' ||
            code === 'auth/operation-not-supported-in-this-environment');

        if (shouldFallbackToRedirect) {
          try {
            if (optionalDetails) {
              sessionStorage.setItem(
                GOOGLE_REDIRECT_DETAILS_KEY,
                JSON.stringify(optionalDetails)
              );
            }
          } catch {}
          await signInWithRedirect(auth, googleProvider);
          return;
        }

        pendingGoogleDetailsRef.current = null;
        throw new Error(formatFirebaseAuthError(err));
      }
    },
    [hydrateVerifiedUser]
  );

  const signInAsAdminWithGoogle = useCallback(async () => {
    setRedirectError(null);
    isAdminLoginCheckingRef.current = true;
    try {
      const cred = await signInWithGoogleForPlatform();
      if (!cred.user.emailVerified) {
        setFirebaseUser(cred.user);
        setIsAdmin(false);
        setNeedsEmailVerification(true);
        return;
      }
      const adminOk = await resolveAdminStatus(cred.user);
      if (!adminOk) {
        await signOut(auth);
        setFirebaseUser(null);
        setStudentProfile(null);
        setIsAdmin(false);
        throw new Error(
          'This Google account does not have Capybara Admin privileges. Please sign in with an authorized administrator email.'
        );
      }
      setFirebaseUser(cred.user);
      await hydrateVerifiedUser(cred.user);
    } catch (err) {
      if (err instanceof Error && err.message.includes('Capybara Admin privileges')) {
        throw err;
      }
      const code = (err as any)?.code || '';
      const shouldFallbackToRedirect =
        isTopLevelWindow() &&
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment');

      if (shouldFallbackToRedirect) {
        try {
          sessionStorage.setItem(ADMIN_REDIRECT_KEY, '1');
        } catch {}
        await signInWithRedirect(auth, googleProvider);
        return;
      }

      throw new Error(formatFirebaseAuthError(err));
    } finally {
      isAdminLoginCheckingRef.current = false;
    }
  }, [hydrateVerifiedUser, resolveAdminStatus]);

  const checkEmailVerificationAndActivate = useCallback(async (): Promise<boolean> => {
    const user = auth.currentUser;
    if (!user) return false;
    await user.reload();
    await user.getIdToken(true);
    const refreshed = auth.currentUser;
    if (refreshed && refreshed.emailVerified) {
      setFirebaseUser(refreshed);
      await hydrateVerifiedUser(refreshed);
      return true;
    }
    return false;
  }, [hydrateVerifiedUser]);

  const resendVerificationEmail = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) throw new Error('No active registration session found.');
    try {
      await sendEmailVerification(user);
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const signOutStudent = useCallback(async () => {
    pendingPasswordRef.current = null;
    pendingGoogleDetailsRef.current = null;
    await signOut(auth);
    setFirebaseUser(null);
    setStudentProfile(null);
    setIsAdmin(false);
    setIsAdminChecking(false);
    setNeedsEmailVerification(false);
    setNewlyIssuedProfile(null);
   }, []);

  const deleteStudentAccount = useCallback(async (password?: string) => {
    if (!firebaseUser) {
      throw new Error('You must be signed in to delete your account.');
    }

    const user = firebaseUser;
    const isPasswordUser = user.providerData.some(
      (provider) => provider.providerId === 'password'
    );
    const isGoogleUser = user.providerData.some(
      (provider) => provider.providerId === 'google.com'
    );

    if (!user.email) {
      throw new Error('Your account does not have an email address.');
    }

    // Reauthenticate before requesting permanent deletion.
    if (isPasswordUser) {
      if (!password) {
        throw new Error('Enter your password to confirm your identity.');
      }

      const credential = EmailAuthProvider.credential(user.email, password);
      await reauthenticateWithCredential(user, credential);
    } else if (isGoogleUser) {
      if (Capacitor.getPlatform() === 'android') {
        const result = await FirebaseAuthentication.signInWithGoogle();
        const idToken = result.credential?.idToken;

        if (!idToken || result.user?.email?.toLowerCase() !== user.email.toLowerCase()) {
          throw new Error('Google account verification failed. Use the same Google account.');
        }

        const credential = GoogleAuthProvider.credential(idToken);
        await reauthenticateWithCredential(user, credential);
      } else {
        await reauthenticateWithPopup(user, googleProvider);
      }
    } else {
      throw new Error('This sign-in method is not supported for account deletion.');
    }

    const token = await user.getIdToken(true);
    // Clear this account's locally stored batch OCR data.
    await clearAllUserBatchData(user.uid);

    const response = await fetch('https://edrawmvp.onrender.com/api/delete-account', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(result.error || 'Account deletion failed. Please try again.');
    }

    // Clear this account's local learning and registration data.
    localStorage.removeItem('edraw_learning_state_v2');
    localStorage.removeItem(`edraw_learning_state_v2_${user.uid}`);
    localStorage.removeItem(`edraw_pending_reg_${user.uid}`);
    sessionStorage.removeItem('capybara_google_redirect_details');
    sessionStorage.removeItem('capybara_admin_redirect');

    pendingPasswordRef.current = null;
    pendingGoogleDetailsRef.current = null;

    await signOut(auth);

    setFirebaseUser(null);
    setStudentProfile(null);
    setIsAdmin(false);
    setIsAdminChecking(false);
    setNeedsEmailVerification(false);
    setNewlyIssuedProfile(null);
  }, [firebaseUser]);

  const updateStudentDetails = useCallback(
    async (updates: { fullName: string; college: string; studentDetails: string }) => {
      if (!firebaseUser) return;
      await updateStudentProfileDetails(firebaseUser.uid, updates);
      setStudentProfile((prev) =>
        prev
          ? {
              ...prev,
              fullName: updates.fullName.trim().slice(0, 80) || prev.fullName,
              college: updates.college.trim().slice(0, 120),
              studentDetails: updates.studentDetails.trim().slice(0, 120),
            }
          : prev
      );
    },
    [firebaseUser]
  );

  const refreshStudentProfile = useCallback(async () => {
    if (!firebaseUser) return;
    const latest = await fetchStudentProfile(firebaseUser.uid);
    if (latest) setStudentProfile(latest);
  }, [firebaseUser]);

  const dismissNewlyIssuedProfile = useCallback(() => {
    setNewlyIssuedProfile(null);
  }, []);

  const clearRedirectError = useCallback(() => {
    setRedirectError(null);
  }, []);

  const retryProfileHydration = useCallback(async () => {
    const current = auth.currentUser || firebaseUser;
    if (!current || isRetryingProfile) return;
    setIsRetryingProfile(true);
    try {
      await hydrateVerifiedUser(current);
    } catch {
      // connectionError is updated inside hydrateVerifiedUser
    } finally {
      setIsRetryingProfile(false);
    }
  }, [firebaseUser, hydrateVerifiedUser, isRetryingProfile]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        studentProfile,
        isAdmin,
        isAdminChecking,
        isAuthReady,
        needsEmailVerification,
        newlyIssuedProfile,
        redirectError,
        clearRedirectError,
        dismissNewlyIssuedProfile,
        signInWithEmailOrEdid,
        signInAsAdminWithEmail,
        registerWithEmail,
        signInWithGoogle,
        signInAsAdminWithGoogle,
        checkEmailVerificationAndActivate,
        resendVerificationEmail,
        signOutStudent,
        deleteStudentAccount,
        updateStudentDetails,
        refreshStudentProfile,
        connectionError,
        isRetryingProfile,
        retryProfileHydration,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
