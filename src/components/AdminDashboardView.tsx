import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Flag,
  Lock,
  RefreshCw,
  Shield,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { getDefaultDashboardTab, useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { AppTab, OrganizationSummary } from '../types';

interface AdminReportItem {
  id: number;
  reporterId: number;
  reporterName: string;
  reporterEmail?: string;
  targetType: 'post' | 'comment' | 'user' | 'job' | 'organization' | 'message';
  targetId: number;
  reason: string;
  details: string;
  status: 'open' | 'resolved' | 'dismissed';
  resolutionNotes?: string;
  createdAt: string;
}

interface AdminDashboardViewProps {
  onNavigate?: (tab: AppTab) => void;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({ onNavigate }) => {
  const { user, apiFetch } = useAuth();
  const toast = useToast();

  const isStaff =
    user?.role === 'moderator' || user?.role === 'admin' || user?.role === 'superadmin';

  const [subTab, setSubTab] = useState<'reports' | 'organizations'>('reports');
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'resolved' | 'dismissed'>('open');
  const [orgFilter, setOrgFilter] = useState<'all' | 'pending' | 'verified' | 'rejected'>('all');

  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyReportId, setBusyReportId] = useState<number | null>(null);
  const [busyOrgId, setBusyOrgId] = useState<number | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState<Record<number, string>>({});

  const loadData = useCallback(async () => {
    if (!isStaff) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [repRes, orgRes] = await Promise.all([
        apiFetch<{ reports: AdminReportItem[] }>('/api/reports'),
        apiFetch<{ organizations: OrganizationSummary[] }>('/api/organizations'),
      ]);
      setReports(repRes.reports || []);
      setOrganizations(orgRes.organizations || []);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Unable to load administration data.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, isStaff, toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  if (!isStaff) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8 text-center shadow-xs dark:border-[#293548] dark:bg-[#151F30]">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
            Restricted Access
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
            The Administration &amp; Moderation console is restricted to authorized ResuMind staff.
          </p>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate(getDefaultDashboardTab(user))}
              className="mt-5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
            >
              Return to My Dashboard
            </button>
          )}
        </div>
      </div>
    );
  }

  const handleModerateReport = async (
    reportId: number,
    status: 'resolved' | 'dismissed',
    hideContent: boolean
  ) => {
    setBusyReportId(reportId);
    try {
      await apiFetch(`/api/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          hideContent,
          resolutionNotes: (resolutionNotes[reportId] || '').trim(),
        }),
      });
      toast.success(
        status === 'resolved'
          ? 'Report resolved and flagged content updated.'
          : 'Report dismissed.'
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Unable to update report.');
    } finally {
      setBusyReportId(null);
    }
  };

  const handleVerifyOrganization = async (
    orgId: number,
    verificationStatus: 'verified' | 'rejected' | 'pending'
  ) => {
    setBusyOrgId(orgId);
    try {
      await apiFetch(`/api/organizations/${orgId}/verification`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus }),
      });
      toast.success(
        verificationStatus === 'verified'
          ? 'Organization verified.'
          : verificationStatus === 'rejected'
            ? 'Organization verification rejected.'
            : 'Organization reset to pending review.'
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Unable to update organization status.');
    } finally {
      setBusyOrgId(null);
    }
  };

  const openReportsCount = reports.filter((r) => r.status === 'open').length;
  const resolvedReportsCount = reports.filter((r) => r.status !== 'open').length;
  const pendingOrgsCount = organizations.filter((o) => o.verificationStatus === 'pending').length;
  const verifiedOrgsCount = organizations.filter((o) => o.verified || o.verificationStatus === 'verified').length;

  const filteredReports = reports.filter((r) =>
    reportFilter === 'all' ? true : r.status === reportFilter
  );
  const filteredOrgs = organizations.filter((o) =>
    orgFilter === 'all' ? true : o.verificationStatus === orgFilter
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">
              Administration &amp; Trust Console
            </h1>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              Signed in as <span className="font-semibold">{user.fullName}</span> (role:{' '}
              <span className="font-mono uppercase">{user.role}</span>)
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F1F5F9] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Open Reports</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
            {openReportsCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Handled Reports</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
            {resolvedReportsCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Pending Org Reviews
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-amber-600 tabular-nums dark:text-amber-400">
            {pendingOrgsCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Verified Employers
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
            {verifiedOrgsCount}
          </p>
        </div>
      </div>

      {/* Console Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('reports')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              subTab === 'reports'
                ? 'bg-[#2563EB] text-white dark:bg-[#60A5FA] dark:text-[#0B1220]'
                : 'border border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
            }`}
          >
            <Flag className="h-3.5 w-3.5" />
            <span>Moderation Queue</span>
            <span className="font-mono text-[11px] tabular-nums opacity-85">
              ({openReportsCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('organizations')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              subTab === 'organizations'
                ? 'bg-[#2563EB] text-white dark:bg-[#60A5FA] dark:text-[#0B1220]'
                : 'border border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            <span>Organization Verification</span>
            <span className="font-mono text-[11px] tabular-nums opacity-85">
              ({organizations.length})
            </span>
          </button>
        </div>

        {subTab === 'reports' ? (
          <div className="flex items-center gap-1.5 text-xs">
            {(['open', 'resolved', 'dismissed', 'all'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setReportFilter(st)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize ${
                  reportFilter === st
                    ? 'bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1C293E]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-xs">
            {(['all', 'pending', 'verified', 'rejected'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setOrgFilter(st)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize ${
                  orgFilter === st
                    ? 'bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1C293E]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]" />
      ) : subTab === 'reports' ? (
        <section className="rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
          {filteredReports.length === 0 ? (
            <div className="p-8 text-center">
              <ShieldAlert className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                No {reportFilter === 'all' ? '' : reportFilter} reports in queue
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                New community flags for posts, comments, jobs, and profiles appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {filteredReports.map((r) => (
                <div key={r.id} className="space-y-3 p-5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {r.targetType.toUpperCase()} #{r.targetId} · {r.reason}
                      </p>
                      {r.details && (
                        <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
                          {r.details}
                        </p>
                      )}
                      <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                        Reported by {r.reporterName} · {new Date(r.createdAt).toLocaleString()} ·{' '}
                        <span className="uppercase">{r.status}</span>
                      </p>
                    </div>
                  </div>

                  {r.status === 'open' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={resolutionNotes[r.id] || ''}
                        onChange={(e) =>
                          setResolutionNotes((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        placeholder="Optional audit note..."
                        className="min-w-[200px] flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#0F172A] outline-none focus:border-[#2563EB] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                      />
                      <button
                        type="button"
                        disabled={busyReportId === r.id}
                        onClick={() => handleModerateReport(r.id, 'dismissed', false)}
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] disabled:opacity-60"
                      >
                        Dismiss
                      </button>
                      <button
                        type="button"
                        disabled={busyReportId === r.id}
                        onClick={() => handleModerateReport(r.id, 'resolved', true)}
                        className="rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700 disabled:opacity-60"
                      >
                        Resolve &amp; Hide Content
                      </button>
                    </div>
                  ) : (
                    r.resolutionNotes && (
                      <p className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px] text-slate-600 dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-300">
                        Resolution note: {r.resolutionNotes}
                      </p>
                    )
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
          {filteredOrgs.length === 0 ? (
            <div className="p-8 text-center">
              <Building2 className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                No organizations match the current filter
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {filteredOrgs.map((org) => (
                <div
                  key={org.id}
                  className="flex flex-wrap items-center justify-between gap-4 p-5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {org.name}
                      </h3>
                      <span
                        className={`font-mono text-[11px] font-semibold uppercase ${
                          org.verificationStatus === 'verified'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : org.verificationStatus === 'rejected'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {org.verificationStatus}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                      {org.industry} · {org.location}, {org.country} · {org.size}
                    </p>
                    {org.website && (
                      <p className="mt-0.5 text-[11px] text-[#2563EB] dark:text-[#60A5FA]">
                        {org.website}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {org.verificationStatus !== 'verified' && (
                      <button
                        type="button"
                        disabled={busyOrgId === org.id}
                        onClick={() => handleVerifyOrganization(org.id, 'verified')}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Verify Employer</span>
                      </button>
                    )}
                    {org.verificationStatus !== 'rejected' && (
                      <button
                        type="button"
                        disabled={busyOrgId === org.id}
                        onClick={() => handleVerifyOrganization(org.id, 'rejected')}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:bg-[#0B1220] dark:text-red-400 dark:hover:bg-red-950/40 disabled:opacity-60"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Reject</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
