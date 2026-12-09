import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  FileText,
  MessageSquare,
  Mic,
  Send,
  Sparkles,
  Star,
  Target,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { downloadCvDocument, uploadCvDocument } from '../lib/cvFiles';
import {
  AiInterviewSessionSummary,
  AppTab,
  CoachActionStep,
  CoachMessageItem,
  CoachThreadSummary,
  CvDocumentSummary,
  CvMatchAnalysis,
  FairUseQuota,
  JobListing,
} from '../types';

interface CareerCoachViewProps {
  initialJobId?: number | null;
  onClearInitialJobId?: () => void;
  onNavigate?: (tab: AppTab) => void;
}

const FOCUS_AREAS = [
  'Interview Strategy',
  'CV & Positioning',
  'Salary & Offer Negotiation',
  'Career Transition',
  'Networking & Outreach',
] as const;

const QUICK_COACH_PROMPTS = [
  'Audit my current CV and highlight the 3 highest-impact changes I should make today.',
  'How should I position my experience for senior roles if I lack one listed requirement?',
  'Give me a 60-second executive pitch introducing my background and strongest outcomes.',
  'Help me prepare thoughtful questions to ask the hiring manager at the end of an interview.',
];

export const CareerCoachView: React.FC<CareerCoachViewProps> = ({
  initialJobId,
  onClearInitialJobId,
  onNavigate,
}) => {
  const { user, profile, apiFetch, getAuthHeaders } = useAuth();
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<'coach' | 'cv' | 'interviews'>('coach');
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Overview state
  const [fairUse, setFairUse] = useState<FairUseQuota>({
    used: 0,
    limit: 40,
    remaining: 40,
    dailyUsed: 0,
    dailyLimit: 120,
    dailyRemaining: 120,
  });
  const [cvs, setCvs] = useState<CvDocumentSummary[]>([]);
  const [analyses, setAnalyses] = useState<CvMatchAnalysis[]>([]);
  const [interviews, setInterviews] = useState<AiInterviewSessionSummary[]>([]);
  const [openJobs, setOpenJobs] = useState<JobListing[]>([]);

  // Context selectors shared across Coach & Match
  const [selectedCvId, setSelectedCvId] = useState<number | ''>('');
  const [selectedJobId, setSelectedJobId] = useState<number | ''>(initialJobId || '');

  // Persisted AI Job Coach chat state
  const [focusArea, setFocusArea] = useState<string>('CV & Positioning');
  const [coachThreads, setCoachThreads] = useState<CoachThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const activeThreadIdRef = useRef<number | null>(null);
  activeThreadIdRef.current = activeThreadId;
  const [chatHistory, setChatHistory] = useState<CoachMessageItem[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [coachReplying, setCoachReplying] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // CV Upload & Preview state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [cvTitleInput, setCvTitleInput] = useState('');
  const [uploadingCv, setUploadingCv] = useState(false);
  const [previewCv, setPreviewCv] = useState<CvDocumentSummary | null>(null);

  // Job Match state
  const [matchMode, setMatchMode] = useState<'vacancy' | 'custom'>('vacancy');
  const [customJobTitle, setCustomJobTitle] = useState('');
  const [customJobDesc, setCustomJobDesc] = useState('');
  const [analyzingMatch, setAnalyzingMatch] = useState(false);
  const [activeAnalysis, setActiveAnalysis] = useState<CvMatchAnalysis | null>(null);
  const [copiedBulletIdx, setCopiedBulletIdx] = useState<number | null>(null);

  // Mock Interview state
  const [interviewRole, setInterviewRole] = useState('');
  const [interviewLevel, setInterviewLevel] = useState<'entry' | 'mid' | 'senior' | 'executive'>('mid');
  const [startingInterview, setStartingInterview] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [evaluatingQuestionId, setEvaluatingQuestionId] = useState<string | null>(null);
  const [followUpDrafts, setFollowUpDrafts] = useState<Record<string, string>>({});
  const [evaluatingFollowUpId, setEvaluatingFollowUpId] = useState<string | null>(null);

  const applyFairUse = useCallback((next?: Partial<FairUseQuota> | null) => {
    if (
      next &&
      typeof next.remaining === 'number' &&
      typeof next.limit === 'number' &&
      typeof next.used === 'number'
    ) {
      setFairUse({
        used: next.used,
        limit: next.limit,
        remaining: next.remaining,
        dailyUsed: typeof next.dailyUsed === 'number' ? next.dailyUsed : undefined,
        dailyLimit: typeof next.dailyLimit === 'number' ? next.dailyLimit : undefined,
        dailyRemaining: typeof next.dailyRemaining === 'number' ? next.dailyRemaining : undefined,
      });
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [overviewRes, jobsRes] = await Promise.all([
        apiFetch<{
          fairUse?: FairUseQuota;
          cvs?: CvDocumentSummary[];
          analyses?: CvMatchAnalysis[];
          interviews?: AiInterviewSessionSummary[];
          coachThreads?: CoachThreadSummary[];
          activeThreadMessages?: CoachMessageItem[];
        }>('/api/career/coach/overview'),
        apiFetch<{ jobs?: JobListing[] }>('/api/jobs'),
      ]);

      applyFairUse(overviewRes?.fairUse);
      const cvList = Array.isArray(overviewRes?.cvs) ? overviewRes.cvs : [];
      setCvs(cvList);
      setSelectedCvId((prev) => {
        if (prev && cvList.some((c) => c.id === prev)) return prev;
        const primary = cvList.find((c) => c.isPrimary) || cvList[0];
        return primary ? primary.id : '';
      });

      const analysisList = Array.isArray(overviewRes?.analyses) ? overviewRes.analyses : [];
      setAnalyses(analysisList);
      setActiveAnalysis((prev) => prev || analysisList[0] || null);

      const sessionList = Array.isArray(overviewRes?.interviews) ? overviewRes.interviews : [];
      setInterviews(sessionList);
      setActiveSessionId((prev) => prev || sessionList[0]?.id || null);

      const threadList = Array.isArray(overviewRes?.coachThreads) ? overviewRes.coachThreads : [];
      setCoachThreads(threadList);
      if (threadList.length > 0 && !activeThreadIdRef.current) {
        setActiveThreadId(threadList[0].id);
        setFocusArea(threadList[0].focusArea || 'CV & Positioning');
        setChatHistory(
          Array.isArray(overviewRes?.activeThreadMessages) ? overviewRes.activeThreadMessages : []
        );
      }

      setOpenJobs(Array.isArray(jobsRes?.jobs) ? jobsRes.jobs : []);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load AI Job Coach workspace.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, applyFairUse]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (initialJobId) {
      setSelectedJobId(initialJobId);
      setMatchMode('vacancy');
      onClearInitialJobId?.();
    }
  }, [initialJobId, onClearInitialJobId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatHistory, coachReplying]);

  const handleCvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCv(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const uploaded = await uploadCvDocument({
        file,
        title: cvTitleInput,
        isPrimary: cvs.length === 0,
        getAuthHeaders,
      });
      setCvTitleInput('');
      const msg = `Uploaded and indexed "${uploaded.title}".`;
      setStatusMsg(msg);
      showToast(msg, 'success');
      await loadAll();
      setSelectedCvId(uploaded.id);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'CV upload failed.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setUploadingCv(false);
      e.target.value = '';
    }
  };

  const handleSetPrimaryCv = async (cvId: number) => {
    setErrorMsg('');
    try {
      await apiFetch(`/api/career/cvs/${cvId}/primary`, { method: 'PATCH' });
      setStatusMsg('Primary CV updated.');
      showToast('Primary CV updated.', 'success');
      await loadAll();
      setSelectedCvId(cvId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to set primary CV.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const handleDeleteCv = async (cvId: number) => {
    setErrorMsg('');
    try {
      await apiFetch(`/api/career/cvs/${cvId}`, { method: 'DELETE' });
      if (previewCv?.id === cvId) setPreviewCv(null);
      setStatusMsg('CV deleted from your vault.');
      showToast('CV deleted from your vault.', 'info');
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to delete CV.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const handleDownloadCv = async (cv: CvDocumentSummary) => {
    setErrorMsg('');
    try {
      await downloadCvDocument({
        cvId: cv.id,
        fallbackFileName: cv.fileName,
        getAuthHeaders,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to download CV.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const handleSelectThread = async (thread: CoachThreadSummary) => {
    setLoadingThread(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ thread: CoachThreadSummary; messages: CoachMessageItem[] }>(
        `/api/career/coach/threads/${thread.id}/messages`
      );
      setActiveThreadId(thread.id);
      setFocusArea(thread.focusArea || 'CV & Positioning');
      if (thread.jobId) setSelectedJobId(thread.jobId);
      if (thread.cvDocumentId) setSelectedCvId(thread.cvDocumentId);
      setChatHistory(Array.isArray(res.messages) ? res.messages : []);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load coaching session.');
    } finally {
      setLoadingThread(false);
    }
  };

  const handleDeleteThread = async (threadId: number) => {
    setErrorMsg('');
    try {
      await apiFetch(`/api/career/coach/threads/${threadId}`, { method: 'DELETE' });
      const remaining = coachThreads.filter((t) => t.id !== threadId);
      setCoachThreads(remaining);
      showToast('Coaching session deleted.', 'info');
      if (activeThreadId === threadId) {
        if (remaining[0]) {
          await handleSelectThread(remaining[0]);
        } else {
          setActiveThreadId(null);
          setChatHistory([]);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to delete session.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const handleToggleActionStep = async (
    messageId: number | string,
    stepId: string,
    nextDone: boolean
  ) => {
    if (typeof messageId !== 'number') return;
    setChatHistory((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              actionSteps: (m.actionSteps || []).map((s) =>
                s.id === stepId ? { ...s, done: nextDone } : s
              ),
            }
          : m
      )
    );
    try {
      await apiFetch(`/api/career/coach/messages/${messageId}/steps/${encodeURIComponent(stepId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ done: nextDone }),
      });
    } catch {
      // ignore toggle sync error
    }
  };

  const handleSendCoachMessage = async (promptOverride?: string) => {
    const text = (promptOverride ?? chatInput).trim();
    if (!text || coachReplying) return;

    const tempUserId = `u-${Date.now()}`;
    const userMsg: CoachMessageItem = {
      id: tempUserId,
      role: 'user',
      text,
      actionSteps: [],
      suggestedPrompts: [],
    };
    const nextHistory = [...chatHistory, userMsg];
    setChatHistory(nextHistory);
    if (!promptOverride) setChatInput('');
    setCoachReplying(true);
    setErrorMsg('');

    try {
      const res = await apiFetch<{
        thread?: CoachThreadSummary;
        userMessage?: CoachMessageItem;
        assistantMessage?: CoachMessageItem;
        reply: string;
        actionSteps: CoachActionStep[];
        suggestedPrompts: string[];
        fairUse: FairUseQuota;
      }>('/api/career/coach/chat', {
        method: 'POST',
        body: JSON.stringify({
          threadId: activeThreadId,
          message: text,
          focusArea,
          cvDocumentId: selectedCvId || null,
          jobId: selectedJobId || null,
          history: nextHistory.slice(-10).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      applyFairUse(res?.fairUse);
      if (res?.thread) {
        setActiveThreadId(res.thread.id);
        setCoachThreads((prev) => [
          res.thread!,
          ...prev.filter((t) => t.id !== res.thread!.id),
        ]);
      }
      setChatHistory((prev) => {
        const replaced = res?.userMessage
          ? prev.map((m) => (m.id === tempUserId ? res.userMessage! : m))
          : prev;
        const assistantItem: CoachMessageItem = res?.assistantMessage || {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res?.reply || 'Coaching guidance is ready.',
          actionSteps: Array.isArray(res?.actionSteps) ? res.actionSteps : [],
          suggestedPrompts: Array.isArray(res?.suggestedPrompts) ? res.suggestedPrompts : [],
        };
        return [...replaced, assistantItem];
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'AI Coach failed to respond.');
    } finally {
      setCoachReplying(false);
    }
  };

  const handleRunJobMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setAnalyzingMatch(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const payload =
        matchMode === 'vacancy'
          ? {
              jobId: selectedJobId || undefined,
              cvDocumentId: selectedCvId || undefined,
            }
          : {
              targetJobTitle: customJobTitle.trim(),
              jobDescription: customJobDesc.trim(),
              cvDocumentId: selectedCvId || undefined,
            };

      const res = await apiFetch<{ analysis: CvMatchAnalysis; fairUse: FairUseQuota }>(
        '/api/career/match-job',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      applyFairUse(res?.fairUse);
      if (res?.analysis) {
        setActiveAnalysis(res.analysis);
        setAnalyses((prev) => [res.analysis, ...prev]);
        setStatusMsg('CV Job Match analysis complete.');
        showToast('CV Job Match analysis complete.', 'success');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Job match analysis failed.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setAnalyzingMatch(false);
    }
  };

  const handleStartMockInterview = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetJob = openJobs.find((j) => j.id === selectedJobId);
    const resolvedRole = (interviewRole.trim() || targetJob?.title || '').trim();
    if (!resolvedRole) {
      setErrorMsg('Enter a target role or select an open vacancy first.');
      return;
    }

    setStartingInterview(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ session: AiInterviewSessionSummary; fairUse: FairUseQuota }>(
        '/api/career/interviews',
        {
          method: 'POST',
          body: JSON.stringify({
            targetRole: resolvedRole,
            experienceLevel: interviewLevel,
            jobId: selectedJobId || null,
            cvDocumentId: selectedCvId || null,
          }),
        }
      );
      applyFairUse(res?.fairUse);
      if (res?.session) {
        setInterviews((prev) => [res.session, ...prev]);
        setActiveSessionId(res.session.id);
        setInterviewRole('');
        setStatusMsg('Practice interview session ready.');
        showToast('Practice interview session ready.', 'success');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to start mock interview.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setStartingInterview(false);
    }
  };

  const handleEvaluateAnswer = async (sessionId: number, questionId: string) => {
    const answer = (answerDrafts[questionId] || '').trim();
    if (answer.length < 5) {
      setErrorMsg('Write at least a few words before requesting AI feedback.');
      return;
    }
    setEvaluatingQuestionId(questionId);
    setErrorMsg('');
    try {
      const res = await apiFetch<{
        session: AiInterviewSessionSummary;
        fairUse: FairUseQuota;
      }>(`/api/career/interviews/${sessionId}/answer`, {
        method: 'POST',
        body: JSON.stringify({ questionId, answer }),
      });
      applyFairUse(res?.fairUse);
      if (res?.session) {
        setInterviews((prev) => prev.map((s) => (s.id === sessionId ? res.session : s)));
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate answer.');
    } finally {
      setEvaluatingQuestionId(null);
    }
  };

  const handleEvaluateFollowUp = async (sessionId: number, questionId: string) => {
    const followUpAnswer = (followUpDrafts[questionId] || '').trim();
    if (followUpAnswer.length < 5) {
      setErrorMsg('Write a brief follow-up answer before submitting.');
      return;
    }
    setEvaluatingFollowUpId(questionId);
    setErrorMsg('');
    try {
      const res = await apiFetch<{
        session: AiInterviewSessionSummary;
        fairUse: FairUseQuota;
      }>(`/api/career/interviews/${sessionId}/followup`, {
        method: 'POST',
        body: JSON.stringify({ questionId, followUpAnswer }),
      });
      applyFairUse(res?.fairUse);
      if (res?.session) {
        setInterviews((prev) => prev.map((s) => (s.id === sessionId ? res.session : s)));
        setFollowUpDrafts((prev) => ({ ...prev, [questionId]: '' }));
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate follow-up answer.');
    } finally {
      setEvaluatingFollowUpId(null);
    }
  };

  const activeSession = interviews.find((s) => s.id === activeSessionId) || null;
  const activeJobObj = openJobs.find((j) => j.id === selectedJobId) || null;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
        <div>
          <h1 className="font-display text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">
            AI Job Coach &amp; CV Studio
          </h1>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            Grounded in your ResuMind profile, uploaded CVs, and live vacancies ·{' '}
            <span className="font-mono tabular-nums">
              {fairUse?.remaining ?? 40}/{fairUse?.limit ?? 40} hourly ·{' '}
              {fairUse?.dailyRemaining ?? 120}/{fairUse?.dailyLimit ?? 120} daily turns left
            </span>
          </p>
        </div>

        <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-1 dark:border-[#293548] dark:bg-[#0B1220]">
          {(
            [
              { id: 'coach', label: 'AI Job Coach', icon: Compass },
              { id: 'cv', label: `CV Vault & Match (${cvs.length})`, icon: FileText },
              { id: 'interviews', label: `Mock Interviews (${interviews.length})`, icon: Mic },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  subTab === tab.id
                    ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#151F30] dark:text-[#F1F5F9]'
                    : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-300 dark:hover:text-[#F1F5F9]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-200">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-busy="true" aria-label="Loading AI Job Coach">
          <div className="space-y-4 lg:col-span-4">
            <div className="animate-pulse space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
              <div className="h-4 w-32 rounded bg-slate-200 dark:bg-[#1C293E]" />
              <div className="h-9 w-full rounded bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
              <div className="h-9 w-full rounded bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
              <div className="h-9 w-full rounded bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
            </div>
            <div className="h-40 animate-pulse rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]" />
          </div>
          <div className="flex min-h-[460px] animate-pulse flex-col justify-between rounded-xl border border-[#E2E8F0] bg-white p-5 lg:col-span-8 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="h-5 w-48 rounded bg-slate-200 dark:bg-[#1C293E]" />
            <div className="space-y-3">
              <div className="ml-auto h-12 w-2/3 rounded-xl bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
              <div className="h-20 w-3/4 rounded-xl bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
            </div>
            <div className="h-10 w-full rounded-lg bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
          </div>
        </div>
      ) : (
        <>
          {/* ============================================================== */}
          {/* TAB 1: AI JOB COACH                                            */}
          {/* ============================================================== */}
          {subTab === 'coach' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left Rail: Grounding Context */}
              <aside className="space-y-4 lg:col-span-4">
                <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                  <h2 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Coaching Context
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Choose which CV and target role your AI coach should reference.
                  </p>

                  <div className="mt-4 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-[#0F172A] dark:text-slate-300">
                        Coaching Focus
                      </label>
                      <select
                        value={focusArea}
                        onChange={(e) => setFocusArea(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        {FOCUS_AREAS.map((area) => (
                          <option key={area} value={area}>
                            {area}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-medium text-[#0F172A] dark:text-slate-300">
                          Active Resume / CV
                        </label>
                        <button
                          type="button"
                          onClick={() => setSubTab('cv')}
                          className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                        >
                          Manage CVs
                        </button>
                      </div>
                      <select
                        value={selectedCvId}
                        onChange={(e) =>
                          setSelectedCvId(e.target.value ? Number(e.target.value) : '')
                        }
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        <option value="">Profile skills &amp; summary only</option>
                        {cvs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                            {c.isPrimary ? ' (Primary)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-medium text-[#0F172A] dark:text-slate-300">
                          Target Open Vacancy (optional)
                        </label>
                        {onNavigate && (
                          <button
                            type="button"
                            onClick={() => onNavigate('jobs')}
                            className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                          >
                            Browse Jobs
                          </button>
                        )}
                      </div>
                      <select
                        value={selectedJobId}
                        onChange={(e) =>
                          setSelectedJobId(e.target.value ? Number(e.target.value) : '')
                        }
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        <option value="">General career coaching (no specific vacancy)</option>
                        {openJobs.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.title} — {j.organization.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="mt-4 border-t border-[#E2E8F0] pt-3 text-xs text-slate-500 dark:border-[#293548] dark:text-slate-400">
                    <p className="font-medium text-[#0F172A] dark:text-slate-200">
                      Signed-in Profile Snapshot
                    </p>
                    <p className="mt-1 truncate">{user?.fullName}</p>
                    <p className="truncate text-[11px]">
                      {profile?.headline || 'Professional on ResuMind'}
                    </p>
                    {cvs.length === 0 && (
                      <button
                        type="button"
                        onClick={() => setSubTab('cv')}
                        className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#2563EB] px-3 py-2 text-xs font-medium text-[#2563EB] transition-colors hover:bg-blue-50 dark:border-[#60A5FA] dark:text-[#60A5FA] dark:hover:bg-[#1C293E]"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Upload CV for Personalized Coaching
                      </button>
                    )}
                  </div>
                </section>

                {coachThreads.length > 0 && (
                  <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        Saved Coaching Sessions
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveThreadId(null);
                          setChatHistory([]);
                        }}
                        className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                      >
                        + New Session
                      </button>
                    </div>
                    <div className="mt-2.5 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                      {coachThreads.slice(0, 8).map((th) => (
                        <div
                          key={th.id}
                          className={`flex items-center justify-between gap-2 py-2 ${
                            activeThreadId === th.id
                              ? 'text-[#2563EB] dark:text-[#60A5FA]'
                              : 'text-[#0F172A] dark:text-[#F1F5F9]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectThread(th)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <p className="truncate text-xs font-medium">{th.title}</p>
                            <p className="truncate text-[10px] text-slate-400">
                              {th.focusArea} · {new Date(th.updatedAt).toLocaleDateString()}
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteThread(th.id)}
                            aria-label={`Delete coaching thread ${th.title}`}
                            className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Quick Coaching Prompts
                  </h2>
                  <div className="mt-2.5 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                    {QUICK_COACH_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={coachReplying}
                        onClick={() => handleSendCoachMessage(prompt)}
                        className="flex w-full items-start justify-between gap-2 py-2.5 text-left text-xs text-slate-700 transition-colors hover:text-[#2563EB] disabled:opacity-50 dark:text-slate-300 dark:hover:text-[#60A5FA]"
                      >
                        <span>{prompt}</span>
                        <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-60" />
                      </button>
                    ))}
                  </div>
                </section>
              </aside>

              {/* Main Conversation Panel */}
              <section className="flex min-h-[540px] flex-col overflow-hidden rounded-xl border border-[#E2E8F0] bg-white lg:col-span-8 dark:border-[#293548] dark:bg-[#151F30]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] px-5 py-3.5 dark:border-[#293548]">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                    <div>
                      <h2 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {focusArea} Session
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {activeJobObj
                          ? `Target: ${activeJobObj.title} at ${activeJobObj.organization.name}`
                          : 'General career & job readiness guidance'}
                      </p>
                    </div>
                  </div>
                  {(chatHistory.length > 0 || activeThreadId) && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveThreadId(null);
                        setChatHistory([]);
                      }}
                      className="rounded-md border border-[#E2E8F0] px-2.5 py-1 text-xs text-slate-600 transition-colors hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-slate-300 dark:hover:bg-[#1C293E]"
                    >
                      New Session
                    </button>
                  )}
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-5">
                  {loadingThread ? (
                    <div className="space-y-4 py-4" aria-busy="true" aria-label="Loading coaching session">
                      <div className="ml-auto h-12 w-2/3 animate-pulse rounded-xl bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
                      <div className="h-24 w-4/5 animate-pulse rounded-xl bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
                      <div className="ml-auto h-10 w-1/2 animate-pulse rounded-xl bg-[#F1F5F9] dark:bg-[#1C293E]/70" />
                    </div>
                  ) : chatHistory.length === 0 ? (
                    <div className="mx-auto max-w-lg py-10 text-center">
                      <MessageSquare className="mx-auto h-7 w-7 text-slate-400" />
                      <h3 className="mt-3 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        Ask your AI Job Coach anything about your next move
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Get tailored resume bullet rewrites, gap mitigation strategies, salary
                        negotiation scripts, or interview preparation grounded in your uploaded CV,
                        work history, and match reports.
                      </p>
                    </div>
                  ) : (
                    chatHistory.map((msg) => (
                      <div
                        key={String(msg.id)}
                        className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-xl px-4 py-3 text-xs leading-relaxed ${
                            msg.role === 'user'
                              ? 'bg-[#2563EB] text-white dark:bg-[#60A5FA] dark:text-[#0B1220]'
                              : 'border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]'
                          }`}
                        >
                          <p className="whitespace-pre-wrap">{msg.text}</p>

                          {Array.isArray(msg.actionSteps) && msg.actionSteps.length > 0 && (
                            <div className="mt-3 border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                Recommended Action Steps
                              </p>
                              <ul className="mt-1.5 space-y-1.5">
                                {msg.actionSteps.map((rawStep, idx) => {
                                  const stepObj: CoachActionStep =
                                    typeof rawStep === 'string'
                                      ? { id: `step-${idx}`, text: rawStep, done: false }
                                      : rawStep;
                                  return (
                                    <li key={stepObj.id} className="flex items-start gap-2">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(stepObj.done)}
                                        onChange={(e) =>
                                          handleToggleActionStep(msg.id, stepObj.id, e.target.checked)
                                        }
                                        disabled={typeof msg.id !== 'number'}
                                        className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-[#E2E8F0] text-[#2563EB] focus:ring-[#2563EB] dark:border-[#293548] dark:text-[#60A5FA]"
                                      />
                                      <span
                                        className={
                                          stepObj.done
                                            ? 'line-through opacity-60'
                                            : ''
                                        }
                                      >
                                        {stepObj.text}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          )}

                          {Array.isArray(msg.suggestedPrompts) && msg.suggestedPrompts.length > 0 && (
                            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
                              {msg.suggestedPrompts.map((followUp) => (
                                <button
                                  key={followUp}
                                  type="button"
                                  disabled={coachReplying}
                                  onClick={() => handleSendCoachMessage(followUp)}
                                  className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-left text-[11px] font-medium text-[#0F172A] transition-colors hover:border-[#2563EB] hover:text-[#2563EB] dark:border-[#293548] dark:bg-[#151F30] dark:text-slate-200 dark:hover:border-[#60A5FA] dark:hover:text-[#60A5FA]"
                                >
                                  {followUp}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )}

                  {coachReplying && (
                    <div className="flex justify-start">
                      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-slate-500 dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-400">
                        Reviewing your background and formulating coaching advice...
                      </div>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSendCoachMessage();
                  }}
                  className="flex items-center gap-2 border-t border-[#E2E8F0] p-3 dark:border-[#293548]"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Ask for CV improvements, interview strategy, or career advice..."
                    className="flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                  <button
                    type="submit"
                    disabled={coachReplying || chatInput.trim().length < 2}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-50 dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] whitespace-nowrap shrink-0"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Ask Coach
                  </button>
                </form>
              </section>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 2: CV VAULT & JOB MATCH ANALYZER                           */}
          {/* ============================================================== */}
          {subTab === 'cv' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left: CV Upload & Vault */}
              <div className="space-y-4 lg:col-span-5">
                <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                  <h2 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Upload Resume or CV
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Supports PDF, DOCX, TXT, or Markdown up to 10 MB. Stored securely for one-click
                    job applications and AI job matching.
                  </p>

                  <div className="mt-4 space-y-3">
                    <input
                      type="text"
                      value={cvTitleInput}
                      onChange={(e) => setCvTitleInput(e.target.value)}
                      placeholder="CV label (optional, e.g. Backend Engineering CV)"
                      className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                      onChange={handleCvUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingCv}
                      onClick={() => fileInputRef.current?.click()}
                      className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[#2563EB] bg-blue-50/50 px-4 py-3 text-xs font-medium text-[#2563EB] transition-colors hover:bg-blue-50 disabled:opacity-60 dark:border-[#60A5FA] dark:bg-[#1C293E]/60 dark:text-[#60A5FA] dark:hover:bg-[#1C293E]"
                    >
                      <Upload className="h-4 w-4" />
                      {uploadingCv ? 'Uploading & extracting text...' : 'Choose PDF, DOCX, or TXT CV'}
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
                  <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5 dark:border-[#293548]">
                    <h2 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      Your CV Vault
                    </h2>
                    <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {cvs.length}
                    </span>
                  </div>

                  {cvs.length === 0 ? (
                    <p className="p-6 text-xs text-slate-500 dark:text-slate-400">
                      No CV uploaded yet. Upload your resume above to unlock one-click applications
                      and AI job match scoring.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                      {cvs.map((cv) => (
                        <div key={cv.id} className="space-y-2 p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                                {cv.title}
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                {cv.fileName} ·{' '}
                                <span className="font-mono tabular-nums">
                                  {Math.max(1, Math.round(cv.fileSize / 1024))} KB
                                </span>
                                {cv.isPrimary && (
                                  <span className="font-medium text-[#2563EB] dark:text-[#60A5FA]">
                                    {' · '}Primary CV
                                  </span>
                                )}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            {!cv.isPrimary && (
                              <button
                                type="button"
                                onClick={() => handleSetPrimaryCv(cv.id)}
                                className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] px-2 py-1 font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                              >
                                <Star className="h-3 w-3" />
                                Set Primary
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDownloadCv(cv)}
                              className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] px-2 py-1 font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                            >
                              <Download className="h-3 w-3" />
                              Download
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewCv((curr) => (curr?.id === cv.id ? null : cv))
                              }
                              className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] px-2 py-1 font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                            >
                              <FileText className="h-3 w-3" />
                              {previewCv?.id === cv.id ? 'Hide Text' : 'View Extract'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCv(cv.id)}
                              className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/40"
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {previewCv && (
                  <section className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2 dark:border-[#293548]">
                      <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        Extracted Text — {previewCv.title}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setPreviewCv(null)}
                        className="text-xs text-slate-500 hover:underline dark:text-slate-400"
                      >
                        Close
                      </button>
                    </div>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {previewCv.extractedText}
                    </pre>
                  </section>
                )}
              </div>

              {/* Right: Job Match Analyzer & Results */}
              <div className="space-y-4 lg:col-span-7">
                <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        Analyze CV Against a Job Vacancy
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Measure skill alignment, identify missing evidence, and generate tailored CV
                        bullet points.
                      </p>
                    </div>
                    <div className="flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-1 dark:border-[#293548] dark:bg-[#0B1220]">
                      <button
                        type="button"
                        onClick={() => setMatchMode('vacancy')}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          matchMode === 'vacancy'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#151F30] dark:text-[#F1F5F9]'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        Open Vacancy
                      </button>
                      <button
                        type="button"
                        onClick={() => setMatchMode('custom')}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          matchMode === 'custom'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#151F30] dark:text-[#F1F5F9]'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        Custom Job Text
                      </button>
                    </div>
                  </div>

                  <form onSubmit={handleRunJobMatch} className="mt-4 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        CV to Evaluate
                      </label>
                      <select
                        value={selectedCvId}
                        onChange={(e) =>
                          setSelectedCvId(e.target.value ? Number(e.target.value) : '')
                        }
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        <option value="">Use Primary CV / Profile</option>
                        {cvs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title} ({c.fileName})
                          </option>
                        ))}
                      </select>
                    </div>

                    {matchMode === 'vacancy' ? (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Target Open Vacancy
                        </label>
                        <select
                          required
                          value={selectedJobId}
                          onChange={(e) =>
                            setSelectedJobId(e.target.value ? Number(e.target.value) : '')
                          }
                          className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        >
                          <option value="">Select a job vacancy...</option>
                          {openJobs.map((j) => (
                            <option key={j.id} value={j.id}>
                              {j.title} — {j.organization.name} ({j.location})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <>
                        <input
                          type="text"
                          required
                          value={customJobTitle}
                          onChange={(e) => setCustomJobTitle(e.target.value)}
                          placeholder="Target Role Title (e.g. Senior Systems Analyst)"
                          className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        />
                        <textarea
                          rows={4}
                          required
                          value={customJobDesc}
                          onChange={(e) => setCustomJobDesc(e.target.value)}
                          placeholder="Paste the job description and key requirements here..."
                          className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                        />
                      </>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={analyzingMatch}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                      >
                        <Target className="h-3.5 w-3.5" />
                        {analyzingMatch ? 'Analyzing Match...' : 'Run Job Match Analysis'}
                      </button>
                    </div>
                  </form>
                </section>

                {activeAnalysis && (
                  <section className="space-y-4 rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
                      <div>
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Match Report</p>
                        <h3 className="text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                          {activeAnalysis.targetJobTitle}
                        </h3>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                          {new Date(activeAnalysis.createdAt).toLocaleString()}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-2xl font-bold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
                          {activeAnalysis.matchScore}%
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Alignment Score</p>
                      </div>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#F1F5F9] dark:bg-[#0B1220]">
                      <div
                        className="h-full bg-[#2563EB] transition-all dark:bg-[#60A5FA]"
                        style={{ width: `${activeAnalysis.matchScore}%` }}
                      />
                    </div>

                    <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                      {activeAnalysis.summary}
                    </p>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Matched Strengths
                        </h4>
                        <ul className="mt-2 space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                          {(activeAnalysis.strengths || []).map((item, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Gaps &amp; Missing Evidence
                        </h4>
                        <ul className="mt-2 space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                          {(activeAnalysis.weaknesses || []).map((item, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {(activeAnalysis.tailoredBullets || []).length > 0 && (
                      <div className="border-t border-[#E2E8F0] pt-4 dark:border-[#293548]">
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Tailored CV Bullets to Add
                        </h4>
                        <div className="mt-2 space-y-2">
                          {(activeAnalysis.tailoredBullets || []).map((bullet, idx) => (
                            <div
                              key={idx}
                              className="flex items-start justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-slate-700 dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-300"
                            >
                              <span>{bullet}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(bullet);
                                  setCopiedBulletIdx(idx);
                                  window.setTimeout(() => setCopiedBulletIdx(null), 1500);
                                }}
                                aria-label="Copy tailored CV bullet"
                                className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-[#1C293E]"
                              >
                                {copiedBulletIdx === idx ? (
                                  <Check className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(activeAnalysis.recommendations || []).length > 0 && (
                      <div className="border-t border-[#E2E8F0] pt-4 dark:border-[#293548]">
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Next Steps Before Applying
                        </h4>
                        <ul className="mt-2 space-y-1 text-xs text-slate-700 dark:text-slate-300">
                          {(activeAnalysis.recommendations || []).map((rec, idx) => (
                            <li key={idx}>• {rec}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#E2E8F0] pt-3 dark:border-[#293548]">
                      <button
                        type="button"
                        onClick={() => {
                          if (activeAnalysis.jobId) setSelectedJobId(activeAnalysis.jobId);
                          setSubTab('coach');
                          handleSendCoachMessage(
                            `Based on my recent CV match analysis for "${activeAnalysis.targetJobTitle}" (score ${activeAnalysis.matchScore}%), help me address the top gaps in my cover note and interview answers.`
                          );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB] px-3 py-1.5 text-xs font-medium text-[#2563EB] hover:bg-blue-50 dark:border-[#60A5FA] dark:text-[#60A5FA] dark:hover:bg-[#60A5FA]/10"
                      >
                        <Compass className="h-3.5 w-3.5" />
                        Coach Me on These Gaps
                      </button>
                    </div>
                  </section>
                )}

                {analyses.length > 1 && (
                  <section className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Recent Job Match Reports
                    </h3>
                    <div className="mt-2 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                      {analyses.slice(0, 6).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setActiveAnalysis(item)}
                          className="flex w-full items-center justify-between gap-3 py-2 text-left text-xs hover:text-[#2563EB] dark:hover:text-[#60A5FA]"
                        >
                          <span className="truncate font-medium">{item.targetJobTitle}</span>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {item.matchScore}% · {new Date(item.createdAt).toLocaleDateString()}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 3: MOCK INTERVIEWS                                         */}
          {/* ============================================================== */}
          {subTab === 'interviews' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <aside className="space-y-4 lg:col-span-4">
                <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                  <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Start Mock Interview
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Practice realistic behavioral and technical questions tailored to your target
                    role and CV.
                  </p>
                  <form onSubmit={handleStartMockInterview} className="mt-4 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Target Role
                      </label>
                      <input
                        type="text"
                        value={interviewRole}
                        onChange={(e) => setInterviewRole(e.target.value)}
                        placeholder={activeJobObj?.title || 'e.g. Full-Stack Engineer'}
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Experience Level
                      </label>
                      <select
                        value={interviewLevel}
                        onChange={(e) =>
                          setInterviewLevel(
                            e.target.value as 'entry' | 'mid' | 'senior' | 'executive'
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        <option value="entry">Entry</option>
                        <option value="mid">Mid</option>
                        <option value="senior">Senior</option>
                        <option value="executive">Executive</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Ground with Vacancy (optional)
                      </label>
                      <select
                        value={selectedJobId}
                        onChange={(e) =>
                          setSelectedJobId(e.target.value ? Number(e.target.value) : '')
                        }
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      >
                        <option value="">None</option>
                        {openJobs.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.title} — {j.organization.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={startingInterview}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                    >
                      <Briefcase className="h-3.5 w-3.5" />
                      {startingInterview ? 'Generating 5 Questions...' : 'Begin Practice Session'}
                    </button>
                  </form>
                </section>

                <section className="rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
                  <div className="border-b border-[#E2E8F0] px-5 py-3 dark:border-[#293548]">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Practice Sessions
                    </h3>
                  </div>
                  {interviews.length === 0 ? (
                    <p className="p-5 text-xs text-slate-500 dark:text-slate-400">
                      No interview sessions yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                      {interviews.map((sess) => (
                        <button
                          key={sess.id}
                          type="button"
                          onClick={() => setActiveSessionId(sess.id)}
                          className={`block w-full px-5 py-3 text-left text-xs transition-colors ${
                            activeSessionId === sess.id
                              ? 'bg-blue-50/70 dark:bg-[#60A5FA]/15'
                              : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]'
                          }`}
                        >
                          <p className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                            {sess.targetRole}
                          </p>
                          <p className="mt-0.5 text-[11px] capitalize text-slate-500 dark:text-slate-400">
                            {sess.experienceLevel} · {sess.status} ·{' '}
                            <span className="font-mono tabular-nums">
                              {sess.questions.filter((q) => Boolean(q.answer)).length}/
                              {sess.questions.length} answered
                            </span>
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </aside>

              <section className="space-y-4 lg:col-span-8">
                {!activeSession ? (
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-10 text-center dark:border-[#293548] dark:bg-[#151F30]">
                    <Mic className="mx-auto h-7 w-7 text-slate-400" />
                    <h3 className="mt-3 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      No Mock Interview Selected
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Start a practice session on the left to generate custom interview questions
                      and receive structured AI coaching on every answer.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4 rounded-xl border border-[#E2E8F0] bg-white p-5 dark:border-[#293548] dark:bg-[#151F30]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
                      <div>
                        <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                          {activeSession.targetRole}
                        </h2>
                        <p className="text-xs capitalize text-slate-500 dark:text-slate-400">
                          {activeSession.experienceLevel} level · {activeSession.status}
                        </p>
                      </div>
                      <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                        {activeSession.questions.filter((q) => Boolean(q.answer)).length}/
                        {activeSession.questions.length} evaluated
                      </span>
                    </div>

                    {activeSession.overallFeedback && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]">
                        {activeSession.overallFeedback}
                      </div>
                    )}

                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                      {activeSession.questions.map((q, idx) => (
                        <div key={q.id} className="space-y-3 py-4 first:pt-1 last:pb-0">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#2563EB] dark:text-[#60A5FA]">
                                Q{idx + 1} · {q.category}
                              </p>
                              <p className="mt-1 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                                {q.question}
                              </p>
                            </div>
                            {typeof q.score === 'number' && (
                              <span className="shrink-0 font-mono text-xs font-bold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
                                {q.score}/10
                              </span>
                            )}
                          </div>

                          {q.evaluation ? (
                            <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs dark:border-[#293548] dark:bg-[#0B1220]">
                              <p className="text-slate-600 dark:text-slate-400">
                                <strong>Your Answer:</strong> {q.answer}
                              </p>
                              <p className="text-[#0F172A] dark:text-[#F1F5F9]">
                                <strong>AI Feedback:</strong> {q.evaluation}
                              </p>
                              {q.improvements && q.improvements.length > 0 && (
                                <ul className="space-y-1 text-slate-600 dark:text-slate-300">
                                  {q.improvements.map((tip, tIdx) => (
                                    <li key={tIdx}>• {tip}</li>
                                  ))}
                                </ul>
                              )}

                              {q.followUpQuestion && (
                                <div className="mt-2 border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
                                  <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                                    Follow-Up Probe
                                  </p>
                                  <p className="mt-1 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                                    {q.followUpQuestion}
                                  </p>
                                  {q.followUpFeedback ? (
                                    <div className="mt-2 space-y-1 text-slate-700 dark:text-slate-300">
                                      <p>
                                        <strong>Your Follow-Up:</strong> {q.followUpAnswer}
                                      </p>
                                      <p>
                                        <strong>Updated Coaching Note:</strong> {q.followUpFeedback}
                                      </p>
                                    </div>
                                  ) : (
                                    <div className="mt-2 space-y-2">
                                      <textarea
                                        rows={2}
                                        value={followUpDrafts[q.id] || ''}
                                        onChange={(e) =>
                                          setFollowUpDrafts((prev) => ({
                                            ...prev,
                                            [q.id]: e.target.value,
                                          }))
                                        }
                                        placeholder="Respond to the interviewer's follow-up probe with specific metrics or actions..."
                                        className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                                      />
                                      <div className="flex justify-end">
                                        <button
                                          type="button"
                                          disabled={evaluatingFollowUpId === q.id}
                                          onClick={() =>
                                            handleEvaluateFollowUp(activeSession.id, q.id)
                                          }
                                          className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                                        >
                                          {evaluatingFollowUpId === q.id
                                            ? 'Evaluating Follow-Up...'
                                            : 'Submit Follow-Up'}
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <textarea
                                rows={3}
                                value={answerDrafts[q.id] || ''}
                                onChange={(e) =>
                                  setAnswerDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                                }
                                placeholder="Structure your answer using Situation, Task, Action, and measurable Result..."
                                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                              />
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  disabled={evaluatingQuestionId === q.id}
                                  onClick={() => handleEvaluateAnswer(activeSession.id, q.id)}
                                  className="rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                                >
                                  {evaluatingQuestionId === q.id
                                    ? 'Evaluating Answer...'
                                    : 'Submit & Evaluate'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
};
