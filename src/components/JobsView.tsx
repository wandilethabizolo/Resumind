import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Calendar,
  CheckCircle2,
  Compass,
  Flag,
  Search,
  Sparkles,
  Target,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { downloadCalendarInvite, uploadCvDocument } from '../lib/cvFiles';
import { CvDocumentSummary, CvMatchAnalysis, JobListing } from '../types';
import { ReportModal } from './ReportModal';

interface ApplicationHistoryItem {
  id: number;
  fromStage: string;
  toStage: string;
  createdAt: string;
}

interface CandidateInterviewItem {
  id: number;
  applicationId: number;
  interviewType: string;
  scheduledAt: string;
  locationOrLink: string;
  notes: string;
  status: string;
}

interface MyApplication {
  id: number;
  jobId: number;
  stage: string;
  coverLetter: string;
  createdAt: string;
  updatedAt: string;
  history?: ApplicationHistoryItem[];
  interviews?: CandidateInterviewItem[];
  job: {
    id: number;
    title: string;
    location: string;
    country: string;
    workArrangement: string;
  };
  organization: {
    id: number;
    name: string;
    verified: boolean;
  };
}

interface JobsViewProps {
  initialQuery?: string;
  onClearInitialQuery?: () => void;
  onOpenCoach?: (jobId: number) => void;
}

