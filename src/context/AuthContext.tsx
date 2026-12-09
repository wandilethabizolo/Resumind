import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  applyActionCode,
  browserPopupRedirectResolver,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  onIdTokenChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updatePassword,
  updateProfile,
  User as FirebaseUser,
  verifyPasswordResetCode,
} from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { io, Socket } from 'socket.io-client';
import { auth, db, googleAuthProvider } from '../lib/firebase';
import { bootstrapFirestoreSession, handleFirestoreApiRequest } from '../lib/firestoreApi';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import { AccountType, AppTab, OrganizationSummary, UserAccount, UserProfile } from '../types';

export type AuthActionState =
  | { mode: 'resetPassword'; oobCode: string; email: string }
  | { mode: 'verified'; message: string }
  | { mode: 'error'; message: string }
  | null;

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  hasAuthSession: boolean;
  user: UserAccount | null;
  profile: UserProfile | null;
  organizations: OrganizationSummary[];
  unreadNotifications: number;
  unreadMessages: number;
  mfaVerified: boolean;
  loading: boolean;
  authError: string | null;
  needsEmailVerification: boolean;
  pendingVerificationEmail: string | null;
  authAction: AuthActionState;
  passwordRecoveryRequired: boolean;
  socket: Socket | null;
  signInWithGoogle: () => Promise<void>;
  signInWithGoogleRedirect: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (
    fullName: string,
    email: string,
    password: string,
    accountType?: AccountType
  ) => Promise<{ requiresEmailVerification: boolean }>;
  sendPasswordReset: (email: string) => Promise<void>;
  completePasswordReset: (newPassword: string) => Promise<void>;
  clearAuthAction: () => void;
  sendVerificationEmail: () => Promise<void>;
  refreshVerificationStatus: () => Promise<boolean>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  updateAccountType: (accountType: AccountType) => Promise<void>;
  retryAuth: () => Promise<void>;
  clearAuthError: () => void;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  apiFetch: <T = unknown>(path: string, options?: RequestInit) => Promise<T>;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  setUnreadNotifications: React.Dispatch<React.SetStateAction<number>>;
  setUnreadMessages: React.Dispatch<React.SetStateAction<number>>;
}

interface SessionSyncPayload {
  sessionKey: string;
  mfaVerified: boolean;
  user: UserAccount;
  profile: UserProfile | null;
  organizations: OrganizationSummary[];
  unreadNotifications: number;
  unreadMessages: number;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const PENDING_ACCOUNT_TYPE_PREFIX = 'resumind:pending-account-type:';

export function getDefaultDashboardTab(user: UserAccount | null): AppTab {
  if (!user) return 'home';
  if (user.role === 'moderator' || user.role === 'admin' || user.role === 'superadmin') {
    return 'admin';
  }
  if (user.accountType === 'recruiter' || user.accountType === 'company_admin') {
    return 'employers';
  }
  return 'home';
}

export function validateStrongPassword(password: string): string | null {
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/\d/.test(password)) {
    return 'Password must include at least one number.';
  }
  return null;
}

function savePendingAccountType(key: string, accountType: AccountType) {
  if (typeof window === 'undefined' || !key) return;
  try {
    window.localStorage.setItem(`${PENDING_ACCOUNT_TYPE_PREFIX}${key.toLowerCase()}`, accountType);
  } catch {
    // ignore storage errors
  }
}

