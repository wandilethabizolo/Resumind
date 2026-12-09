import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Building2,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import { useAuth, validateStrongPassword } from '../context/AuthContext';
import { AccountType } from '../types';
import { BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeSwitcher } from './ThemeSwitcher';

export const LandingView: React.FC = () => {
  const {
    firebaseUser,
    signInWithGoogle,
    signInWithGoogleRedirect,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    completePasswordReset,
    clearAuthAction,
    sendVerificationEmail,
    refreshVerificationStatus,
    authError,
    clearAuthError,
    hasAuthSession,
    retryAuth,
    logout,
    needsEmailVerification,
    pendingVerificationEmail,
    authAction,
    passwordRecoveryRequired,
  } = useAuth();

  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isEmbedded, setIsEmbedded] = useState(false);

  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Role selector for self-registration (public users can choose Job Seeker/Student or Recruiter/Company; never Admin)
  const [roleCategory, setRoleCategory] = useState<'seeker' | 'employer'>('seeker');
  const [seekerStage, setSeekerStage] = useState<'professional' | 'student'>('professional');

  // Password reset completion state
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  // Email verification state
  const [resendingEmail, setResendingEmail] = useState(false);
  const [checkingVerification, setCheckingVerification] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    try {
      setIsEmbedded(window.self !== window.top);
    } catch {
      setIsEmbedded(true);
    }
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const selectedAccountType: AccountType =
    roleCategory === 'employer' ? 'recruiter' : seekerStage;

  const activePasswordChecks = (pw: string) => ({
    minLength: pw.length >= 8,
    hasUpper: /[A-Z]/.test(pw),
    hasLower: /[a-z]/.test(pw),
    hasNumber: /\d/.test(pw),
  });

  const signupChecks = activePasswordChecks(password);
  const resetChecks = activePasswordChecks(newPassword);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.');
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
    setError('');
    setNotice('');
    clearAuthError();

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }

    if (authMode === 'signup') {
      if (fullName.trim().length < 2) {
        setError('Enter your full name (at least 2 characters).');
        return;
      }
      const pwError = validateStrongPassword(password);
      if (pwError) {
        setError(pwError);
        return;
      }
      if (password !== confirmPassword) {
        setError('Password and confirmation do not match.');
        return;
      }
    } else if (authMode === 'signin') {
      if (!password) {
        setError('Enter your password.');
        return;
      }
    }

    setSigningIn(true);
    try {
      if (authMode === 'signin') {
        await signInWithEmail(cleanEmail, password);
      } else if (authMode === 'signup') {
        const result = await signUpWithEmail(fullName.trim(), cleanEmail, password, selectedAccountType);
        if (result.requiresEmailVerification) {
          setResendCooldown(60);
          setNotice(`Verification link sent to ${cleanEmail}. Check your inbox to activate your account.`);
        }
      } else {
        await sendPasswordReset(cleanEmail);
        setNotice(
          `If an account matches ${cleanEmail}, password reset instructions have been sent to your inbox.`
        );
        setAuthMode('signin');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication request failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    clearAuthError();

    const pwError = validateStrongPassword(newPassword);
    if (pwError) {
      setError(pwError);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSigningIn(true);
    try {
      await completePasswordReset(newPassword);
      setNewPassword('');
      setConfirmNewPassword('');
      setAuthMode('signin');
      setNotice('Your password has been updated. Sign in with your new credentials.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleCheckVerification = async () => {
    setCheckingVerification(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      const verified = await refreshVerificationStatus();
      if (!verified) {
        setError(
          'Your email is not marked as verified yet. Open the verification link sent to your inbox, then click this button again.'
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to check verification status.');
    } finally {
      setCheckingVerification(false);
    }
  };

  const handleResendVerification = async () => {
    if (resendCooldown > 0) return;
    setResendingEmail(true);
    setError('');
    setNotice('');
    clearAuthError();
    try {
      await sendVerificationEmail();
      setResendCooldown(60);
      setNotice('A fresh verification email has been sent. Please check your inbox and spam folder.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to send verification email.');
    } finally {
      setResendingEmail(false);
    }
  };

  const displayError =
    error || authError || (authAction?.mode === 'error' ? authAction.message : '') || '';
  const displayNotice =
    notice || (authAction?.mode === 'verified' ? authAction.message : '') || '';

  const showPasswordResetCompletion =
    authAction?.mode === 'resetPassword' || passwordRecoveryRequired;

  const verificationEmailTarget =
    pendingVerificationEmail || firebaseUser?.email || email.trim() || 'your email address';

  const switchMode = (nextMode: 'signin' | 'signup' | 'reset') => {
    setAuthMode(nextMode);
    setError('');
    setNotice('');
    clearAuthError();
    if (authAction?.mode === 'error' || authAction?.mode === 'verified') {
      clearAuthAction();
    }
  };

  return (
    <div className="resumind-bg flex min-h-screen flex-col text-[#0F172A] dark:text-[#F1F5F9]">
      <header className="border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm dark:border-[#293548] dark:bg-[#151F30]/95">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-4">
          <a href="/" className="shrink-0">
            <BrandLogo size="md" showWordmark />
          </a>

          <div className="flex items-center gap-2.5 shrink-0">
            <ThemeSwitcher variant="compact" />
            <PWAInstallButton />
            {!needsEmailVerification && !showPasswordResetCompletion && (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={signingIn}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
              >
                {signingIn ? 'Signing in...' : 'Sign in with Google'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex flex-1 items-center">
        <section className="mx-auto w-full max-w-6xl px-6 py-10 lg:py-14">
          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
            {/* Left Column: Platform Pitch & Brand Preview */}
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                Eswatini &amp; Pan-African Professional Network
              </p>
              <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-[#0F172A] sm:text-4xl lg:text-5xl dark:text-[#F1F5F9] [text-wrap:balance]">
                Connect with peers, discover verified roles, and grow your career.
              </h1>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
                Access your professional profile, CV vault, AI job coaching, verified vacancies,
                direct messaging, and employer recruitment workspace from one secure account.
              </p>

              <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-[#293548] dark:bg-[#151F30]">
                  <UserIcon className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <p className="mt-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Job Seekers
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    CV vault, AI coaching, and verified job alerts
                  </p>
                </div>
                <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-[#293548] dark:bg-[#151F30]">
                  <Building2 className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <p className="mt-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Employers
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Publish jobs, screen applicants, and manage hiring
                  </p>
                </div>
                <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-[#293548] dark:bg-[#151F30]">
                  <ShieldCheck className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <p className="mt-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Account Security
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Email verification, 2FA TOTP, and active session controls
                  </p>
                </div>
              </div>

              <div className="mt-6 hidden lg:block">
                <div className="resumind-cover-banner relative overflow-hidden rounded-xl border border-[#E2E8F0] shadow-sm dark:border-[#293548]">
                  <img
                    src="/src/assets/images/hero_network_banner_1794998185414.jpg"
                    alt="Professionals collaborating in a Mbabane workspace"
                    referrerPolicy="no-referrer"
                    className="h-44 w-full object-cover object-center opacity-90"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-[#0B1220]/85 via-[#1E3A8A]/35 to-transparent" />
                  <div className="absolute bottom-3 left-3 right-3 flex items-center gap-3 rounded-xl border border-white/20 bg-[#0B1220]/80 p-2.5 text-white backdrop-blur-md">
                    <BrandLogo size="sm" showWordmark={false} />
                    <div className="min-w-0">
                      <p className="font-display text-xs font-bold tracking-tight text-white">
                        ResuMind Career Studio
                      </p>
                      <p className="truncate text-[11px] text-slate-200">
                        Verified vacancies, CV coaching, and regional hiring
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Unified Authentication Card */}
            <div className="lg:col-span-6">
              <div className="mx-auto w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-sm dark:border-[#293548] dark:bg-[#151F30]">
                {displayNotice && (
                  <div className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <p className="flex-1">{displayNotice}</p>
                  </div>
                )}

                {displayError && (
                  <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <p className="flex-1">{displayError}</p>
                    </div>
                    {(hasAuthSession || isEmbedded) && (
                      <div className="mt-2 flex flex-wrap items-center gap-3 pl-6">
                        {hasAuthSession && !needsEmailVerification && (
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
                        {isEmbedded && (
                          <a
                            href={typeof window !== 'undefined' ? window.location.href : '/'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold underline hover:no-underline"
                          >
                            <span>Open in new tab</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {needsEmailVerification ? (
                  /* VIEW 1: Email Verification Gate */
                  <div className="space-y-4">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]">
                      <MailCheck className="h-6 w-6" />
                    </div>
                    <div>
                      <h2 className="font-display text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        Verify your email address
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        We sent a confirmation link to{' '}
                        <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {verificationEmailTarget}
                        </span>
                        . Open the link in your inbox, then continue into your ResuMind workspace.
                      </p>
                    </div>

                    <div className="space-y-2.5 pt-1">
                      <button
                        type="button"
                        onClick={handleCheckVerification}
                        disabled={checkingVerification}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60 transition-colors"
                      >
                        {checkingVerification ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RefreshCw className="h-4 w-4" />
                        )}
                        <span>
                          {checkingVerification ? 'Checking status...' : "I've verified my email"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={handleResendVerification}
                        disabled={resendingEmail || resendCooldown > 0}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] disabled:opacity-60 transition-colors"
                      >
                        {resendingEmail
                          ? 'Sending...'
                          : resendCooldown > 0
                            ? `Resend verification email (${resendCooldown}s)`
                            : 'Resend verification email'}
                      </button>

                      <button
                        type="button"
                        onClick={() => logout()}
                        className="inline-flex w-full items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-500 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>Use a different account</span>
                      </button>
                    </div>
                  </div>
                ) : showPasswordResetCompletion ? (
                  /* VIEW 2: Complete Password Reset (from email recovery link) */
                  <form onSubmit={handleCompleteReset} className="space-y-4">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]">
                      <KeyRound className="h-6 w-6" />
                    </div>
                    <div>
                      <h2 className="font-display text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        Set a new password
                      </h2>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                        {authAction?.mode === 'resetPassword' && authAction.email
                          ? `Updating credentials for ${authAction.email}.`
                          : 'Choose a strong password for your ResuMind account.'}
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        New password
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={showNewPassword ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Create a strong password"
                          className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((v) => !v)}
                          aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        >
                          {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Confirm new password
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={showConfirmNewPassword ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={confirmNewPassword}
                          onChange={(e) => setConfirmNewPassword(e.target.value)}
                          placeholder="Re-enter your new password"
                          className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmNewPassword((v) => !v)}
                          aria-label={showConfirmNewPassword ? 'Hide confirm password' : 'Show confirm password'}
                          className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        >
                          {showConfirmNewPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <PasswordChecklist
                      checks={resetChecks}
                      passwordsMatch={Boolean(newPassword) && newPassword === confirmNewPassword}
                      showMatch={Boolean(confirmNewPassword)}
                    />

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          clearAuthAction();
                          setAuthMode('signin');
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Back to Sign In
                      </button>
                      <button
                        type="submit"
                        disabled={signingIn}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                      >
                        {signingIn && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{signingIn ? 'Updating...' : 'Update password'}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  /* VIEW 3: Primary Sign In / Create Account / Forgot Password */
                  <div>
                    {authMode === 'reset' ? (
                      <div className="mb-4 flex items-center justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                            Reset your password
                          </h2>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Receive a secure reset link via email
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => switchMode('signin')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          Sign in
                        </button>
                      </div>
                    ) : (
                      <div className="mb-5 grid grid-cols-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-1 dark:border-[#293548] dark:bg-[#0B1220]">
                        <button
                          type="button"
                          onClick={() => switchMode('signin')}
                          className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
                            authMode === 'signin'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#151F30] dark:text-[#F1F5F9]'
                              : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          Sign In
                        </button>
                        <button
                          type="button"
                          onClick={() => switchMode('signup')}
                          className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
                            authMode === 'signup'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#151F30] dark:text-[#F1F5F9]'
                              : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          Create Account
                        </button>
                      </div>
                    )}

                    <form onSubmit={handleEmailSubmit} className="space-y-3.5" noValidate>
                      {authMode === 'signup' && (
                        <>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              I am joining ResuMind as
                            </label>
                            <div className="mt-1.5 grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setRoleCategory('seeker')}
                                className={`flex items-center gap-2 rounded-xl border p-2.5 text-left transition-colors ${
                                  roleCategory === 'seeker'
                                    ? 'border-[#2563EB] bg-blue-50/70 text-[#0F172A] dark:border-[#60A5FA] dark:bg-[#60A5FA]/15 dark:text-[#F1F5F9]'
                                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600 hover:border-slate-300 dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-300'
                                }`}
                              >
                                <Briefcase className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold">Job Seeker</p>
                                  <p className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                                    Career &amp; CV coach
                                  </p>
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() => setRoleCategory('employer')}
                                className={`flex items-center gap-2 rounded-xl border p-2.5 text-left transition-colors ${
                                  roleCategory === 'employer'
                                    ? 'border-[#2563EB] bg-blue-50/70 text-[#0F172A] dark:border-[#60A5FA] dark:bg-[#60A5FA]/15 dark:text-[#F1F5F9]'
                                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600 hover:border-slate-300 dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-300'
                                }`}
                              >
                                <Building2 className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold">Recruiter</p>
                                  <p className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                                    Hire &amp; post roles
                                  </p>
                                </div>
                              </button>
                            </div>

                            {roleCategory === 'seeker' && (
                              <div className="mt-2 flex items-center gap-2 text-[11px]">
                                <span className="text-slate-500 dark:text-slate-400">Track:</span>
                                <button
                                  type="button"
                                  onClick={() => setSeekerStage('professional')}
                                  className={`rounded-md px-2 py-0.5 font-medium ${
                                    seekerStage === 'professional'
                                      ? 'bg-[#2563EB] text-white dark:bg-[#60A5FA] dark:text-[#0B1220]'
                                      : 'bg-[#F1F5F9] text-slate-600 dark:bg-[#0B1220] dark:text-slate-300'
                                  }`}
                                >
                                  Working Professional
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSeekerStage('student')}
                                  className={`rounded-md px-2 py-0.5 font-medium ${
                                    seekerStage === 'student'
                                      ? 'bg-[#2563EB] text-white dark:bg-[#60A5FA] dark:text-[#0B1220]'
                                      : 'bg-[#F1F5F9] text-slate-600 dark:bg-[#0B1220] dark:text-slate-300'
                                  }`}
                                >
                                  Student / Graduate
                                </button>
                              </div>
                            )}
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Full name
                            </label>
                            <input
                              type="text"
                              required
                              autoComplete="name"
                              value={fullName}
                              onChange={(e) => setFullName(e.target.value)}
                              placeholder="e.g., Thabo Dlamini"
                              className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                            />
                          </div>
                        </>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Email address
                        </label>
                        <input
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@company.com"
                          className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        />
                      </div>

                      {authMode !== 'reset' && (
                        <div>
                          <div className="flex items-center justify-between">
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Password
                            </label>
                            {authMode === 'signin' && (
                              <button
                                type="button"
                                onClick={() => switchMode('reset')}
                                className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                              >
                                Forgot password?
                              </button>
                            )}
                          </div>
                          <div className="relative mt-1">
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              autoComplete={
                                authMode === 'signup' ? 'new-password' : 'current-password'
                              }
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder={
                                authMode === 'signup'
                                  ? 'At least 8 characters'
                                  : 'Enter your password'
                              }
                              className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((v) => !v)}
                              aria-label={showPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                            >
                              {showPassword ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>
                      )}

                      {authMode === 'signup' && (
                        <>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Confirm password
                            </label>
                            <div className="relative mt-1">
                              <input
                                type={showConfirmPassword ? 'text' : 'password'}
                                required
                                autoComplete="new-password"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                placeholder="Re-enter your password"
                                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none focus:border-[#2563EB] focus:bg-white dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                              />
                              <button
                                type="button"
                                onClick={() => setShowConfirmPassword((v) => !v)}
                                aria-label={
                                  showConfirmPassword
                                    ? 'Hide confirm password'
                                    : 'Show confirm password'
                                }
                                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                              >
                                {showConfirmPassword ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          </div>

                          <PasswordChecklist
                            checks={signupChecks}
                            passwordsMatch={Boolean(password) && password === confirmPassword}
                            showMatch={Boolean(confirmPassword)}
                          />
                        </>
                      )}

                      <button
                        type="submit"
                        disabled={signingIn}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60 transition-colors"
                      >
                        {signingIn ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <ArrowRight className="h-4 w-4" />
                        )}
                        <span>
                          {signingIn
                            ? 'Please wait...'
                            : authMode === 'signin'
                              ? 'Sign In'
                              : authMode === 'signup'
                                ? 'Create Account'
                                : 'Send Reset Instructions'}
                        </span>
                      </button>
                    </form>

                    {authMode !== 'reset' && (
                      <>
                        <div className="my-4 flex items-center gap-3">
                          <div className="h-px flex-1 bg-[#E2E8F0] dark:bg-[#293548]" />
                          <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                            or continue with
                          </span>
                          <div className="h-px flex-1 bg-[#E2E8F0] dark:bg-[#293548]" />
                        </div>

                        <button
                          type="button"
                          onClick={handleGoogleSignIn}
                          disabled={signingIn}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] disabled:opacity-60 transition-colors"
                        >
                          <span>Continue with Google</span>
                        </button>

                        <div className="mt-3 flex items-center justify-center">
                          {isEmbedded ? (
                            <a
                              href={typeof window !== 'undefined' ? window.location.href : '/'}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]"
                            >
                              <span>Popup blocked in preview? Open in new tab</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={handleRedirectSignIn}
                              disabled={signingIn}
                              className="text-[11px] font-medium text-slate-500 underline hover:text-[#0F172A] disabled:opacity-60 dark:text-slate-400 dark:hover:text-[#F1F5F9]"
                            >
                              Use Google redirect sign-in instead
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};

const PasswordChecklist: React.FC<{
  checks: { minLength: boolean; hasUpper: boolean; hasLower: boolean; hasNumber: boolean };
  passwordsMatch: boolean;
  showMatch: boolean;
}> = ({ checks, passwordsMatch, showMatch }) => {
  const items = [
    { ok: checks.minLength, label: '8+ characters' },
    { ok: checks.hasUpper, label: 'Uppercase letter' },
    { ok: checks.hasLower, label: 'Lowercase letter' },
    { ok: checks.hasNumber, label: 'Number (0-9)' },
  ];

  return (
    <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 dark:border-[#293548] dark:bg-[#0B1220]">
      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        {items.map((item) => (
          <div
            key={item.label}
            className={`flex items-center gap-1.5 ${
              item.ok
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Check
              className={`h-3 w-3 shrink-0 ${
                item.ok ? 'opacity-100' : 'opacity-35'
              }`}
            />
            <span>{item.label}</span>
          </div>
        ))}
      </div>
      {showMatch && (
        <p
          className={`mt-1.5 border-t border-[#E2E8F0] pt-1.5 text-[11px] font-medium dark:border-[#293548] ${
            passwordsMatch
              ? 'text-emerald-700 dark:text-emerald-400'
              : 'text-red-600 dark:text-red-400'
          }`}
        >
          {passwordsMatch ? 'Passwords match' : 'Passwords do not match'}
        </p>
      )}
    </div>
  );
};
