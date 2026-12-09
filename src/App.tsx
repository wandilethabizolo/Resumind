import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Briefcase,
  Building2,
  Compass,
  Home,
  Lock,
  LogOut,
  MailCheck,
  Menu,
  MessageSquare,
  Search,
  Settings,
  Shield,
  TrendingUp,
  User,
  Users,
  X,
} from 'lucide-react';
import { AuthProvider, getDefaultDashboardTab, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { AppTab, JobListing, OrganizationSummary } from './types';
import { LandingView } from './components/LandingView';
import { BrandLogo } from './components/BrandLogo';
import { NetworkStatusToast } from './components/NetworkStatusToast';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { ErrorBoundary } from './components/ErrorBoundary';

const HomeFeed = lazy(() =>
  import('./components/HomeFeed').then((m) => ({ default: m.HomeFeed }))
);
const NetworkView = lazy(() =>
  import('./components/NetworkView').then((m) => ({ default: m.NetworkView }))
);
const JobsView = lazy(() =>
  import('./components/JobsView').then((m) => ({ default: m.JobsView }))
);
const CareerCoachView = lazy(() =>
  import('./components/CareerCoachView').then((m) => ({ default: m.CareerCoachView }))
);
const MessagesView = lazy(() =>
  import('./components/MessagesView').then((m) => ({ default: m.MessagesView }))
);
const NotificationsView = lazy(() =>
  import('./components/NotificationsView').then((m) => ({ default: m.NotificationsView }))
);
const ProfileView = lazy(() =>
  import('./components/ProfileView').then((m) => ({ default: m.ProfileView }))
);
const EmployerWorkspaceView = lazy(() =>
  import('./components/EmployerWorkspaceView').then((m) => ({ default: m.EmployerWorkspaceView }))
);
const AdminDashboardView = lazy(() =>
  import('./components/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView }))
);

interface SearchPerson {
  userId: number;
  fullName: string;
  headline: string;
  location: string;
  avatarUrl: string;
}

const VALID_TABS = new Set<AppTab>([
  'home',
  'network',
  'jobs',
  'coach',
  'messages',
  'notifications',
  'profile',
  'employers',
  'admin',
]);

function readInitialTabFromHash(): AppTab {
  if (typeof window === 'undefined') return 'home';
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0] as AppTab;
  return VALID_TABS.has(raw) ? raw : 'home';
}

function readInitialProfileUserIdFromHash(): number | null {
  if (typeof window === 'undefined') return null;
  const queryPart = window.location.hash.split('?')[1] || '';
  const raw = new URLSearchParams(queryPart).get('user');
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

const AuthenticatedShell: React.FC = () => {
  const {
    user,
    profile,
    unreadNotifications,
    unreadMessages,
    loading,
    logout,
    apiFetch,
    refreshSession,
    sendVerificationEmail,
    refreshVerificationStatus,
  } = useAuth();
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<AppTab>(() => readInitialTabFromHash());
  const [viewedProfileUserId, setViewedProfileUserId] = useState<number | null>(() =>
    readInitialProfileUserIdFromHash()
  );
  const [profileInitialSubTab, setProfileInitialSubTab] = useState<'profile' | 'security' | undefined>(
    undefined
  );
  const [messageRecipientId, setMessageRecipientId] = useState<number | null>(null);
  const [initialJobQuery, setInitialJobQuery] = useState('');
  const [coachJobId, setCoachJobId] = useState<number | null>(null);
  const [focusedPostId, setFocusedPostId] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('post');
    const parsed = raw ? Number(raw) : NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  });
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [visitedTabs, setVisitedTabs] = useState<Set<AppTab>>(() => new Set([readInitialTabFromHash()]));
  const [quickSetupOpen, setQuickSetupOpen] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [checkingVerification, setCheckingVerification] = useState(false);

  const prevUserUidRef = useRef<string | null>(null);
  const hasExplicitDeepLinkRef = useRef<boolean>(
    typeof window !== 'undefined' &&
      Boolean(window.location.hash.replace(/^#\/?/, '').trim()) &&
      readInitialTabFromHash() !== 'home'
  );

  // Post-login role-based dashboard redirect
  useEffect(() => {
    if (!user) {
      prevUserUidRef.current = null;
      return;
    }
    if (prevUserUidRef.current === user.uid) return;
    prevUserUidRef.current = user.uid;

    const isStaffUser =
      user.role === 'moderator' || user.role === 'admin' || user.role === 'superadmin';
    const currentHashTab = readInitialTabFromHash();

    if (currentHashTab === 'admin' && !isStaffUser) {
      return;
    }

    if (!hasExplicitDeepLinkRef.current) {
      const targetTab = getDefaultDashboardTab(user);
      setActiveTab(targetTab);
    }
    hasExplicitDeepLinkRef.current = false;
  }, [user]);

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nextHash =
      activeTab === 'profile' && viewedProfileUserId
        ? `#profile?user=${viewedProfileUserId}`
        : `#${activeTab}`;
    if (window.location.hash !== nextHash) {
      window.history.pushState(null, '', nextHash);
    }
  }, [activeTab, viewedProfileUserId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashOrPop = () => {
      const nextTab = readInitialTabFromHash();
      const nextUserId = readInitialProfileUserIdFromHash();
      setActiveTab(nextTab);
      setViewedProfileUserId(nextTab === 'profile' ? nextUserId : null);
    };
    window.addEventListener('popstate', onHashOrPop);
    window.addEventListener('hashchange', onHashOrPop);
    return () => {
      window.removeEventListener('popstate', onHashOrPop);
      window.removeEventListener('hashchange', onHashOrPop);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const timer = window.setTimeout(() => {
      void import('./components/JobsView');
      void import('./components/NetworkView');
      void import('./components/MessagesView');
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [user]);

  // Topbar Global Search (Desktop & Mobile expandable)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [searchFilter, setSearchFilter] = useState<'all' | 'people' | 'jobs' | 'companies'>('all');
  const [searchPeople, setSearchPeople] = useState<SearchPerson[]>([]);
  const [searchJobs, setSearchJobs] = useState<JobListing[]>([]);
  const [searchCompanies, setSearchCompanies] = useState<OrganizationSummary[]>([]);
  const [trendingKeywords, setTrendingKeywords] = useState<
    Array<{ keyword: string; count: number; category: string }>
  >([]);
  const [searching, setSearching] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const mobileSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);

  // Topbar Menu Popup
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const desktopMenuRef = useRef<HTMLDivElement | null>(null);

  // Post-login Quick Profile Setup Prompt state (opened cleanly from setup card, never auto-blocking)
  const [onbHeadline, setOnbHeadline] = useState('');
  const [onbPosition, setOnbPosition] = useState('');
  const [onbLocation, setOnbLocation] = useState('Mbabane');
  const [onbCountry, setOnbCountry] = useState('Eswatini');
  const [onbSkills, setOnbSkills] = useState('');
  const [onbOpenToWork, setOnbOpenToWork] = useState(true);
  const [onbSaving, setOnbSaving] = useState(false);
  const [onbError, setOnbError] = useState('');

  useEffect(() => {
    if (profile) {
      setOnbLocation(profile.location || 'Mbabane');
      setOnbCountry(profile.country || 'Eswatini');
      setOnbOpenToWork(profile.openToWork ?? true);
    }
  }, [profile]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideDesktopSearch = searchBoxRef.current?.contains(target);
      const insideMobileSearch = mobileSearchBoxRef.current?.contains(target);
      if (!insideDesktopSearch && !insideMobileSearch) {
        setSearchOpen(false);
      }
      if (desktopMenuRef.current && !desktopMenuRef.current.contains(target)) {
        setDesktopMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setMobileSearchOpen(false);
        setDesktopMenuOpen(false);
        setMobileMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const loadTrendingKeywords = async () => {
    try {
      const res = await apiFetch<{
        keywords: Array<{ keyword: string; count: number; category: string }>;
      }>('/api/profiles/trending');
      setTrendingKeywords(res.keywords || []);
    } catch {
      // ignore
    }
  };

  const recordSearchKeyword = (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) return;
    apiFetch('/api/profiles/trending', {
      method: 'POST',
      body: JSON.stringify({ query: trimmed }),
    })
      .then(() => loadTrendingKeywords())
      .catch(() => {});
  };

  useEffect(() => {
    if (!user) return;
    loadTrendingKeywords();
  }, [user]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || !user) {
      setSearchPeople([]);
      setSearchJobs([]);
      setSearchCompanies([]);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const [pRes, jRes, cRes] = await Promise.all([
          apiFetch<{ profiles: SearchPerson[] }>(`/api/profiles?q=${encodeURIComponent(q)}`),
          apiFetch<{ jobs: JobListing[] }>(`/api/jobs?q=${encodeURIComponent(q)}`),
          apiFetch<{ organizations: OrganizationSummary[] }>(
            `/api/organizations?q=${encodeURIComponent(q)}`
          ),
        ]);
        setSearchPeople((pRes.profiles || []).slice(0, 6));
        setSearchJobs((jRes.jobs || []).slice(0, 6));
        setSearchCompanies((cRes.organizations || []).slice(0, 6));
      } catch {
        setSearchPeople([]);
        setSearchJobs([]);
        setSearchCompanies([]);
      } finally {
        setSearching(false);
      }
    }, 240);
    return () => window.clearTimeout(timer);
  }, [apiFetch, searchQuery, user]);

  if (loading) {
    return (
      <div className="resumind-bg flex min-h-screen flex-col items-center justify-center gap-3 text-sm text-slate-600 dark:text-slate-300">
        <BrandLogo size="lg" showWordmark />
        <span>Loading ResuMind...</span>
        <NetworkStatusToast />
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <LandingView />
        <NetworkStatusToast />
      </>
    );
  }

  const primaryNav: Array<{
    id: AppTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'network', label: 'Network', icon: Users },
    { id: 'jobs', label: 'Jobs', icon: Briefcase },
    { id: 'coach', label: 'AI Coach', icon: Compass },
    { id: 'messages', label: 'Messages', icon: MessageSquare, badge: unreadMessages },
    { id: 'notifications', label: 'Alerts', icon: Bell, badge: unreadNotifications },
  ];

  const mobileBottomNav = primaryNav.filter((item) => item.id !== 'notifications');

  const isStaff =
    user.role === 'moderator' || user.role === 'admin' || user.role === 'superadmin';

  const allNavItems: Array<{
    id: AppTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    ...primaryNav,
    { id: 'employers', label: 'Employers', icon: Building2 },
    ...(isStaff ? [{ id: 'admin' as AppTab, label: 'Admin Console', icon: Shield }] : []),
    { id: 'profile', label: 'My Account', icon: User },
  ];

  const handleViewProfile = (userId: number) => {
    setViewedProfileUserId(userId);
    setActiveTab('profile');
    setSearchOpen(false);
    setMobileSearchOpen(false);
    setDesktopMenuOpen(false);
  };

  const handleOpenConversation = (recipientId: number) => {
    setMessageRecipientId(recipientId);
    setActiveTab('messages');
  };

  const handleSelectNav = (tab: AppTab) => {
    if (tab === 'profile') {
      setViewedProfileUserId(null);
    }
    setActiveTab(tab);
  };

  const handleOnboardingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onbHeadline.trim()) {
      setOnbError('Please enter a short professional headline.');
      return;
    }
    setOnbSaving(true);
    setOnbError('');
    try {
      const skillsList = onbSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);
      await apiFetch('/api/profiles/me', {
        method: 'PUT',
        body: JSON.stringify({
          headline: onbHeadline.trim(),
          currentPosition: onbPosition.trim(),
          location: onbLocation.trim() || 'Mbabane',
          country: onbCountry.trim() || 'Eswatini',
          skills: skillsList,
          openToWork: onbOpenToWork,
        }),
      });
      await refreshSession();
      setQuickSetupOpen(false);
      toast.success('Profile details saved.');
    } catch (err: unknown) {
      setOnbError(err instanceof Error ? err.message : 'Unable to save profile');
    } finally {
      setOnbSaving(false);
    }
  };

  const renderSearchDropdown = (inputTargetRef: React.RefObject<HTMLInputElement | null>) => {
    if (!searchOpen) return null;

    if (!searchQuery.trim()) {
      return (
        <div className="absolute left-0 right-0 top-full z-40 mt-1.5 w-full min-w-[280px] overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-lg sm:right-auto sm:w-96 dark:border-[#293548] dark:bg-[#151F30]">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 dark:border-[#293548] dark:bg-[#0B1220]">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
              <TrendingUp className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
              Trending
            </span>
            <span className="text-[11px] text-slate-400">Popular keywords</span>
          </div>

          {trendingKeywords.length === 0 ? (
            <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
              No trending keywords yet. Search for a person, role, or company and press Enter.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {trendingKeywords.map((item) => (
                <button
                  key={item.keyword}
                  type="button"
                  onClick={() => {
                    setSearchQuery(item.keyword);
                    setSearchFilter('all');
                    recordSearchKeyword(item.keyword);
                    inputTargetRef.current?.focus();
                  }}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="truncate text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                      {item.keyword}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-slate-400">
                    {item.category}
                    {item.count > 0 ? (
                      <span className="ml-1.5 font-mono tabular-nums">· {item.count}</span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    const visiblePeople =
      searchFilter === 'all' || searchFilter === 'people' ? searchPeople : [];
    const visibleJobs = searchFilter === 'all' || searchFilter === 'jobs' ? searchJobs : [];
    const visibleCompanies =
      searchFilter === 'all' || searchFilter === 'companies' ? searchCompanies : [];
    const totalVisible =
      visiblePeople.length + visibleJobs.length + visibleCompanies.length;

    return (
      <div className="absolute left-0 right-0 top-full z-40 mt-1.5 w-full min-w-[280px] overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-lg sm:right-auto sm:w-96 dark:border-[#293548] dark:bg-[#151F30]">
        <div className="flex items-center gap-1 border-b border-[#E2E8F0] bg-[#F8FAFC] px-2.5 pt-2 dark:border-[#293548] dark:bg-[#0B1220]">
          {(
            [
              {
                id: 'all',
                label: 'All',
                count: searchPeople.length + searchJobs.length + searchCompanies.length,
              },
              { id: 'people', label: 'People', count: searchPeople.length },
              { id: 'jobs', label: 'Jobs', count: searchJobs.length },
              { id: 'companies', label: 'Companies', count: searchCompanies.length },
            ] as const
          ).map((tab) => {
            const active = searchFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSearchFilter(tab.id)}
                className={`border-b-2 px-2.5 pb-2 pt-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[#2563EB] text-[#2563EB] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                    : 'border-transparent text-slate-500 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                }`}
              >
                {tab.label}{' '}
                <span className="font-mono text-[10px] tabular-nums opacity-75">{tab.count}</span>
              </button>
            );
          })}
        </div>

        {searching ? (
          <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">Searching...</p>
        ) : totalVisible === 0 ? (
          <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
            No matching {searchFilter === 'all' ? 'results' : searchFilter} found.
          </p>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#293548]">
            {visiblePeople.map((person) => (
              <button
                key={`p-${person.userId}`}
                type="button"
                onClick={() => {
                  recordSearchKeyword(searchQuery);
                  handleViewProfile(person.userId);
                  setSearchQuery('');
                }}
                className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2563EB] text-xs font-semibold text-white">
                  {person.avatarUrl ? (
                    <img
                      src={person.avatarUrl}
                      alt={person.fullName}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    person.fullName.charAt(0).toUpperCase()
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {person.fullName}
                  </p>
                  <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    Person · {person.headline || person.location}
                  </p>
                </div>
              </button>
            ))}
            {visibleJobs.map((job) => (
              <button
                key={`j-${job.id}`}
                type="button"
                onClick={() => {
                  recordSearchKeyword(searchQuery);
                  setInitialJobQuery(job.title);
                  setActiveTab('jobs');
                  setSearchOpen(false);
                  setMobileSearchOpen(false);
                  setSearchQuery('');
                }}
                className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F1F5F9] text-slate-600 dark:bg-[#0B1220] dark:text-slate-300">
                  <Briefcase className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {job.title}
                  </p>
                  <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    Job · {job.organization.name} · {job.location}
                  </p>
                </div>
              </button>
            ))}
            {visibleCompanies.map((org) => (
              <button
                key={`c-${org.id}`}
                type="button"
                onClick={() => {
                  recordSearchKeyword(searchQuery);
                  setInitialJobQuery(org.name);
                  setActiveTab('jobs');
                  setSearchOpen(false);
                  setMobileSearchOpen(false);
                  setSearchQuery('');
                }}
                className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F1F5F9] text-slate-600 dark:bg-[#0B1220] dark:text-slate-300">
                  <Building2 className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {org.name}
                  </p>
                  <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    Company · {org.industry} · {org.location}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="resumind-bg min-h-screen pb-16 text-[#0F172A] md:pb-0 dark:text-[#F1F5F9]">
      <header className="no-print sticky top-0 z-30 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm dark:border-[#293548] dark:bg-[#151F30]/95">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-1.5">
          {/* Brand + Desktop Global Search Bar */}
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => handleSelectNav('home')}
              className="shrink-0"
            >
              <BrandLogo size="sm" showWordmark />
            </button>

            <div ref={searchBoxRef} className="relative hidden w-full max-w-xs sm:block">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="Search people, jobs, companies"
                value={searchQuery}
                onFocus={() => {
                  setSearchOpen(true);
                  if (!searchQuery.trim()) {
                    loadTrendingKeywords();
                  }
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim().length >= 2) {
                    recordSearchKeyword(searchQuery);
                  }
                }}
                placeholder="Search people, jobs, companies..."
                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-1.5 pl-8 pr-8 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchFilter('all');
                    setSearchOpen(true);
                    loadTrendingKeywords();
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {renderSearchDropdown(searchInputRef)}
            </div>
          </div>

          {/* Primary Center Navigation */}
          <nav
            aria-label="Primary navigation"
            className="hidden lg:flex items-center gap-1 text-slate-600 dark:text-slate-300"
          >
            {primaryNav.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setDesktopMenuOpen(false);
                    handleSelectNav(item.id);
                  }}
                  className={`relative flex flex-col items-center gap-0.5 border-b-2 px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#2563EB] dark:focus-visible:outline-[#60A5FA] ${
                    active
                      ? 'border-[#2563EB] text-[#2563EB] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                      : 'border-transparent hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                  }`}
                >
                  <span className="relative">
                    <Icon className="h-4 w-4" />
                    {item.badge && item.badge > 0 ? (
                      <span className="absolute -right-2 -top-1 rounded-full bg-[#2563EB] px-1 font-mono text-[10px] font-semibold leading-tight text-white tabular-nums dark:bg-[#60A5FA] dark:text-[#0B1220]">
                        {item.badge}
                      </span>
                    ) : null}
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Utility Zone: Mobile Search + Mobile Alerts + Quick Theme + Menu */}
          <div className="flex items-center gap-1.5 lg:border-l lg:border-[#E2E8F0] lg:pl-3 dark:lg:border-[#293548] shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileSearchOpen((v) => {
                  const next = !v;
                  if (next) {
                    setSearchOpen(true);
                    loadTrendingKeywords();
                    window.setTimeout(() => mobileSearchInputRef.current?.focus(), 40);
                  } else {
                    setSearchOpen(false);
                  }
                  return next;
                });
              }}
              aria-label="Toggle search"
              className="flex min-h-[40px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-[#0F172A] sm:hidden dark:text-slate-300 dark:hover:text-[#F1F5F9]"
            >
              {mobileSearchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
              <span>Search</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectNav('notifications')}
              aria-label="Alerts"
              className={`relative flex min-h-[40px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium lg:hidden ${
                activeTab === 'notifications'
                  ? 'text-[#2563EB] dark:text-[#60A5FA]'
                  : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-300 dark:hover:text-[#F1F5F9]'
              }`}
            >
              <span className="relative">
                <Bell className="h-4 w-4" />
                {unreadNotifications > 0 && (
                  <span className="absolute -right-2 -top-1 rounded-full bg-[#2563EB] px-1 font-mono text-[9px] font-semibold leading-tight text-white tabular-nums dark:bg-[#60A5FA] dark:text-[#0B1220]">
                    {unreadNotifications}
                  </span>
                )}
              </span>
              <span>Alerts</span>
            </button>

            <ThemeSwitcher variant="compact" className="hidden sm:inline-flex" />

            <PWAInstallButton />

            {/* Menu (far right — houses Account, Employers workspace, Theme & Sign out) */}
            <div ref={desktopMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                    setMobileMoreOpen(true);
                  } else {
                    setDesktopMenuOpen((v) => !v);
                  }
                }}
                aria-label="Open menu"
                aria-expanded={desktopMenuOpen || mobileMoreOpen}
                aria-haspopup="menu"
                className={`flex flex-col items-center gap-0.5 border-b-2 px-2.5 py-1.5 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[#2563EB] dark:focus-visible:outline-[#60A5FA] ${
                  activeTab === 'employers' || activeTab === 'profile' || activeTab === 'admin' || desktopMenuOpen
                    ? 'border-[#2563EB] text-[#2563EB] dark:border-[#60A5FA] dark:text-[#60A5FA]'
                    : 'border-transparent text-slate-600 hover:text-[#0F172A] dark:text-slate-300 dark:hover:text-[#F1F5F9]'
                }`}
              >
                <Menu className="h-4 w-4" />
                <span>Menu</span>
              </button>

              {desktopMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-40 mt-2 w-68 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-lg dark:border-[#293548] dark:bg-[#151F30]"
                >
                  <div className="border-b border-[#E2E8F0] p-3.5 dark:border-[#293548]">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2563EB] text-sm font-bold text-white">
                        {profile?.avatarUrl ? (
                          <img
                            src={profile.avatarUrl}
                            alt={user.fullName}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          user.fullName.charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {user.fullName}
                        </p>
                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {profile?.headline || 'Professional on ResuMind'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setViewedProfileUserId(null);
                        setActiveTab('profile');
                        setDesktopMenuOpen(false);
                      }}
                      className="mt-3 w-full rounded-lg border border-[#2563EB] py-1.5 text-xs font-medium text-[#2563EB] hover:bg-blue-50 dark:border-[#60A5FA] dark:text-[#60A5FA] dark:hover:bg-[#60A5FA]/10"
                    >
                      View Profile
                    </button>
                  </div>

                  <div className="p-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        handleSelectNav('employers');
                        setDesktopMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                        activeTab === 'employers'
                          ? 'bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                          : 'text-[#0F172A] hover:bg-[#F8FAFC] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
                      }`}
                    >
                      <Building2 className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                      <div className="min-w-0">
                        <p className="font-semibold">Employers</p>
                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          Recruiter portal &amp; job posts
                        </p>
                      </div>
                    </button>
                    {isStaff && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          handleSelectNav('admin');
                          setDesktopMenuOpen(false);
                        }}
                        className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                          activeTab === 'admin'
                            ? 'bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                            : 'text-[#0F172A] hover:bg-[#F8FAFC] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
                        }`}
                      >
                        <Shield className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                        <div className="min-w-0">
                          <p className="font-semibold">Admin Console</p>
                          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                            Moderation &amp; org verification
                          </p>
                        </div>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setViewedProfileUserId(null);
                        setProfileInitialSubTab('security');
                        setActiveTab('profile');
                        setDesktopMenuOpen(false);
                      }}
                      className="mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-[#F8FAFC] dark:text-slate-200 dark:hover:bg-[#1C293E]"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      Settings &amp; Privacy
                    </button>

                    <div className="my-1.5 border-t border-[#E2E8F0] px-2 pt-2 pb-1 dark:border-[#293548]">
                      <p className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Appearance
                      </p>
                      <ThemeSwitcher variant="segmented" />
                    </div>

                    <button
                      type="button"
                      onClick={logout}
                      className="mt-1 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-[#1C293E]"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile Expandable Search Row (< 640px) */}
        {mobileSearchOpen && (
          <div
            ref={mobileSearchBoxRef}
            className="border-t border-[#E2E8F0] bg-white px-4 py-2 sm:hidden dark:border-[#293548] dark:bg-[#151F30]"
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                ref={mobileSearchInputRef}
                type="text"
                aria-label="Mobile search people, jobs, companies"
                value={searchQuery}
                onFocus={() => {
                  setSearchOpen(true);
                  if (!searchQuery.trim()) {
                    loadTrendingKeywords();
                  }
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim().length >= 2) {
                    recordSearchKeyword(searchQuery);
                  }
                }}
                placeholder="Search people, jobs, companies..."
                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-1.5 pl-8 pr-8 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchFilter('all');
                    setSearchOpen(true);
                    loadTrendingKeywords();
                    mobileSearchInputRef.current?.focus();
                  }}
                  aria-label="Clear mobile search"
                  className="absolute right-2 top-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {renderSearchDropdown(mobileSearchInputRef)}
            </div>
          </div>
        )}
      </header>

      {!user.emailVerified && (
        <div className="no-print border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MailCheck className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
              <span>
                Verify your email address (<strong>{user.email}</strong>) to protect account recovery and full access.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={resendingVerification}
                onClick={async () => {
                  setResendingVerification(true);
                  try {
                    await sendVerificationEmail();
                    toast.success('Verification email sent. Check your inbox.');
                  } catch (err: unknown) {
                    toast.error(err instanceof Error ? err.message : 'Unable to send email.');
                  } finally {
                    setResendingVerification(false);
                  }
                }}
                className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-[#151F30] dark:text-amber-200 dark:hover:bg-[#1C293E] disabled:opacity-60"
              >
                {resendingVerification ? 'Sending...' : 'Resend email'}
              </button>
              <button
                type="button"
                disabled={checkingVerification}
                onClick={async () => {
                  setCheckingVerification(true);
                  try {
                    const ok = await refreshVerificationStatus();
                    if (ok) {
                      toast.success('Email verified.');
                    } else {
                      toast.info('Not verified yet. Open the link in your inbox first.');
                    }
                  } catch (err: unknown) {
                    toast.error(err instanceof Error ? err.message : 'Unable to check status.');
                  } finally {
                    setCheckingVerification(false);
                  }
                }}
                className="rounded-md bg-amber-700 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-60"
              >
                {checkingVerification ? 'Checking...' : 'Refresh status'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div>
        <Suspense
          fallback={
            <div className="mx-auto max-w-5xl px-4 py-8">
              <div className="h-44 animate-pulse rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]" />
            </div>
          }
        >
          {visitedTabs.has('home') && (
            <div className={activeTab === 'home' ? 'block' : 'hidden'}>
              <HomeFeed
                onNavigate={handleSelectNav}
                onViewProfile={handleViewProfile}
                onOpenQuickSetup={() => setQuickSetupOpen(true)}
                focusedPostId={focusedPostId}
                onClearFocusedPost={() => {
                  setFocusedPostId(null);
                  if (typeof window !== 'undefined' && window.location.search.includes('post=')) {
                    const url = new URL(window.location.href);
                    url.searchParams.delete('post');
                    window.history.replaceState({}, '', url.pathname + url.search);
                  }
                }}
              />
            </div>
          )}
          {visitedTabs.has('network') && (
            <div className={activeTab === 'network' ? 'block' : 'hidden'}>
              <NetworkView
                onOpenConversation={handleOpenConversation}
                onViewProfile={handleViewProfile}
              />
            </div>
          )}
          {visitedTabs.has('jobs') && (
            <div className={activeTab === 'jobs' ? 'block' : 'hidden'}>
              <JobsView
                initialQuery={initialJobQuery}
                onClearInitialQuery={() => setInitialJobQuery('')}
                onOpenCoach={(jobId) => {
                  setCoachJobId(jobId);
                  setActiveTab('coach');
                }}
              />
            </div>
          )}
          {visitedTabs.has('coach') && (
            <div className={activeTab === 'coach' ? 'block' : 'hidden'}>
              <CareerCoachView
                initialJobId={coachJobId}
                onClearInitialJobId={() => setCoachJobId(null)}
                onNavigate={handleSelectNav}
              />
            </div>
          )}
          {visitedTabs.has('messages') && (
            <div className={activeTab === 'messages' ? 'block' : 'hidden'}>
              <MessagesView
                initialRecipientId={messageRecipientId}
                onClearInitialRecipient={() => setMessageRecipientId(null)}
                onViewProfile={handleViewProfile}
              />
            </div>
          )}
          {visitedTabs.has('notifications') && (
            <div className={activeTab === 'notifications' ? 'block' : 'hidden'}>
              <NotificationsView onNavigate={handleSelectNav} />
            </div>
          )}
          {visitedTabs.has('profile') && (
            <div className={activeTab === 'profile' ? 'block' : 'hidden'}>
              <ProfileView
                userId={viewedProfileUserId}
                initialSubTab={profileInitialSubTab}
                onClearInitialSubTab={() => setProfileInitialSubTab(undefined)}
                onBackToMyProfile={() => setViewedProfileUserId(null)}
                onOpenConversation={handleOpenConversation}
                onViewProfile={handleViewProfile}
              />
            </div>
          )}
          {visitedTabs.has('employers') && (
            <div className={activeTab === 'employers' ? 'block' : 'hidden'}>
              <EmployerWorkspaceView
                onOpenConversation={handleOpenConversation}
                onViewProfile={handleViewProfile}
              />
            </div>
          )}
          {activeTab === 'admin' && !isStaff && (
            <div className="mx-auto max-w-3xl px-4 py-12">
              <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8 text-center shadow-xs dark:border-[#293548] dark:bg-[#151F30]">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400">
                  <Lock className="h-6 w-6" />
                </div>
                <h1 className="mt-4 font-display text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                  Restricted Access
                </h1>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
                  Your account does not have staff permissions to view the Administration Console.
                </p>
                <button
                  type="button"
                  onClick={() => handleSelectNav(getDefaultDashboardTab(user))}
                  className="mt-5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                >
                  Go to My Dashboard
                </button>
              </div>
            </div>
          )}
          {isStaff && visitedTabs.has('admin') && (
            <div className={activeTab === 'admin' ? 'block' : 'hidden'}>
              <AdminDashboardView onNavigate={handleSelectNav} />
            </div>
          )}
        </Suspense>
      </div>

      {/* Compact 5-item Mobile Bottom Nav */}
      <nav
        aria-label="Mobile navigation"
        className="no-print fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[#E2E8F0] bg-white/95 py-1 backdrop-blur-sm lg:hidden dark:border-[#293548] dark:bg-[#151F30]/95"
      >
        {mobileBottomNav.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectNav(item.id)}
              className={`flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 px-1.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                active
                  ? 'text-[#2563EB] dark:text-[#60A5FA]'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span className="relative">
                <Icon className="h-4 w-4" />
                {item.badge && item.badge > 0 ? (
                  <span className="absolute -right-2 -top-1 rounded-full bg-[#2563EB] px-1 font-mono text-[9px] font-semibold leading-tight text-white tabular-nums dark:bg-[#60A5FA] dark:text-[#0B1220]">
                    {item.badge}
                  </span>
                ) : null}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Secondary Menu Drawer */}
      {mobileMoreOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#0B1220]/60 lg:hidden">
          <div className="flex h-full w-72 flex-col justify-between bg-white p-5 dark:bg-[#151F30]">
            <div>
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
                <BrandLogo
                  size="sm"
                  showWordmark
                  wordmarkClassName="font-display text-base font-bold text-[#0F172A] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
                />
                <button
                  type="button"
                  onClick={() => setMobileMoreOpen(false)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-[#F8FAFC] dark:text-slate-400 dark:hover:bg-[#1C293E]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-4 space-y-1">
                {allNavItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        handleSelectNav(item.id);
                        setMobileMoreOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium ${
                        activeTab === item.id
                          ? 'bg-blue-50 text-[#2563EB] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                          : 'text-[#0F172A] hover:bg-[#F8FAFC] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4" />
                        {item.label}
                      </span>
                      {item.badge ? (
                        <span className="font-mono text-xs tabular-nums">{item.badge}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <p className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Appearance
                </p>
                <ThemeSwitcher variant="segmented" />
              </div>
              <button
                type="button"
                onClick={() => {
                  setViewedProfileUserId(null);
                  setProfileInitialSubTab('security');
                  setActiveTab('profile');
                  setMobileMoreOpen(false);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
              >
                <Settings className="h-4 w-4" />
                Settings &amp; Privacy
              </button>
              <button
                type="button"
                onClick={logout}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-[#293548] dark:text-red-400 dark:hover:bg-[#1C293E]"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Profile Setup Modal (on-demand from HomeFeed checklist) */}
      {quickSetupOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quick profile setup"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1220]/60 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-xl dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <BrandLogo size="sm" />
                <div>
                  <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F5F9]">
                    Quick Profile Setup
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Add your role and skills so employers and colleagues can discover you.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuickSetupOpen(false)}
                aria-label="Close quick profile setup"
                className="rounded-lg p-1 text-slate-400 hover:bg-[#F8FAFC] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {onbError && (
              <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
                {onbError}
              </p>
            )}

            <form onSubmit={handleOnboardingSubmit} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Professional Headline
                </label>
                <input
                  type="text"
                  required
                  value={onbHeadline}
                  onChange={(e) => setOnbHeadline(e.target.value)}
                  placeholder="e.g., Full-Stack Engineer · Fintech & Cloud Systems"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Current Role or Focus
                </label>
                <input
                  type="text"
                  value={onbPosition}
                  onChange={(e) => setOnbPosition(e.target.value)}
                  placeholder="e.g., Senior Software Developer"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    City
                  </label>
                  <input
                    type="text"
                    value={onbLocation}
                    onChange={(e) => setOnbLocation(e.target.value)}
                    placeholder="Mbabane"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Country
                  </label>
                  <select
                    value={onbCountry}
                    onChange={(e) => setOnbCountry(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  >
                    <option value="Eswatini">Eswatini</option>
                    <option value="South Africa">South Africa</option>
                    <option value="Botswana">Botswana</option>
                    <option value="Remote / Global">Remote / Global</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Top Skills (comma-separated)
                </label>
                <input
                  type="text"
                  value={onbSkills}
                  onChange={(e) => setOnbSkills(e.target.value)}
                  placeholder="e.g., TypeScript, Accounting, Project Management"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={onbOpenToWork}
                  onChange={(e) => setOnbOpenToWork(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#E2E8F0] text-[#2563EB] focus:ring-[#2563EB] dark:border-[#293548]"
                />
                <span>Show recruiters that I am open to new opportunities</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setQuickSetupOpen(false)}
                  className="rounded-lg border border-[#E2E8F0] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={onbSaving}
                  className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-50"
                >
                  {onbSaving ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <NetworkStatusToast />
    </div>
  );
};

export default function App() {
  return (
    <ThemeProvider>
      <ErrorBoundary>
        <AuthProvider>
          <ToastProvider>
            <AuthenticatedShell />
          </ToastProvider>
        </AuthProvider>
      </ErrorBoundary>
    </ThemeProvider>
  );
}
