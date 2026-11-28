import React, { useEffect, useState } from 'react';
import { ArrowRight, ExternalLink, KeyRound, Mail, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { PWAInstallButton } from './PWAInstallButton';

type AuthPanelMode = 'google' | 'signin' | 'signup' | 'reset';

export const LandingView: React.FC = () => {
  const {
    signInWithGoogle,
    signInWithGoogleRedirect,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    authError,
    clearAuthError,
    firebaseUser,
    retryAuth,
    logout,
  } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [authMode, setAuthMode] = useState<AuthPanelMode>('google');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [isEmbedded, setIsEmbedded] = useState(false);

  useEffect(() => {
    try {
      setIsEmbedded(window.self !== window.top);
    } catch {
      setIsEmbedded(true);
    }
  }, []);

  const handleSignIn = async () => {
    setSigningIn(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in was cancelled or failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleRedirectSignIn = async () => {
    setSigningIn(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      await signInWithGoogleRedirect();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Redirect sign-in failed.');
      setSigningIn(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      if (authMode === 'signin') {
        await signInWithEmail(email, password);
      } else if (authMode === 'signup') {
        if (fullName.trim().length < 2) {
          throw new Error('Enter your full name to create an account.');
        }
        await signUpWithEmail(fullName, email, password);
      } else if (authMode === 'reset') {
        await sendPasswordReset(email);
        setNotice('Password reset instructions sent if an account exists for that email.');
        setAuthMode('signin');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to complete authentication.');
    } finally {
      setSigningIn(false);
    }
  };

  const displayError = error || authError || '';

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6 px-6 py-4">
          <a
            href="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            ResuMind
          </a>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn}
              className="rounded-lg bg-[#0F5C4D] px-4 py-2 text-sm font-medium text-white hover:bg-[#0c4a3e] disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
            >
              {signingIn ? 'Signing in...' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex flex-1 items-center">
        <section className="mx-auto w-full max-w-6xl px-6 py-12 lg:py-16">
          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-xs font-medium text-[#0F5C4D] dark:text-emerald-400">
                Eswatini &amp; Pan-African Professional Network
              </p>
              <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl lg:text-5xl dark:text-white [text-wrap:balance]">
                Connect with peers, discover verified roles, and grow your career.
              </h1>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
                Sign in with Google or your work email to access your profile, CV vault, AI job
                coaching, verified vacancies, direct messaging, and employer workspace.
              </p>

              {notice && (
                <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
                  {notice}
                </div>
              )}

              {displayError && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300">
                  <p>{displayError}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    {firebaseUser && (
                      <>
                        <button
                          type="button"
                          onClick={() => retryAuth()}
                          className="font-semibold underline hover:no-underline"
                        >
                          Retry connection
                        </button>
                        <button
                          type="button"
                          onClick={() => logout()}
                          className="font-medium underline hover:no-underline"
                        >
                          Switch account
                        </button>
                      </>
                    )}
                    {isEmbedded ? (
                      <a
                        href={typeof window !== 'undefined' ? window.location.href : '/'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold underline hover:no-underline"
                      >
                        <span>Open in new tab to sign in</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={handleRedirectSignIn}
                        className="font-semibold underline hover:no-underline"
                      >
                        Try redirect sign-in
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Auth Mode Selector */}
              <div className="mt-6 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('google');
                      setError('');
                    }}
                    className={`flex-1 rounded-md px-3 py-1.5 font-medium transition-colors whitespace-nowrap ${
                      authMode === 'google'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Google
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signin');
                      setError('');
                    }}
                    className={`flex-1 rounded-md px-3 py-1.5 font-medium transition-colors whitespace-nowrap ${
                      authMode === 'signin' || authMode === 'reset'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Email Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signup');
                      setError('');
                    }}
                    className={`flex-1 rounded-md px-3 py-1.5 font-medium transition-colors whitespace-nowrap ${
                      authMode === 'signup'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Create Account
                  </button>
                </div>

                {authMode === 'google' ? (
                  <div className="mt-4 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={handleSignIn}
                      disabled={signingIn}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0F5C4D] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#0c4a3e] disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <span>{signingIn ? 'Connecting...' : 'Continue with Google'}</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    {isEmbedded ? (
                      <a
                        href={typeof window !== 'undefined' ? window.location.href : '/'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        <span>Popup blocked? Open in new tab</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={handleRedirectSignIn}
                        disabled={signingIn}
                        className="text-xs font-medium text-slate-600 underline hover:text-slate-900 disabled:opacity-60 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        Use redirect sign-in
                      </button>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleEmailSubmit} className="mt-4 space-y-3">
                    {authMode === 'signup' && (
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Full name (e.g. Thabo Dlamini)"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F5C4D] focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                      />
                    )}
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email address"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F5C4D] focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                    {authMode !== 'reset' && (
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          authMode === 'signup' ? 'Create password (min 6 characters)' : 'Password'
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F5C4D] focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                      />
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={signingIn}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5C4D] px-4 py-2 text-xs font-medium text-white hover:bg-[#0c4a3e] disabled:opacity-60"
                      >
                        {authMode === 'signup' ? (
                          <UserPlus className="h-3.5 w-3.5" />
                        ) : authMode === 'reset' ? (
                          <KeyRound className="h-3.5 w-3.5" />
                        ) : (
                          <Mail className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {signingIn
                            ? 'Processing...'
                            : authMode === 'signup'
                            ? 'Create ResuMind Account'
                            : authMode === 'reset'
                            ? 'Send Reset Email'
                            : 'Sign In'}
                        </span>
                      </button>

                      {authMode === 'signin' ? (
                        <button
                          type="button"
                          onClick={() => setAuthMode('reset')}
                          className="text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline dark:hover:text-slate-200"
                        >
                          Forgot password?
                        </button>
                      ) : authMode === 'reset' ? (
                        <button
                          type="button"
                          onClick={() => setAuthMode('signin')}
                          className="text-xs font-medium text-slate-500 hover:underline"
                        >
                          Back to Sign In
                        </button>
                      ) : null}
                    </div>
                  </form>
                )}
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-200 dark:border-slate-800 dark:bg-slate-900">
                <img
                  src="/src/assets/images/hero_network_banner_1794998185414.jpg"
                  alt="Professionals collaborating in a Mbabane workspace"
                  referrerPolicy="no-referrer"
                  className="h-full max-h-[380px] w-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