export const JobsView: React.FC<JobsViewProps> = ({
  initialQuery,
  onClearInitialQuery,
  onOpenCoach,
}) => {
  const { apiFetch, getAuthHeaders, user, profile } = useAuth();
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<'discover' | 'saved' | 'applications'>('discover');
  const [jobs, setJobs] = useState<JobListing[]>([]);
  const [selectedJob, setSelectedJob] = useState<JobListing | null>(null);
  const [myApps, setMyApps] = useState<MyApplication[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [q, setQ] = useState(initialQuery || '');

  useEffect(() => {
    if (initialQuery) {
      setQ(initialQuery);
      onClearInitialQuery?.();
    }
  }, [initialQuery, onClearInitialQuery]);

  const [country, setCountry] = useState('');
  const [workArrangement, setWorkArrangement] = useState('');
  const [employmentType, setEmploymentType] = useState('');
  const [experienceLevel, setExperienceLevel] = useState('');
  const [postedWithin, setPostedWithin] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  // Apply Modal & Candidate CV/Match state
  const [applyJob, setApplyJob] = useState<JobListing | null>(null);
  const [coverLetter, setCoverLetter] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [reportJobId, setReportJobId] = useState<number | null>(null);
  const [myCvs, setMyCvs] = useState<CvDocumentSummary[]>([]);
  const [selectedCvId, setSelectedCvId] = useState<number | ''>('');
  const [uploadingCv, setUploadingCv] = useState(false);
  const [draftingCoverNote, setDraftingCoverNote] = useState(false);
  const [analyzingMatchJobId, setAnalyzingMatchJobId] = useState<number | null>(null);
  const [matchByJobId, setMatchByJobId] = useState<Record<number, CvMatchAnalysis>>({});
  const cvFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (country) qs.set('country', country);
      if (workArrangement) qs.set('workArrangement', workArrangement);
      if (employmentType) qs.set('employmentType', employmentType);
      if (experienceLevel) qs.set('experienceLevel', experienceLevel);
      if (postedWithin) qs.set('postedWithin', postedWithin);
      if (verifiedOnly) qs.set('verifiedOnly', 'true');

      const [jobsRes, appsRes, cvsRes] = await Promise.all([
        apiFetch<{ jobs: JobListing[] }>(`/api/jobs?${qs.toString()}`),
        apiFetch<{ applications: MyApplication[] }>('/api/jobs/applications/me'),
        apiFetch<{ cvs: CvDocumentSummary[] }>('/api/career/cvs').catch(() => ({ cvs: [] })),
      ]);
      const list = jobsRes.jobs || [];
      setJobs(list);
      setSelectedJob((prev) => list.find((j) => j.id === prev?.id) || list[0] || null);
      setMyApps(appsRes.applications || []);
      const cvList = cvsRes.cvs || [];
      setMyCvs(cvList);
      setSelectedCvId((prev) => {
        if (prev && cvList.some((c) => c.id === prev)) return prev;
        const primary = cvList.find((c) => c.isPrimary) || cvList[0];
        return primary ? primary.id : '';
      });
    } finally {
      setLoading(false);
    }
  }, [apiFetch, country, employmentType, experienceLevel, postedWithin, q, verifiedOnly, workArrangement]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (!applyJob) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setApplyJob(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyJob]);

  const handleToggleSave = async (jobId: number) => {
    const target = jobs.find((j) => j.id === jobId) || selectedJob;
    const prevSaved = Boolean(target?.isSaved);
    const nextSaved = !prevSaved;

    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, isSaved: nextSaved } : j))
    );
    setSelectedJob((prev) =>
      prev && prev.id === jobId ? { ...prev, isSaved: nextSaved } : prev
    );

    try {
      await apiFetch(`/api/jobs/${jobId}/save`, { method: 'POST' });
      showToast(nextSaved ? 'Job saved.' : 'Removed from saved jobs.', 'success');
    } catch (err: unknown) {
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, isSaved: prevSaved } : j))
      );
      setSelectedJob((prev) =>
        prev && prev.id === jobId ? { ...prev, isSaved: prevSaved } : prev
      );
      showToast(err instanceof Error ? err.message : 'Unable to update saved job', 'error');
    }
  };

  const handleApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyJob) return;
    setSubmitting(true);
    setMessage('');
    try {
      await apiFetch(`/api/jobs/${applyJob.id}/apply`, {
        method: 'POST',
        body: JSON.stringify({
          cvDocumentId: selectedCvId ? Number(selectedCvId) : null,
          coverLetter,
        }),
      });
      setApplyJob(null);
      setCoverLetter('');
      setMessage('Application submitted successfully.');
      showToast('Application submitted successfully.', 'success');
      await loadJobs();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to submit application';
      setMessage(msg);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUploadInlineCv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCv(true);
    setMessage('');
    try {
      const uploaded = await uploadCvDocument({
        file,
        isPrimary: myCvs.length === 0,
        getAuthHeaders,
      });
      setMyCvs((prev) => [uploaded, ...prev]);
      setSelectedCvId(uploaded.id);
      const msg = `Uploaded "${uploaded.title}" and attached to your application.`;
      setMessage(msg);
      showToast(msg, 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to upload CV';
      setMessage(msg);
      showToast(msg, 'error');
    } finally {
      setUploadingCv(false);
      e.target.value = '';
    }
  };

  const handleAnalyzeJobMatch = async (jobId: number) => {
    setAnalyzingMatchJobId(jobId);
    setMessage('');
    try {
      const res = await apiFetch<{ analysis: CvMatchAnalysis }>('/api/career/match-job', {
        method: 'POST',
        body: JSON.stringify({
          jobId,
          cvDocumentId: selectedCvId || null,
        }),
      });
      setMatchByJobId((prev) => ({ ...prev, [jobId]: res.analysis }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to analyze job match';
      setMessage(msg);
      showToast(msg, 'error');
    } finally {
      setAnalyzingMatchJobId(null);
    }
  };

  const handleDraftCoverNote = async (jobId: number) => {
    setDraftingCoverNote(true);
    setMessage('');
    try {
      const res = await apiFetch<{ coverNote: string }>('/api/career/cover-letter', {
        method: 'POST',
        body: JSON.stringify({
          jobId,
          cvDocumentId: selectedCvId || null,
        }),
      });
      setCoverLetter(res.coverNote);
      showToast('Cover note drafted.', 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to draft cover note';
      setMessage(msg);
      showToast(msg, 'error');
    } finally {
      setDraftingCoverNote(false);
    }
  };

  const handleWithdraw = async (appId: number) => {
    try {
      await apiFetch(`/api/jobs/applications/${appId}/withdraw`, { method: 'POST' });
      showToast('Application withdrawn.', 'info');
      await loadJobs();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to withdraw application', 'error');
    }
  };

  const displayedJobs = subTab === 'saved' ? jobs.filter((j) => j.isSaved) : jobs;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
        <div>
          <h1 className="font-display text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">
            Jobs & Opportunities
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Search verified openings across Eswatini, SADC, and remote teams.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-1 dark:bg-[#151F30]">
          {(['discover', 'saved', 'applications'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSubTab(tab)}
              className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                subTab === tab
                  ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#1C293E] dark:text-[#F1F5F9]'
                  : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
              }`}
            >
              {tab === 'applications'
                ? `My Applications (${myApps.length})`
                : tab === 'saved'
                ? `Saved (${jobs.filter((j) => j.isSaved).length})`
                : 'Discover Jobs'}
            </button>
          ))}
        </div>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
          {message}
        </div>
      )}

      {subTab === 'applications' ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
          {myApps.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              You have not applied to any roles yet. Explore open opportunities to get started.
            </p>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {myApps.map((app) => (
                <div key={app.id} className="space-y-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {app.job.title}
                        </h3>
                        {app.organization.verified && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {app.organization.name} · {app.job.location}, {app.job.country} ·{' '}
                        <span className="capitalize">{app.job.workArrangement}</span>
                      </p>
                      <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                        Applied {new Date(app.createdAt).toLocaleDateString()} · Stage:{' '}
                        <strong className="uppercase text-[#0F172A] dark:text-[#F1F5F9]">
                          {app.stage}
                        </strong>
                      </p>
                    </div>
                    {!['offer', 'hired', 'rejected', 'withdrawn'].includes(app.stage) && (
                      <button
                        type="button"
                        onClick={() => handleWithdraw(app.id)}
                        className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                      >
                        Withdraw Application
                      </button>
                    )}
                  </div>

                  {app.interviews && app.interviews.length > 0 && (
                    <div className="space-y-2 border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#2563EB] dark:text-[#60A5FA]">
                        Scheduled Interviews
                      </p>
                      <div className="space-y-1.5">
                        {app.interviews.map((iv) => (
                          <div
                            key={iv.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-[#293548] dark:bg-[#0B1220]"
                          >
                            <div>
                              <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                                {new Date(iv.scheduledAt).toLocaleString()} ·{' '}
                                <span className="capitalize">
                                  {iv.interviewType.replace('_', ' ')}
                                </span>{' '}
                                ({iv.status})
                              </p>
                              {iv.locationOrLink && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {iv.locationOrLink}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                downloadCalendarInvite({
                                  url: `/api/jobs/interviews/${iv.id}/ics`,
                                  fallbackFileName: `resumind-interview-${iv.id}.ics`,
                                  getAuthHeaders,
                                }).catch((err: unknown) =>
                                  setMessage(
                                    err instanceof Error
                                      ? err.message
                                      : 'Unable to download calendar invite'
                                  )
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-[#2563EB] px-2.5 py-1 text-[11px] font-medium text-[#2563EB] transition-colors hover:bg-blue-50 dark:border-[#60A5FA] dark:text-[#60A5FA] dark:hover:bg-[#1C293E]"
                            >
                              <Calendar className="h-3 w-3" />
                              Add to Calendar (.ics)
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {app.history && app.history.length > 0 && (
                    <div className="border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        Stage Progress
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                        {app.history.map((step, idx) => (
                          <span key={step.id} className="inline-flex items-center gap-1.5">
                            {idx > 0 && <span className="text-slate-400" aria-hidden="true">-&gt;</span>}
                            <span className="font-medium capitalize text-[#0F172A] dark:text-[#F1F5F9]">
                              {step.toStage}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                              ({new Date(step.createdAt).toLocaleDateString()})
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Filter Bar */}
          <div className="space-y-2.5 rounded-xl border border-[#E2E8F0] bg-white p-3 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
              <div className="relative lg:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Role, skill, or organization..."
                  className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-9 pr-8 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
                {q.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setQ('')}
                    aria-label="Clear job search"
                    className="absolute right-2 top-2 rounded p-0.5 text-slate-400 hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              >
                <option value="">All Countries</option>
                <option value="Eswatini">Eswatini</option>
                <option value="South Africa">South Africa</option>
                <option value="Botswana">Botswana</option>
                <option value="Remote / Global">Remote / Global</option>
              </select>
              <select
                value={workArrangement}
                onChange={(e) => setWorkArrangement(e.target.value)}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              >
                <option value="">All Arrangements</option>
                <option value="remote">Remote</option>
                <option value="hybrid">Hybrid</option>
                <option value="onsite">Onsite</option>
              </select>
              <select
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value)}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              >
                <option value="">All Types</option>
                <option value="full-time">Full-time</option>
                <option value="part-time">Part-time</option>
                <option value="contract">Contract</option>
                <option value="internship">Internship</option>
              </select>
              <select
                value={experienceLevel}
                onChange={(e) => setExperienceLevel(e.target.value)}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              >
                <option value="">All Levels</option>
                <option value="entry">Entry</option>
                <option value="mid">Mid</option>
                <option value="senior">Senior</option>
                <option value="executive">Executive</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E8F0] pt-2 text-xs dark:border-[#293548]">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-2 text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={verifiedOnly}
                    onChange={(e) => setVerifiedOnly(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#E2E8F0] text-[#2563EB] focus:ring-[#2563EB] dark:border-[#293548]"
                  />
                  <span>Verified employers only</span>
                </label>

                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <span>Posted:</span>
                  <select
                    value={postedWithin}
                    onChange={(e) => setPostedWithin(e.target.value)}
                    className="rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                  >
                    <option value="">Anytime</option>
                    <option value="7d">Last 7 days</option>
                    <option value="30d">Last 30 days</option>
                  </select>
                </label>
              </div>

              {(q || country || workArrangement || employmentType || experienceLevel || postedWithin || verifiedOnly) && (
                <button
                  type="button"
                  onClick={() => {
                    setQ('');
                    setCountry('');
                    setWorkArrangement('');
                    setEmploymentType('');
                    setExperienceLevel('');
                    setPostedWithin('');
                    setVerifiedOnly(false);
                  }}
                  className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                >
                  Reset filters
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Job List */}
            <div className="divide-y divide-[#E2E8F0] overflow-hidden rounded-xl border border-[#E2E8F0] bg-white lg:col-span-5 dark:divide-[#293548] dark:border-[#293548] dark:bg-[#151F30]">
              {loading ? (
                <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]" aria-busy="true" aria-label="Loading vacancies">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="animate-pulse space-y-2 p-4">
                      <div className="h-4 w-3/4 rounded bg-slate-200 dark:bg-[#293548]" />
                      <div className="h-3 w-1/2 rounded bg-slate-100 dark:bg-[#1C293E]" />
                      <div className="h-2.5 w-2/3 rounded bg-slate-100 dark:bg-[#1C293E]" />
                    </div>
                  ))}
                </div>
              ) : displayedJobs.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  No vacancies match your filters.
                </p>
              ) : (
                displayedJobs.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className={`block w-full p-4 text-left transition-colors ${
                      selectedJob?.id === job.id
                        ? 'bg-blue-50/70 dark:bg-[#1C293E]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {job.title}
                      </h3>
                      {job.applicationStage && (
                        <span className="font-mono text-[11px] uppercase text-[#2563EB] dark:text-[#60A5FA]">
                          {job.applicationStage}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 flex items-center gap-1 text-xs text-slate-600 dark:text-slate-400">
                      <span>{job.organization.name}</span>
                      {job.organization.verified && (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                      )}
                      <span>· {job.location}, {job.country}</span>
                    </p>
                    <p className="mt-1 text-xs capitalize text-slate-500 dark:text-slate-400">
                      {job.workArrangement} · {job.employmentType} · {job.experienceLevel}
                    </p>
                  </button>
                ))
              )}
            </div>

            {/* Job Detail Inspector */}
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-6 lg:col-span-7 dark:border-[#293548] dark:bg-[#151F30]">
              {selectedJob ? (
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
                    <div>
                      <h2 className="font-display text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                        {selectedJob.title}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                        <span className="font-medium">{selectedJob.organization.name}</span>
                        {selectedJob.organization.verified && (
                          <CheckCircle2 className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                        )}
                        <span aria-hidden="true">·</span>
                        <span>
                          {selectedJob.location}, {selectedJob.country}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="capitalize">{selectedJob.workArrangement}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{selectedJob.employmentType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{selectedJob.experienceLevel} level</span>
                        {selectedJob.salaryRange && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{selectedJob.salaryRange}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleAnalyzeJobMatch(selectedJob.id)}
                        disabled={analyzingMatchJobId === selectedJob.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] disabled:opacity-50 dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                      >
                        <Target className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                        {analyzingMatchJobId === selectedJob.id ? 'Matching...' : 'Check Match'}
                      </button>
                      {onOpenCoach && (
                        <button
                          type="button"
                          onClick={() => onOpenCoach(selectedJob.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                        >
                          <Compass className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                          AI Coach
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleSave(selectedJob.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                      >
                        <Bookmark className="h-3.5 w-3.5" />
                        {selectedJob.isSaved ? 'Saved' : 'Save'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setApplyJob(selectedJob)}
                        disabled={Boolean(
                          selectedJob.applicationStage && selectedJob.applicationStage !== 'withdrawn'
                        )}
                        className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-50 dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                      >
                        {selectedJob.applicationStage && selectedJob.applicationStage !== 'withdrawn'
                          ? `Applied (${selectedJob.applicationStage})`
                          : 'Apply Now'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setReportJobId(selectedJob.id)}
                        className="rounded-lg border border-[#E2E8F0] p-2 text-slate-500 transition-colors hover:text-red-600 dark:border-[#293548] dark:text-slate-400 dark:hover:text-red-400"
                        title="Report job posting"
                      >
                        <Flag className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {matchByJobId[selectedJob.id] && (
                    <div className="mt-4 space-y-2 rounded-lg border border-[#2563EB]/30 bg-blue-50/70 p-4 text-xs dark:border-[#60A5FA]/30 dark:bg-[#0B1220]">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          AI CV-to-Job Match Analysis
                        </span>
                        <span className="font-mono text-sm font-bold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
                          {matchByJobId[selectedJob.id].matchScore}% Fit
                        </span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300">
                        {matchByJobId[selectedJob.id].summary}
                      </p>
                      {matchByJobId[selectedJob.id].strengths.length > 0 && (
                        <p className="text-slate-700 dark:text-slate-300">
                          <strong>Matched:</strong>{' '}
                          {matchByJobId[selectedJob.id].strengths.slice(0, 4).join(' · ')}
                        </p>
                      )}
                      {matchByJobId[selectedJob.id].weaknesses.length > 0 && (
                        <p className="text-slate-700 dark:text-slate-300">
                          <strong>Gaps to highlight:</strong>{' '}
                          {matchByJobId[selectedJob.id].weaknesses.slice(0, 3).join(' · ')}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-5 space-y-5 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        Role Description
                      </h3>
                      <p className="mt-2 whitespace-pre-wrap">{selectedJob.description}</p>
                    </div>
                    {selectedJob.requirements && (
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Requirements
                        </h3>
                        <p className="mt-2 whitespace-pre-wrap">{selectedJob.requirements}</p>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Select a job listing to inspect full details.
                </p>
              )}
            </div>
          </div>
        </>
      )}

      {/* Apply Modal */}
      {applyJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <h3 className="font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Apply for {applyJob.title}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">{applyJob.organization.name}</p>

            {/* Profile Snapshot shared with recruiter */}
            <div className="mt-4 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 dark:border-[#293548] dark:bg-[#0B1220]">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Profile Snapshot Included
              </p>
              <p className="mt-1 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {user?.fullName}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {profile?.headline || 'Professional on ResuMind'} · {profile?.location || 'Mbabane'},{' '}
                {profile?.country || 'Eswatini'}
              </p>
              {profile?.skills && profile.skills.length > 0 && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Skills: {profile.skills.slice(0, 6).join(' · ')}
                </p>
              )}
            </div>

            <form onSubmit={handleApplySubmit} className="mt-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-[#0F172A] dark:text-slate-300">
                    Attach Resume / CV (PDF, DOCX, TXT)
                  </label>
                  <button
                    type="button"
                    disabled={uploadingCv}
                    onClick={() => cvFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:underline disabled:opacity-50 dark:text-[#60A5FA]"
                  >
                    <Upload className="h-3 w-3" />
                    {uploadingCv ? 'Uploading...' : 'Upload New CV'}
                  </button>
                  <input
                    ref={cvFileInputRef}
                    type="file"
                    accept=".pdf,.docx,.txt,.md"
                    onChange={handleUploadInlineCv}
                    className="hidden"
                  />
                </div>
                <select
                  value={selectedCvId}
                  onChange={(e) => setSelectedCvId(e.target.value ? Number(e.target.value) : '')}
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                >
                  <option value="">No CV file attached (Profile snapshot only)</option>
                  {myCvs.map((cv) => (
                    <option key={cv.id} value={cv.id}>
                      {cv.title} ({cv.fileName}){cv.isPrimary ? ' — Primary' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-[#0F172A] dark:text-slate-300">
                    Cover Note
                  </label>
                  <button
                    type="button"
                    disabled={draftingCoverNote}
                    onClick={() => handleDraftCoverNote(applyJob.id)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:underline disabled:opacity-50 dark:text-[#60A5FA]"
                  >
                    <Sparkles className="h-3 w-3" />
                    {draftingCoverNote ? 'Drafting...' : 'AI Draft Cover Note'}
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={coverLetter}
                  onChange={(e) => setCoverLetter(e.target.value)}
                  placeholder="Highlight your relevant experience and motivation..."
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setApplyJob(null)}
                  className="rounded-lg border border-[#E2E8F0] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-50 dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                >
                  {submitting ? 'Submitting...' : 'Submit Application'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {reportJobId !== null && (
        <ReportModal
          targetType="job"
          targetId={reportJobId}
          label="job posting"
          onClose={() => setReportJobId(null)}
        />
      )}
    </div>
  );
};