function consumePendingAccountType(uid: string, email?: string | null): AccountType | undefined {
  if (typeof window === 'undefined') return undefined;
  const keys = [`${PENDING_ACCOUNT_TYPE_PREFIX}${uid.toLowerCase()}`];
  if (email) {
    keys.push(`${PENDING_ACCOUNT_TYPE_PREFIX}email:${email.trim().toLowerCase()}`);
  }
  let found: AccountType | undefined;
  try {
    for (const k of keys) {
      const raw = window.localStorage.getItem(k);
      if (raw) {
        if (
          raw === 'professional' ||
          raw === 'student' ||
          raw === 'recruiter' ||
          raw === 'company_admin'
        ) {
          found = raw;
        }
        window.localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore storage errors
  }
  return found;
}

function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';

  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by your browser. Allow popups for this site, open in a new tab, or use redirect sign-in.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in popup was closed before completing sign-in. Open ResuMind in a new tab or use redirect sign-in.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This preview domain is not yet authorized in authentication settings.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
    return 'Browser storage or embedded popups are restricted in this view. Open ResuMind in a new tab to sign in.';
  }
  if (code === 'auth/user-disabled') {
    return 'This account has been disabled.';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    code === 'invalid_credentials'
  ) {
    return 'Incorrect email address or password. Please check your credentials and try again.';
  }
  if (code === 'auth/email-already-in-use' || code === 'user_already_exists') {
    return 'An account with this email already exists. Try signing in instead or resetting your password.';
  }
  if (code === 'auth/weak-password' || code === 'weak_password') {
    return 'Password does not meet security requirements. Use at least 8 characters with uppercase, lowercase, and numbers.';
  }
  if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
    return 'Enter a valid email address.';
  }
  if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
    return 'This verification or password reset link has expired or has already been used. Request a new link below.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'For your security, sign out and sign back in before changing your password.';
  }
  if (code === 'auth/too-many-requests' || code === 'over_request_rate_limit') {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (code === 'email_not_confirmed') {
    return 'Please verify your email address from the confirmation link sent to your inbox before signing in.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while connecting to authentication services. Please check your connection and try again.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Unable to complete authentication request. Please try again.';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const supabaseEnabled = isSupabaseConfigured();

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [supabaseSession, setSupabaseSession] = useState<Session | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [mfaVerified, setMfaVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [authAction, setAuthAction] = useState<AuthActionState>(null);
  const [passwordRecoveryRequired, setPasswordRecoveryRequired] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);

  const tokenRef = useRef<string | null>(null);
  const sessionKeyRef = useRef<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const forceSocketTokenRefreshRef = useRef(false);
  const syncInFlightRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);
  const currentUserIdRef = useRef<number | null>(null);
  const seenMsgIdsRef = useRef<Set<number>>(new Set());
  const inFlightGetsRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const getCacheRef = useRef<Map<string, { data: unknown; expiresAt: number }>>(new Map());

  const emitNetworkLost = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('resumind:network-lost'));
    }
  }, []);

  const emitNetworkRestored = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('resumind:network-restored'));
    }
  }, []);

  const clearClientSessionState = useCallback(() => {
    tokenRef.current = null;
    sessionKeyRef.current = null;
    currentUserIdRef.current = null;
    getCacheRef.current.clear();
    inFlightGetsRef.current.clear();
    setUser(null);
    setProfile(null);
    setOrganizations([]);
    setUnreadNotifications(0);
    setUnreadMessages(0);
    setMfaVerified(false);
  }, []);

  const getFreshToken = useCallback(
    async (fbUser: FirebaseUser | null, forceRefresh = false): Promise<string | null> => {
      if (supabaseEnabled) {
        const sb = getSupabaseClient();
        if (forceRefresh) {
          const { data } = await sb.auth.refreshSession();
          const refreshed = data.session?.access_token ?? null;
          tokenRef.current = refreshed;
          return refreshed;
        }
        if (tokenRef.current) return tokenRef.current;
        const { data } = await sb.auth.getSession();
        const accessToken = data.session?.access_token ?? null;
        tokenRef.current = accessToken;
        return accessToken;
      }

      if (!fbUser) return null;
      const token = await fbUser.getIdToken(forceRefresh);
      tokenRef.current = token;
      return token;
    },
    [supabaseEnabled]
  );

  const disconnectSocket = useCallback(() => {
    forceSocketTokenRefreshRef.current = false;
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    setSocket(null);
  }, []);

  const connectSocket = useCallback(() => {
    if (socketRef.current?.connected) return;
    disconnectSocket();

    const activeSocket = io({
      auth: (cb) => {
        if (supabaseEnabled) {
          const sb = getSupabaseClient();
          const shouldForce = forceSocketTokenRefreshRef.current;
          forceSocketTokenRefreshRef.current = false;
          if (shouldForce) {
            sb.auth
              .refreshSession()
              .then(({ data }) => {
                const tok = data.session?.access_token ?? tokenRef.current;
                tokenRef.current = tok;
                cb({ token: tok });
              })
              .catch(() => cb({ token: tokenRef.current }));
            return;
          }
          cb({ token: tokenRef.current });
          return;
        }

        const fbUser = auth.currentUser;
        if (fbUser) {
          const shouldForce = forceSocketTokenRefreshRef.current;
          forceSocketTokenRefreshRef.current = false;
          fbUser
            .getIdToken(shouldForce)
            .then((t) => {
              tokenRef.current = t;
              cb({ token: t });
            })
            .catch(() => cb({ token: tokenRef.current }));
        } else {
          cb({ token: tokenRef.current });
        }
      },
      transports: ['websocket', 'polling'],
    });

    activeSocket.on('connect', () => {
      forceSocketTokenRefreshRef.current = false;
      emitNetworkRestored();
    });

    activeSocket.on('connect_error', (err) => {
      const msg = err?.message || '';
      if (msg === 'TOKEN_EXPIRED' || /token|authentication/i.test(msg)) {
        tokenRef.current = null;
        forceSocketTokenRefreshRef.current = true;
        if (supabaseEnabled) {
          void getSupabaseClient()
            .auth.refreshSession()
            .then(({ data }) => {
              tokenRef.current = data.session?.access_token ?? null;
              forceSocketTokenRefreshRef.current = false;
            })
            .catch(() => {});
        } else if (auth.currentUser) {
          void auth.currentUser
            .getIdToken(true)
            .then((freshToken) => {
              tokenRef.current = freshToken;
              forceSocketTokenRefreshRef.current = false;
            })
            .catch(() => {});
        }
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        emitNetworkLost();
      }
    });

    activeSocket.on('disconnect', (reason) => {
      if (reason === 'transport error' || reason === 'ping timeout') {
        emitNetworkLost();
      }
    });

    activeSocket.on('notification:new', () => {
      setUnreadNotifications((c) => c + 1);
    });

    activeSocket.on('message:new', (msg: { id?: number; senderId?: number }) => {
      if (!msg?.id || seenMsgIdsRef.current.has(msg.id)) return;
      seenMsgIdsRef.current.add(msg.id);
      if (msg.senderId && msg.senderId !== currentUserIdRef.current) {
        setUnreadMessages((c) => c + 1);
      }
    });

    socketRef.current = activeSocket;
    setSocket(activeSocket);
  }, [disconnectSocket, emitNetworkLost, emitNetworkRestored, supabaseEnabled]);

  const applySideEffectsAfterApiCall = useCallback((path: string, method: string) => {
    if (path === '/api/auth/mfa/verify' && method === 'POST') {
      setMfaVerified(true);
      setUser((prev) => (prev ? { ...prev, mfaEnabled: true } : prev));
    } else if (path === '/api/auth/mfa/disable' && method === 'POST') {
      setMfaVerified(false);
      setUser((prev) => (prev ? { ...prev, mfaEnabled: false } : prev));
    } else if (path === '/api/notifications/read-all' && method === 'POST') {
      setUnreadNotifications(0);
    }
  }, []);

  const apiFetch = useCallback(
    async <T = unknown,>(path: string, options: RequestInit = {}): Promise<T> => {
      const method = (options.method || 'GET').toUpperCase();
      const isGet = method === 'GET' && !options.body;

      if (isGet) {
        const cached = getCacheRef.current.get(path);
        if (cached && cached.expiresAt > Date.now()) {
          return cached.data as T;
        }
        const existingInFlight = inFlightGetsRef.current.get(path);
        if (existingInFlight) {
          return existingInFlight as Promise<T>;
        }
      } else {
        getCacheRef.current.clear();
      }

      const runRequest = async (): Promise<T> => {
        // Legacy Firebase/Firestore transitional mode when Supabase is not configured yet
        if (!supabaseEnabled && auth.currentUser) {
          const fbUser = auth.currentUser;
          try {
            const data = await handleFirestoreApiRequest<T>(
              path,
              options,
              fbUser,
              sessionKeyRef.current
            );
            emitNetworkRestored();
            applySideEffectsAfterApiCall(path, method);
            if (isGet) {
              getCacheRef.current.set(path, { data, expiresAt: Date.now() + 12_000 });
            }
            return data;
          } catch (err: unknown) {
            const errObj = err as Error & { status?: number; code?: string };
            if (errObj?.code === 'SESSION_REVOKED') {
              clearClientSessionState();
              disconnectSocket();
              setAuthError('Your session was signed out or expired. Please sign in again.');
              await signOut(auth).catch(() => {});
            } else if (
              err instanceof TypeError ||
              (typeof navigator !== 'undefined' && !navigator.onLine)
            ) {
              emitNetworkLost();
            }
            throw err;
          }
        }

        // Standard Supabase + Express PostgreSQL REST mode
        const sendFetch = async (bearerToken: string | null): Promise<Response> => {
          const headers = new Headers(options.headers || {});
          if (bearerToken) {
            headers.set('Authorization', `Bearer ${bearerToken}`);
          }
          if (sessionKeyRef.current) {
            headers.set('x-session-key', sessionKeyRef.current);
          }
          if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
            headers.set('Content-Type', 'application/json');
          }
          return fetch(path, { ...options, headers });
        };

        let res: Response;
        try {
          res = await sendFetch(tokenRef.current);
          if (res.status === 401 && supabaseEnabled) {
            const sb = getSupabaseClient();
            const { data: refreshed } = await sb.auth.refreshSession();
            const freshToken = refreshed.session?.access_token ?? null;
            if (freshToken && freshToken !== tokenRef.current) {
              tokenRef.current = freshToken;
              res = await sendFetch(freshToken);
            }
          }
          emitNetworkRestored();
        } catch (err) {
          if (err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            emitNetworkLost();
          }
          throw err;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
            status?: number;
            code?: string;
          };
          err.status = res.status;
          err.code = data.code;

          if (data.code === 'SESSION_REVOKED') {
            clearClientSessionState();
            disconnectSocket();
            setAuthError('Your session was signed out or expired. Please sign in again.');
            if (supabaseEnabled) {
              await getSupabaseClient().auth.signOut().catch(() => {});
            }
          }
          throw err;
        }

        applySideEffectsAfterApiCall(path, method);
        if (isGet) {
          getCacheRef.current.set(path, { data, expiresAt: Date.now() + 12_000 });
        }
        return data as T;
      };

      if (!isGet) {
        return runRequest();
      }

      const promise = runRequest().finally(() => {
        inFlightGetsRef.current.delete(path);
      });
      inFlightGetsRef.current.set(path, promise);
      return promise;
    },
    [
      applySideEffectsAfterApiCall,
      clearClientSessionState,
      disconnectSocket,
      emitNetworkLost,
      emitNetworkRestored,
      supabaseEnabled,
    ]
  );

  const getAuthHeaders = useCallback(
    async (forceRefresh = false): Promise<Record<string, string>> => {
      const token = await getFreshToken(auth.currentUser, forceRefresh);
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (sessionKeyRef.current) headers['x-session-key'] = sessionKeyRef.current;
      return headers;
    },
    [getFreshToken]
  );

  const syncSupabaseSession = useCallback(
    async (session: Session, forceTokenRefresh = false) => {
      const uid = session.user.id;
      if (syncInFlightRef.current && syncInFlightRef.current.uid === uid) {
        return syncInFlightRef.current.promise;
      }

      const run = (async () => {
        const sb = getSupabaseClient();
        let activeToken = session.access_token;
        if (forceTokenRefresh || !activeToken) {
          const { data: refreshed } = await sb.auth.refreshSession();
          activeToken = refreshed.session?.access_token ?? session.access_token;
        }
        if (!activeToken) {
          throw new Error('Unable to retrieve authentication token');
        }
        tokenRef.current = activeToken;

        const pendingType =
          consumePendingAccountType(uid, session.user.email) ||
          (typeof session.user.user_metadata?.account_type === 'string'
            ? (session.user.user_metadata.account_type as AccountType)
            : undefined);

        const postSession = async (bearer: string) => {
          const headers = new Headers({
            Authorization: `Bearer ${bearer}`,
            'Content-Type': 'application/json',
          });
          if (sessionKeyRef.current) {
            headers.set('x-session-key', sessionKeyRef.current);
          }
          return fetch('/api/auth/session', {
            method: 'POST',
            headers,
            body: JSON.stringify(pendingType ? { initialAccountType: pendingType } : {}),
          });
        };

        let res = await postSession(activeToken);
        if (res.status === 401) {
          const { data: refreshed } = await sb.auth.refreshSession();
          const fresh = refreshed.session?.access_token;
          if (fresh) {
            tokenRef.current = fresh;
            res = await postSession(fresh);
          }
        }

        const payload = (await res.json().catch(() => ({}))) as Partial<SessionSyncPayload> & {
          error?: string;
        };

        if (!res.ok || !payload.user) {
          throw new Error(payload.error || 'Unable to synchronize user session.');
        }

        sessionKeyRef.current = payload.sessionKey || sessionKeyRef.current;
        currentUserIdRef.current = payload.user.id;
        setPendingVerificationEmail(null);
        setUser(payload.user);
        setProfile(payload.profile ?? null);
        setOrganizations(Array.isArray(payload.organizations) ? payload.organizations : []);
        setUnreadNotifications(Number(payload.unreadNotifications ?? 0));
        setUnreadMessages(Number(payload.unreadMessages ?? 0));
        setMfaVerified(Boolean(payload.mfaVerified));
        setAuthError(null);
        emitNetworkRestored();
        connectSocket();
      })();

      syncInFlightRef.current = { uid, promise: run };
      try {
        await run;
      } finally {
        if (syncInFlightRef.current?.promise === run) {
          syncInFlightRef.current = null;
        }
      }
    },
    [connectSocket, emitNetworkRestored]
  );

  const syncFirebaseBackendSession = useCallback(
    async (fbUser: FirebaseUser, forceTokenRefresh = false) => {
      if (syncInFlightRef.current && syncInFlightRef.current.uid === fbUser.uid) {
        return syncInFlightRef.current.promise;
      }

      const run = (async () => {
        const token = await getFreshToken(fbUser, forceTokenRefresh);
        if (!token) {
          throw new Error('Unable to retrieve authentication token');
        }

        if (!fbUser.emailVerified) {
          clearClientSessionState();
          disconnectSocket();
          setPendingVerificationEmail(fbUser.email || null);
          setAuthError(null);
          return;
        }

        setPendingVerificationEmail(null);
        const pendingType = consumePendingAccountType(fbUser.uid, fbUser.email);
        const boot = await bootstrapFirestoreSession(fbUser, pendingType);

        let syncedMfaVerified = false;
        try {
          const sendSessionSync = async (bearer: string): Promise<Response> => {
            const headers = new Headers({
              Authorization: `Bearer ${bearer}`,
              'Content-Type': 'application/json',
            });
            if (sessionKeyRef.current) {
              headers.set('x-session-key', sessionKeyRef.current);
            }
            return fetch('/api/auth/session', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                initialAccountType: pendingType || boot.user.accountType || 'professional',
              }),
            });
          };

          let res = await sendSessionSync(token);
          if (res.status === 401) {
            const refreshed = await getFreshToken(fbUser, true);
            if (refreshed) {
              res = await sendSessionSync(refreshed);
            }
          }

          if (res.status === 403) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Your account does not have access.');
          }

          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data.sessionKey) {
              sessionKeyRef.current = String(data.sessionKey);
            }
            syncedMfaVerified = Boolean(data.mfaVerified);
          }
        } catch (err) {
          if (err instanceof Error && /suspended|deleted|disabled|access/i.test(err.message)) {
            throw err;
          }
        }

        currentUserIdRef.current = boot.user.id;
        setUser(boot.user);
        setProfile(boot.profile);
        setOrganizations(boot.organizations);
        setUnreadNotifications(boot.unreadNotifications);
        setUnreadMessages(boot.unreadMessages);
        setMfaVerified(syncedMfaVerified);
        setAuthError(null);
        emitNetworkRestored();
        connectSocket();
      })();

      syncInFlightRef.current = { uid: fbUser.uid, promise: run };
      try {
        await run;
      } finally {
        if (syncInFlightRef.current?.promise === run) {
          syncInFlightRef.current = null;
        }
      }
    },
    [clearClientSessionState, connectSocket, disconnectSocket, emitNetworkRestored, getFreshToken]
  );

  // Transitional Firestore real-time unread notifications listener (only when Supabase is unconfigured)
  useEffect(() => {
    if (supabaseEnabled || !firebaseUser?.uid || !user?.id) return;

    const q = query(
      collection(db, 'notifications'),
      where('recipientUid', '==', firebaseUser.uid),
      where('read', '==', false)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        setUnreadNotifications(snap.size);
      },
      (err) => {
        console.warn('Notification listener error:', err);
      }
    );

    return () => unsub();
  }, [firebaseUser?.uid, supabaseEnabled, user?.id]);

  // Handle Firebase email action links (?mode=resetPassword&oobCode=... or ?mode=verifyEmail&oobCode=...)
  useEffect(() => {
    if (supabaseEnabled || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const oobCode = params.get('oobCode');
    if (!mode || !oobCode) return;

    // Remove one-time action tokens from visible URL immediately
    params.delete('mode');
    params.delete('oobCode');
    params.delete('apiKey');
    params.delete('lang');
    const cleanedSearch = params.toString();
    const cleanedUrl =
      window.location.pathname +
      (cleanedSearch ? `?${cleanedSearch}` : '') +
      window.location.hash;
    window.history.replaceState({}, '', cleanedUrl);

    if (mode === 'resetPassword') {
      verifyPasswordResetCode(auth, oobCode)
        .then((verifiedEmail) => {
          setAuthAction({ mode: 'resetPassword', oobCode, email: verifiedEmail });
        })
        .catch((err) => {
          setAuthAction({ mode: 'error', message: formatAuthError(err) });
        });
    } else if (mode === 'verifyEmail') {
      applyActionCode(auth, oobCode)
        .then(async () => {
          if (auth.currentUser) {
            await auth.currentUser.reload();
            setFirebaseUser(auth.currentUser);
            await syncFirebaseBackendSession(auth.currentUser, true);
          } else {
            setAuthAction({
              mode: 'verified',
              message: 'Your email address has been verified. Sign in below to access your workspace.',
            });
          }
        })
        .catch((err) => {
          setAuthAction({ mode: 'error', message: formatAuthError(err) });
        });
    }
  }, [supabaseEnabled, syncFirebaseBackendSession]);

  // Auth lifecycle effect (Supabase primary when configured, Firebase transitional fallback otherwise)
  useEffect(() => {
    let active = true;
    const safeguardTimer = window.setTimeout(() => {
      if (active) setLoading(false);
    }, 8000);

    if (supabaseEnabled) {
      const sb = getSupabaseClient();

      sb.auth
        .getSession()
        .then(async ({ data, error }) => {
          window.clearTimeout(safeguardTimer);
          if (!active) return;
          if (error) {
            setAuthError(formatAuthError(error));
            setLoading(false);
            return;
          }
          const sess = data.session;
          setSupabaseSession(sess);
          if (!sess) {
            clearClientSessionState();
            disconnectSocket();
            setLoading(false);
            return;
          }
          try {
            await syncSupabaseSession(sess);
          } catch (err) {
            if (active) {
              setUser(null);
              setAuthError(formatAuthError(err));
            }
          } finally {
            if (active) setLoading(false);
          }
        })
        .catch((err) => {
          window.clearTimeout(safeguardTimer);
          if (!active) return;
          setAuthError(formatAuthError(err));
          setLoading(false);
        });

      const {
        data: { subscription },
      } = sb.auth.onAuthStateChange(async (event, sess) => {
        if (!active) return;
        if (event === 'PASSWORD_RECOVERY') {
          setPasswordRecoveryRequired(true);
        }
        setSupabaseSession(sess);
        if (!sess) {
          clearClientSessionState();
          disconnectSocket();
          setLoading(false);
          return;
        }
        tokenRef.current = sess.access_token;
        try {
          await syncSupabaseSession(sess);
        } catch (err) {
          if (active) {
            setUser(null);
            setAuthError(formatAuthError(err));
          }
        } finally {
          if (active) setLoading(false);
        }
      });

      return () => {
        active = false;
        window.clearTimeout(safeguardTimer);
        subscription.unsubscribe();
        disconnectSocket();
      };
    }

    // Legacy Firebase Auth lifecycle
    getRedirectResult(auth, browserPopupRedirectResolver)
      .then(async (result) => {
        if (!active || !result?.user) return;
        setFirebaseUser(result.user);
        try {
          await syncFirebaseBackendSession(result.user, true);
        } catch (err) {
          if (active) setAuthError(formatAuthError(err));
        } finally {
          if (active) setLoading(false);
        }
      })
      .catch((err) => {
        if (!active) return;
        const code =
          typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';
        if (code) {
          setAuthError(formatAuthError(err));
        }
      });

    const unsubToken = onIdTokenChanged(auth, async (fbUser) => {
      if (!active) return;
      if (!fbUser) {
        tokenRef.current = null;
        return;
      }
      try {
        tokenRef.current = await fbUser.getIdToken(false);
      } catch {
        // ignore transient refresh failure
      }
    });

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      window.clearTimeout(safeguardTimer);
      if (!active) return;
      setFirebaseUser(fbUser);
      if (!fbUser) {
        clearClientSessionState();
        setPendingVerificationEmail(null);
        disconnectSocket();
        setLoading(false);
        return;
      }

      try {
        await syncFirebaseBackendSession(fbUser);
      } catch (err) {
        console.error('Failed to sync backend session:', err);
        if (active) {
          setUser(null);
          setAuthError(formatAuthError(err));
        }
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
      window.clearTimeout(safeguardTimer);
      unsub();
      unsubToken();
      disconnectSocket();
    };
  }, [
    clearClientSessionState,
    disconnectSocket,
    supabaseEnabled,
    syncFirebaseBackendSession,
    syncSupabaseSession,
  ]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      return;
    }

    try {
      const cred = await signInWithPopup(auth, googleAuthProvider, browserPopupRedirectResolver);
      await syncFirebaseBackendSession(cred.user, true);
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const signInWithGoogleRedirect = async () => {
    setAuthError(null);
    if (supabaseEnabled) {
      await signInWithGoogle();
      return;
    }

    try {
      await signInWithRedirect(auth, googleAuthProvider, browserPopupRedirectResolver);
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setAuthError(null);
    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { data, error } = await sb.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      if (data.session) {
        await syncSupabaseSession(data.session, false);
      }
      return;
    }

    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      await syncFirebaseBackendSession(cred.user, true);
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const signUpWithEmail = async (
    fullName: string,
    email: string,
    password: string,
    accountType: AccountType = 'professional'
  ): Promise<{ requiresEmailVerification: boolean }> => {
    setAuthError(null);
    const pwErr = validateStrongPassword(password);
    if (pwErr) {
      setAuthError(pwErr);
      throw new Error(pwErr);
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim().slice(0, 120);
    savePendingAccountType(`email:${cleanEmail}`, accountType);

    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { data, error } = await sb.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: { full_name: cleanName, account_type: accountType },
          emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      if (data.user?.id) {
        savePendingAccountType(data.user.id, accountType);
      }
      if (data.session) {
        await syncSupabaseSession(data.session, false);
        return { requiresEmailVerification: false };
      }
      setPendingVerificationEmail(cleanEmail);
      return { requiresEmailVerification: true };
    }

    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      savePendingAccountType(cred.user.uid, accountType);
      if (cleanName) {
        await updateProfile(cred.user, { displayName: cleanName });
      }
      await sendEmailVerification(cred.user, {
        url: typeof window !== 'undefined' ? window.location.origin : 'https://resumind.app',
      }).catch(() => {});

      setFirebaseUser(cred.user);
      if (cred.user.emailVerified) {
        await syncFirebaseBackendSession(cred.user, true);
        return { requiresEmailVerification: false };
      }
      setPendingVerificationEmail(cred.user.email || cleanEmail);
      return { requiresEmailVerification: true };
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const sendPasswordReset = async (email: string) => {
    setAuthError(null);
    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { error } = await sb.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      return;
    }

    try {
      await sendPasswordResetEmail(auth, email.trim(), {
        url: typeof window !== 'undefined' ? window.location.origin : 'https://resumind.app',
      });
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const completePasswordReset = async (newPassword: string) => {
    setAuthError(null);
    const pwErr = validateStrongPassword(newPassword);
    if (pwErr) {
      setAuthError(pwErr);
      throw new Error(pwErr);
    }

    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { error } = await sb.auth.updateUser({ password: newPassword });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      setPasswordRecoveryRequired(false);
      return;
    }

    if (!authAction || authAction.mode !== 'resetPassword') {
      throw new Error('No active password reset session was found. Request a new reset link.');
    }

    try {
      await confirmPasswordReset(auth, authAction.oobCode, newPassword);
      setAuthAction(null);
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const clearAuthAction = useCallback(() => {
    setAuthAction(null);
    setPasswordRecoveryRequired(false);
  }, []);

  const sendVerificationEmail = async () => {
    setAuthError(null);
    if (supabaseEnabled) {
      const targetEmail = pendingVerificationEmail || supabaseSession?.user?.email;
      if (!targetEmail) {
        throw new Error('No email address available to verify.');
      }
      const sb = getSupabaseClient();
      const { error } = await sb.auth.resend({
        type: 'signup',
        email: targetEmail,
        options: {
          emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      return;
    }

    const current = auth.currentUser;
    if (!current) {
      throw new Error('Sign in with your email and password first to resend the verification email.');
    }
    try {
      await sendEmailVerification(current, {
        url: typeof window !== 'undefined' ? window.location.origin : 'https://resumind.app',
      });
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const refreshVerificationStatus = async (): Promise<boolean> => {
    setAuthError(null);
    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const { data, error } = await sb.auth.refreshSession();
      if (error) {
        const msg = formatAuthError(error);
        setAuthError(msg);
        throw new Error(msg);
      }
      if (data.session) {
        await syncSupabaseSession(data.session, false);
        return Boolean(data.session.user.email_confirmed_at);
      }
      return false;
    }

    const current = auth.currentUser;
    if (!current) return false;
    try {
      await current.reload();
      const refreshed = auth.currentUser;
      setFirebaseUser(refreshed);
      if (refreshed?.emailVerified) {
        await syncFirebaseBackendSession(refreshed, true);
        return true;
      }
      return false;
    } catch (err) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const pwErr = validateStrongPassword(newPassword);
    if (pwErr) {
      throw new Error(pwErr);
    }
    if (currentPassword === newPassword) {
      throw new Error('Choose a new password that differs from your current password.');
    }

    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      const emailAddr = user?.email || supabaseSession?.user?.email;
      if (!emailAddr) throw new Error('Account email unavailable.');
      const { error: verifyErr } = await sb.auth.signInWithPassword({
        email: emailAddr,
        password: currentPassword,
      });
      if (verifyErr) {
        throw new Error('Current password is incorrect.');
      }
      const { error: updateErr } = await sb.auth.updateUser({ password: newPassword });
      if (updateErr) {
        throw new Error(formatAuthError(updateErr));
      }
      return;
    }

    const current = auth.currentUser;
    if (!current || !current.email) {
      throw new Error('Password changes require an active email/password session.');
    }
    const usesPassword = current.providerData.some((p) => p.providerId === 'password');
    if (!usesPassword) {
      throw new Error('This account signs in through Google. Manage your password in your Google account settings.');
    }

    try {
      const cred = EmailAuthProvider.credential(current.email, currentPassword);
      await reauthenticateWithCredential(current, cred);
      await updatePassword(current, newPassword);
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        throw new Error('Current password is incorrect.');
      }
      throw new Error(formatAuthError(err));
    }
  };

  const updateAccountType = async (accountType: AccountType) => {
    await apiFetch<{ accountType: AccountType }>('/api/auth/account-type', {
      method: 'PATCH',
      body: JSON.stringify({ accountType }),
    });
    setUser((prev) => (prev ? { ...prev, accountType } : prev));
  };

  const retryAuth = useCallback(async () => {
    setAuthError(null);
    if (supabaseEnabled) {
      const sb = getSupabaseClient();
      setLoading(true);
      try {
        const { data } = await sb.auth.refreshSession();
        if (data.session) {
          await syncSupabaseSession(data.session, false);
        }
      } catch (err) {
        setAuthError(formatAuthError(err));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!auth.currentUser) {
      await signInWithGoogle();
      return;
    }
    setLoading(true);
    try {
      await syncFirebaseBackendSession(auth.currentUser, true);
    } catch (err) {
      setAuthError(formatAuthError(err));
    } finally {
      setLoading(false);
    }
  }, [supabaseEnabled, syncFirebaseBackendSession, syncSupabaseSession]);

  const logout = async () => {
    const token = tokenRef.current;
    const sessionKey = sessionKeyRef.current;
    clearClientSessionState();
    setPendingVerificationEmail(null);
    setPasswordRecoveryRequired(false);
    setAuthAction(null);
    setAuthError(null);
    disconnectSocket();

    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(sessionKey ? { 'x-session-key': sessionKey } : {}),
        },
      }).catch(() => {});
    }

    if (supabaseEnabled) {
      await getSupabaseClient().auth.signOut().catch(() => {});
      setSupabaseSession(null);
      return;
    }

    await signOut(auth);
  };

  const refreshSession = useCallback(async () => {
    getCacheRef.current.clear();
    if (supabaseEnabled) {
      const { data } = await getSupabaseClient().auth.getSession();
      if (data.session) {
        await syncSupabaseSession(data.session);
      }
      return;
    }
    if (auth.currentUser) {
      await syncFirebaseBackendSession(auth.currentUser);
    }
  }, [supabaseEnabled, syncFirebaseBackendSession, syncSupabaseSession]);

  const hasAuthSession = supabaseEnabled ? Boolean(supabaseSession?.user) : Boolean(firebaseUser);
  const needsEmailVerification = Boolean(
    pendingVerificationEmail || (!supabaseEnabled && firebaseUser && !firebaseUser.emailVerified)
  );

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        hasAuthSession,
        user,
        profile,
        organizations,
        unreadNotifications,
        unreadMessages,
        mfaVerified,
        loading,
        authError,
        needsEmailVerification,
        pendingVerificationEmail,
        authAction,
        passwordRecoveryRequired,
        socket,
        signInWithGoogle,
        signInWithGoogleRedirect,
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        completePasswordReset,
        clearAuthAction,
        sendVerificationEmail,
        refreshVerificationStatus,
        changePassword,
        updateAccountType,
        retryAuth,
        clearAuthError: () => setAuthError(null),
        logout,
        refreshSession,
        apiFetch,
        getAuthHeaders,
        setUnreadNotifications,
        setUnreadMessages,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
