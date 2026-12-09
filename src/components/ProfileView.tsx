import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Flag,
  Heart,
  KeyRound,
  Lock,
  MailCheck,
  MapPin,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth, validateStrongPassword } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { readAndCompressImage } from '../lib/imageUpload';
import { AuthenticatedPostVideo } from '../lib/postMedia';
import {
  AccountType,
  EducationItem,
  ExperienceItem,
  FeedPost,
  ReactionType,
  UserProfile,
} from '../types';
import { PostActionBar } from './PostActionBar';
import { PostAnalyticsModal, PostViewTracker } from './PostAnalyticsModal';
import { PostModal } from './PostModal';
import { ThemeSwitcher } from './ThemeSwitcher';

interface SessionRow {
  id: number;
  userAgent: string;
  ipAddress: string;
  mfaVerified: boolean;
  revoked: boolean;
  lastActiveAt: string;
  isCurrent: boolean;
}

interface CommentRow {
  id: number;
  postId: number;
  authorId: number;
  authorName: string;
  parentId: number | null;
  content: string;
  likesCount: number;
  likedByMe: boolean;
  createdAt: string;
}

interface ModerationReport {
  id: number;
  targetType: string;
  targetId: number;
  reason: string;
  details: string;
  status: 'open' | 'resolved' | 'dismissed';
  reporterName: string;
  reporterEmail: string;
  createdAt: string;
}

interface ProfileMeta {
  isSelf: boolean;
  connectionsCount: number;
  connectionStatus: 'none' | 'pending_sent' | 'pending_received' | 'connected';
  connectionId: number | null;
  isFollowing: boolean;
}

interface ViewedProfile extends UserProfile {
  fullName: string;
  email?: string;
}

interface ProfileViewProps {
  userId?: number | null;
  initialSubTab?: 'profile' | 'security';
  onClearInitialSubTab?: () => void;
  onBackToMyProfile?: () => void;
  onOpenConversation?: (recipientId: number) => void;
  onViewProfile?: (userId: number) => void;
}

const SKILL_BADGE_STYLES = [
  'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300',
  'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800/80 dark:bg-sky-950/60 dark:text-sky-300',
  'border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800/80 dark:bg-violet-950/60 dark:text-violet-300',
  'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/60 dark:text-amber-300',
  'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/60 dark:text-rose-300',
  'border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-800/80 dark:bg-teal-950/60 dark:text-teal-300',
] as const;

function getSkillBadgeClasses(skill: string): string {
  let hash = 0;
  for (let i = 0; i < skill.length; i++) {
    hash = (hash * 31 + skill.charCodeAt(i)) >>> 0;
  }
  return SKILL_BADGE_STYLES[hash % SKILL_BADGE_STYLES.length];
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  userId,
  initialSubTab,
  onClearInitialSubTab,
  onBackToMyProfile,
  onOpenConversation,
  onViewProfile,
}) => {
  const {
    user,
    profile: myProfile,
    apiFetch,
    refreshSession,
    logout,
    sendVerificationEmail,
    refreshVerificationStatus,
    changePassword,
    updateAccountType,
  } = useAuth();
  const { showToast } = useToast();
  const targetUserId = userId && userId > 0 ? userId : user?.id ?? null;
  const isSelf = !targetUserId || targetUserId === user?.id;

  const [subTab, setSubTab] = useState<'profile' | 'security'>(
    isSelf && initialSubTab ? initialSubTab : 'profile'
  );
  const [viewedProfile, setViewedProfile] = useState<ViewedProfile | null>(null);
  const [meta, setMeta] = useState<ProfileMeta | null>(null);
  const [memberPosts, setMemberPosts] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [privacyError, setPrivacyError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [savingReadReceipts, setSavingReadReceipts] = useState(false);

  // Edit Profile modal state
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [headline, setHeadline] = useState('');
  const [currentPosition, setCurrentPosition] = useState('');
  const [location, setLocation] = useState('Mbabane');
  const [country, setCountry] = useState('Eswatini');
  const [about, setAbout] = useState('');
  const [website, setWebsite] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'connections' | 'private'>('public');
  const [showEmail, setShowEmail] = useState(false);
  const [openToWork, setOpenToWork] = useState(true);
  const [skillsText, setSkillsText] = useState('');
  const [languagesText, setLanguagesText] = useState('');
  const [experiences, setExperiences] = useState<ExperienceItem[]>([]);
  const [education, setEducation] = useState<EducationItem[]>([]);
  const [saving, setSaving] = useState(false);

  // Post editing & analytics modal on profile
  const [editingPost, setEditingPost] = useState<FeedPost | null>(null);
  const [analyticsPostId, setAnalyticsPostId] = useState<number | null>(null);
  const trackedViewsRef = useRef<Set<number>>(new Set());

  const trackPostEvent = useCallback(
    (postId: number, event: 'view' | 'click') => {
      if (event === 'view') {
        if (trackedViewsRef.current.has(postId)) return;
        trackedViewsRef.current.add(postId);
      }
      apiFetch(`/api/feed/${postId}/track`, {
        method: 'POST',
        body: JSON.stringify({ event }),
      }).catch(() => {});
    },
    [apiFetch]
  );

  const handleTrackView = useCallback(
    (postId: number) => {
      trackPostEvent(postId, 'view');
    },
    [trackPostEvent]
  );

  // Security tab sessions, 2FA, password, role/verification, and staff moderation
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [mfaSetupSecret, setMfaSetupSecret] = useState('');
  const [mfaOtpAuthUri, setMfaOtpAuthUri] = useState('');
  const [mfaCodeInput, setMfaCodeInput] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [reportsList, setReportsList] = useState<ModerationReport[]>([]);
  const [moderatingReportId, setModeratingReportId] = useState<number | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [updatingRoleType, setUpdatingRoleType] = useState(false);
  const [verifyingEmailBusy, setVerifyingEmailBusy] = useState(false);

  // Post comments state
  const [openCommentsPostId, setOpenCommentsPostId] = useState<number | null>(null);
  const [commentsByPost, setCommentsByPost] = useState<Record<number, CommentRow[]>>({});
  const [commentInput, setCommentInput] = useState<Record<number, string>>({});
  const [replyParentId, setReplyParentId] = useState<number | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const loadProfileAndPosts = useCallback(async () => {
    if (!targetUserId) return;
    setLoading(true);
    setPrivacyError('');
    try {
      const [profileRes, postsRes] = await Promise.all([
        apiFetch<{ profile: ViewedProfile; meta: ProfileMeta }>(`/api/profiles/${targetUserId}`),
        apiFetch<{ posts: FeedPost[] }>(`/api/feed?authorId=${targetUserId}`),
      ]);
      setViewedProfile(profileRes.profile);
      setMeta(profileRes.meta);
      setMemberPosts(postsRes.posts || []);
    } catch (err: unknown) {
      setViewedProfile(null);
      setPrivacyError(err instanceof Error ? err.message : 'Unable to load profile');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, targetUserId]);

  useEffect(() => {
    setSubTab('profile');
  }, [targetUserId]);

  useEffect(() => {
    if (isSelf && initialSubTab) {
      setSubTab(initialSubTab);
      onClearInitialSubTab?.();
    }
  }, [initialSubTab, isSelf, onClearInitialSubTab]);

  useEffect(() => {
    loadProfileAndPosts();
  }, [loadProfileAndPosts]);

  useEffect(() => {
    if (!editModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) setEditModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editModalOpen, saving]);

  const populateEditForm = useCallback(() => {
    const srcProfile = isSelf ? myProfile : viewedProfile;
    const srcName = isSelf ? user?.fullName || '' : viewedProfile?.fullName || '';
    setFullName(srcName);
    setHeadline(srcProfile?.headline || '');
    setCurrentPosition(srcProfile?.currentPosition || '');
    setLocation(srcProfile?.location || 'Mbabane');
    setCountry(srcProfile?.country || 'Eswatini');
    setAbout(srcProfile?.about || '');
    setWebsite(srcProfile?.website || '');
    setAvatarUrl(srcProfile?.avatarUrl || '');
    setCoverUrl(srcProfile?.coverUrl || '');
    setVisibility(srcProfile?.visibility || 'public');
    setShowEmail(Boolean(srcProfile?.showEmail));
    setOpenToWork(Boolean(srcProfile?.openToWork));
    setSkillsText((srcProfile?.skills || []).join(', '));
    setLanguagesText((srcProfile?.languages || []).join(', '));
    setExperiences(srcProfile?.experiences || []);
    setEducation(srcProfile?.education || []);
  }, [isSelf, myProfile, user?.fullName, viewedProfile]);

  const openEditModal = () => {
    populateEditForm();
    setEditModalOpen(true);
  };

  const loadSessions = useCallback(async () => {
    const data = await apiFetch<{ sessions: SessionRow[] }>('/api/auth/sessions');
    setSessions(data.sessions || []);
  }, [apiFetch]);

  const isStaff =
    user?.role === 'moderator' || user?.role === 'admin' || user?.role === 'superadmin';

  const loadReports = useCallback(async () => {
    if (!isStaff) return;
    try {
      const data = await apiFetch<{ reports: ModerationReport[] }>('/api/reports');
      setReportsList(data.reports || []);
    } catch {
      // ignore if permissions absent
    }
  }, [apiFetch, isStaff]);

  useEffect(() => {
    if (isSelf && subTab === 'security') {
      loadSessions();
      loadReports();
    }
  }, [isSelf, loadReports, loadSessions, subTab]);

  const handleImageUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'avatar' | 'cover'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await readAndCompressImage(
        file,
        target === 'cover' ? 1400 : 600,
        0.82
      );
      if (target === 'avatar') setAvatarUrl(compressed);
      else setCoverUrl(compressed);
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to upload image');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg('');
    try {
      await apiFetch('/api/profiles/me', {
        method: 'PUT',
        body: JSON.stringify({
          fullName,
          headline,
          currentPosition,
          location,
          country,
          about,
          website,
          avatarUrl,
          coverUrl,
          visibility,
          showEmail,
          openToWork,
          skills: skillsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          languages: languagesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          experiences,
          education,
        }),
      });
      await Promise.all([refreshSession(), loadProfileAndPosts()]);
      setEditModalOpen(false);
      setStatusMsg('Profile updated.');
      showToast('Profile updated.', 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save profile';
      setStatusMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConnect = async () => {
    if (!targetUserId) return;
    try {
      await apiFetch('/api/network/connect', {
        method: 'POST',
        body: JSON.stringify({ recipientId: targetUserId }),
      });
      showToast('Connection invitation sent.', 'success');
      await loadProfileAndPosts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to send invitation', 'error');
    }
  };

  const handleAcceptInvite = async () => {
    if (!meta?.connectionId) return;
    try {
      await apiFetch(`/api/network/requests/${meta.connectionId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action: 'accept' }),
      });
      showToast('Connection request accepted.', 'success');
      await loadProfileAndPosts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to accept invitation', 'error');
    }
  };

  const handleFollowToggle = async () => {
    if (!targetUserId) return;
    try {
      await apiFetch(`/api/network/follow/${targetUserId}`, { method: 'POST' });
      await loadProfileAndPosts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to update follow status', 'error');
    }
  };

  const handleReaction = async (postId: number, type: ReactionType = 'like') => {
    try {
      const res = await apiFetch<{
        reacted: boolean;
        type: string | null;
        reactionCount: number;
        reactionBreakdown: Partial<Record<ReactionType, number>>;
      }>(`/api/feed/${postId}/react`, {
        method: 'POST',
        body: JSON.stringify({ type }),
      });
      setMemberPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                userReaction: res.type,
                reactionCount: res.reactionCount,
                reactionBreakdown: res.reactionBreakdown,
              }
            : p
        )
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to update reaction', 'error');
    }
  };

  const handleSavePost = async (postId: number) => {
    try {
      const res = await apiFetch<{ saved: boolean }>(`/api/feed/${postId}/save`, {
        method: 'POST',
      });
      setMemberPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, isSaved: res.saved } : p))
      );
      showToast(res.saved ? 'Post saved.' : 'Removed from saved posts.', 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to update saved post', 'error');
    }
  };

  const handleRepostPost = async (post: FeedPost) => {
    try {
      await apiFetch('/api/feed', {
        method: 'POST',
        body: JSON.stringify({
          content: `Reposted from ${post.authorName}: ${post.content}`,
          topic: post.topic,
          postType: 'repost',
          repostOfId: post.id,
          imageUrl: post.imageUrl,
          videoUrl: post.videoUrl,
          videoDurationSeconds: post.videoDurationSeconds ?? null,
          visibility: 'public',
        }),
      });
      showToast('Reposted to your feed.', 'success');
      await loadProfileAndPosts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to repost', 'error');
    }
  };

  const handleDeletePost = async (postId: number) => {
    try {
      await apiFetch(`/api/feed/${postId}`, { method: 'DELETE' });
      setMemberPosts((prev) => prev.filter((p) => p.id !== postId));
      showToast('Post deleted.', 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to delete post', 'error');
    }
  };

  const toggleComments = async (postId: number) => {
    if (openCommentsPostId === postId) {
      setOpenCommentsPostId(null);
      return;
    }
    setOpenCommentsPostId(postId);
    try {
      const data = await apiFetch<{ comments: CommentRow[] }>(`/api/feed/${postId}/comments`);
      setCommentsByPost((prev) => ({ ...prev, [postId]: data.comments || [] }));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to load comments', 'error');
    }
  };

  const handleAddComment = async (postId: number) => {
    const text = (commentInput[postId] || '').trim();
    if (!text) return;
    try {
      await apiFetch(`/api/feed/${postId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content: text, parentId: replyParentId }),
      });
      setCommentInput((prev) => ({ ...prev, [postId]: '' }));
      setReplyParentId(null);
      const data = await apiFetch<{ comments: CommentRow[] }>(`/api/feed/${postId}/comments`);
      setCommentsByPost((prev) => ({ ...prev, [postId]: data.comments || [] }));
      setMemberPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, commentCount: p.commentCount + 1 } : p))
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to post comment', 'error');
    }
  };

  const handleLikeComment = async (postId: number, commentId: number) => {
    try {
      const res = await apiFetch<{ liked: boolean; likesCount: number }>(
        `/api/feed/comments/${commentId}/like`,
        { method: 'POST' }
      );
      setCommentsByPost((prev) => ({
        ...prev,
        [postId]: (prev[postId] || []).map((c) =>
          c.id === commentId ? { ...c, likedByMe: res.liked, likesCount: res.likesCount } : c
        ),
      }));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to like comment', 'error');
    }
  };

  const handleDeleteComment = async (postId: number, commentId: number) => {
    try {
      await apiFetch(`/api/feed/comments/${commentId}`, { method: 'DELETE' });
      const data = await apiFetch<{ comments: CommentRow[] }>(`/api/feed/${postId}/comments`);
      setCommentsByPost((prev) => ({ ...prev, [postId]: data.comments || [] }));
      setMemberPosts((prev) =>
        prev.map((p) =>
          p.id === postId ? { ...p, commentCount: Math.max(0, p.commentCount - 1) } : p
        )
      );
      showToast('Comment removed.', 'info');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to delete comment', 'error');
    }
  };

  const handleSetupMfa = async () => {
    setMfaBusy(true);
    setStatusMsg('');
    try {
      const res = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/mfa/setup', {
        method: 'POST',
      });
      setMfaSetupSecret(res.secret);
      setMfaOtpAuthUri(res.otpauthUri);
      setMfaCodeInput('');
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to start 2FA setup');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setMfaBusy(true);
    setStatusMsg('');
    try {
      await apiFetch('/api/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: mfaCodeInput }),
      });
      setMfaSetupSecret('');
      setMfaOtpAuthUri('');
      setMfaCodeInput('');
      await refreshSession();
      setStatusMsg('Two-factor authentication enabled for your account.');
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Invalid 2FA verification code');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setMfaBusy(true);
    setStatusMsg('');
    try {
      await apiFetch('/api/auth/mfa/disable', {
        method: 'POST',
        body: JSON.stringify({ code: mfaCodeInput }),
      });
      setMfaCodeInput('');
      await refreshSession();
      setStatusMsg('Two-factor authentication has been turned off.');
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to disable 2FA');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleModerateReport = async (
    reportId: number,
    status: 'resolved' | 'dismissed',
    hideContent = false
  ) => {
    setModeratingReportId(reportId);
    setStatusMsg('');
    try {
      await apiFetch(`/api/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, hideContent }),
      });
      setStatusMsg(`Report #${reportId} marked as ${status}.`);
      await loadReports();
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to update report');
    } finally {
      setModeratingReportId(null);
    }
  };

  const handleExportData = async () => {
    const data = await apiFetch('/api/auth/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `resumind-data-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRevokeSession = async (id: number) => {
    await apiFetch(`/api/auth/sessions/${id}/revoke`, { method: 'POST' });
    await loadSessions();
  };

  const handleRevokeOthers = async () => {
    await apiFetch('/api/auth/sessions/revoke-others', { method: 'POST' });
    await loadSessions();
  };

  const handleDeleteAccount = async () => {
    await apiFetch('/api/auth/account', { method: 'DELETE' });
    await logout();
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-6" aria-busy="true" aria-label="Loading profile">
        <div className="animate-pulse overflow-hidden rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
          <div className="h-40 w-full bg-slate-200 sm:h-48 dark:bg-slate-800" />
          <div className="px-6 pb-6">
            <div className="relative z-20 -mt-12 h-24 w-24 rounded-full border-4 border-white bg-slate-300 sm:-mt-14 sm:h-28 sm:w-28 dark:border-[#151F30] dark:bg-slate-700" />
            <div className="mt-4 space-y-2.5">
              <div className="h-5 w-48 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-3.5 w-72 rounded bg-slate-100 dark:bg-slate-800/70" />
              <div className="h-3 w-56 rounded bg-slate-100 dark:bg-slate-800/70" />
            </div>
          </div>
        </div>
        <div className="h-36 animate-pulse rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]" />
        <div className="h-36 animate-pulse rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]" />
      </div>
    );
  }

  if (privacyError || !viewedProfile) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-6">
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-8 text-center dark:border-[#293548] dark:bg-[#151F30]">
          <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
            {privacyError || 'Profile unavailable'}
          </p>
          {onBackToMyProfile && (
            <button
              type="button"
              onClick={onBackToMyProfile}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to My Profile
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-6">
      {!isSelf && onBackToMyProfile && (
        <button
          type="button"
          onClick={onBackToMyProfile}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#2563EB] dark:text-slate-400 dark:hover:text-[#60A5FA]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to my profile
        </button>
      )}

      {/* Read-Only Profile Header Card */}
      <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
        <div className="resumind-cover-banner relative h-40 w-full sm:h-48">
          {viewedProfile.coverUrl && (
            <img
              src={viewedProfile.coverUrl}
              alt="Profile cover"
              referrerPolicy="no-referrer"
              className="absolute inset-0 z-0 h-full w-full object-cover object-center"
            />
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16 bg-gradient-to-t from-black/30 to-transparent" />
        </div>

        <div className="relative z-20 px-6 pb-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="relative z-20 -mt-12 flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full border-4 border-white bg-[#2563EB] text-2xl font-bold text-white shadow-md sm:-mt-14 sm:h-28 sm:w-28 dark:border-[#151F30]">
              {viewedProfile.avatarUrl ? (
                <img
                  src={viewedProfile.avatarUrl}
                  alt={viewedProfile.fullName}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover object-center"
                />
              ) : (
                (viewedProfile.fullName || 'R').charAt(0).toUpperCase()
              )}
            </div>

            {isSelf ? (
              <div className="flex flex-wrap items-center gap-2 sm:pt-3">
                <button
                  type="button"
                  onClick={openEditModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab((t) => (t === 'profile' ? 'security' : 'profile'))}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${
                    subTab === 'security'
                      ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:border-[#60A5FA] dark:bg-[#60A5FA]/15 dark:text-[#60A5FA]'
                      : 'border-[#E2E8F0] text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" />
                  {subTab === 'security' ? 'View Profile' : 'Settings & Privacy'}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 pt-3">
                {meta?.connectionStatus === 'none' && (
                  <button
                    type="button"
                    onClick={handleConnect}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Connect
                  </button>
                )}
                {meta?.connectionStatus === 'pending_sent' && (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-slate-600 dark:border-[#293548] dark:text-slate-300">
                    Invitation Sent
                  </span>
                )}
                {meta?.connectionStatus === 'pending_received' && (
                  <button
                    type="button"
                    onClick={handleAcceptInvite}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Accept Invitation
                  </button>
                )}
                {meta?.connectionStatus === 'connected' && (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-400">
                    <UserCheck className="h-3.5 w-3.5" />
                    Connected
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleFollowToggle}
                  className="rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                >
                  {meta?.isFollowing ? 'Following' : 'Follow'}
                </button>
                {onOpenConversation && targetUserId && meta?.connectionStatus === 'connected' && (
                  <button
                    type="button"
                    onClick={() => onOpenConversation(targetUserId)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    Message
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="mt-4">
            <h1 className="text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">
              {viewedProfile.fullName}
            </h1>
            <p className="mt-0.5 text-sm text-slate-700 dark:text-slate-300">
              {viewedProfile.headline || viewedProfile.currentPosition || 'Professional on ResuMind'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {viewedProfile.location}, {viewedProfile.country}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {meta?.connectionsCount ?? 0} connections
              </span>
              {viewedProfile.openToWork && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[#2563EB] dark:text-[#60A5FA]">
                    Open to opportunities
                  </span>
                </>
              )}
              {viewedProfile.website && (
                <>
                  <span aria-hidden="true">·</span>
                  <a
                    href={viewedProfile.website}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                  >
                    Website <ExternalLink className="h-3 w-3" />
                  </a>
                </>
              )}
              {viewedProfile.email && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{viewedProfile.email}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-[#0F172A] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9]">
          {statusMsg}
        </div>
      )}

      {isSelf && subTab === 'security' ? (
        <div className="space-y-6">
          {/* Appearance / Theme */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Appearance
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Switch between Light Mode, Dark Mode, or follow your device system setting automatically.
                </p>
              </div>
              <ThemeSwitcher variant="segmented" />
            </div>
          </section>

          {/* Account Role & Email Verification */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Account Role &amp; Verification
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Manage your primary workspace role and email verification status.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {user?.emailVerified ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Email verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300">
                    <MailCheck className="h-3.5 w-3.5" />
                    Verification pending
                  </span>
                )}
              </div>
            </div>

            {!user?.emailVerified && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                <span>
                  Confirm <strong>{user?.email}</strong> to secure account recovery and notifications.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={verifyingEmailBusy}
                    onClick={async () => {
                      setVerifyingEmailBusy(true);
                      try {
                        await sendVerificationEmail();
                        showToast('Verification email sent.', 'success');
                      } catch (err: unknown) {
                        showToast(err instanceof Error ? err.message : 'Unable to send email.', 'error');
                      } finally {
                        setVerifyingEmailBusy(false);
                      }
                    }}
                    className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-[#151F30] dark:text-amber-200 disabled:opacity-60"
                  >
                    Resend email
                  </button>
                  <button
                    type="button"
                    disabled={verifyingEmailBusy}
                    onClick={async () => {
                      setVerifyingEmailBusy(true);
                      try {
                        const ok = await refreshVerificationStatus();
                        showToast(
                          ok ? 'Email verified.' : 'Not verified yet. Click the link in your inbox first.',
                          ok ? 'success' : 'info'
                        );
                      } catch (err: unknown) {
                        showToast(err instanceof Error ? err.message : 'Unable to check status.', 'error');
                      } finally {
                        setVerifyingEmailBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-700 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-60"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Refresh status
                  </button>
                </div>
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Workspace Role
                </label>
                <select
                  disabled={updatingRoleType}
                  value={user?.accountType || 'professional'}
                  onChange={async (e) => {
                    const nextType = e.target.value as AccountType;
                    setUpdatingRoleType(true);
                    try {
                      await updateAccountType(nextType);
                      showToast('Workspace role updated.', 'success');
                    } catch (err: unknown) {
                      showToast(err instanceof Error ? err.message : 'Unable to update role.', 'error');
                    } finally {
                      setUpdatingRoleType(false);
                    }
                  }}
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                >
                  <option value="professional">Job Seeker · Working Professional</option>
                  <option value="student">Job Seeker · Student / Graduate</option>
                  <option value="recruiter">Recruiter / Hiring Team</option>
                  <option value="company_admin">Company Administrator</option>
                </select>
              </div>
              <div className="flex flex-col justify-end">
                <div className="flex items-center justify-between rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-[#293548] dark:bg-[#0B1220]">
                  <span className="text-slate-500 dark:text-slate-400">Permission level</span>
                  <span className="font-mono font-semibold uppercase text-[#0F172A] dark:text-[#F1F5F9]">
                    {user?.role || 'user'}
                  </span>
                </div>
              </div>
            </div>

            {isStaff && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs dark:border-[#293548] dark:bg-[#0B1220]">
                <span className="text-slate-600 dark:text-slate-300">
                  You have staff access to the ResuMind Administration &amp; Trust Console.
                </span>
                <a
                  href="#admin"
                  className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                >
                  Open Admin Console
                </a>
              </div>
            )}
          </section>

          {/* Change Password */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Password Management
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Update your account password. Requires at least 8 characters with uppercase, lowercase, and numbers.
            </p>

            {pwError && (
              <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
                {pwError}
              </p>
            )}
            {pwSuccess && (
              <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
                {pwSuccess}
              </p>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setPwError('');
                setPwSuccess('');
                const strengthErr = validateStrongPassword(newPassword);
                if (strengthErr) {
                  setPwError(strengthErr);
                  return;
                }
                if (newPassword !== confirmNewPassword) {
                  setPwError('New password and confirmation do not match.');
                  return;
                }
                setPwBusy(true);
                try {
                  await changePassword(currentPassword, newPassword);
                  setCurrentPassword('');
                  setNewPassword('');
                  setConfirmNewPassword('');
                  setPwSuccess('Your password has been updated.');
                  showToast('Password updated.', 'success');
                } catch (err: unknown) {
                  setPwError(err instanceof Error ? err.message : 'Unable to update password.');
                } finally {
                  setPwBusy(false);
                }
              }}
              className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
            >
              <div className="relative">
                <input
                  type={showCurrentPw ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current password"
                  className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-8 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPw((v) => !v)}
                  aria-label="Toggle current password visibility"
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  {showCurrentPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <div className="relative">
                <input
                  type={showNewPw ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New strong password"
                  className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-3 pr-8 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label="Toggle new password visibility"
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  {showNewPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <input
                type={showNewPw ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
              />
              <div className="sm:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-60"
                >
                  {pwBusy ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </section>

          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-xl">
                <div className="flex items-center gap-2">
                  {(myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true) ? (
                    <CheckCheck className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  ) : (
                    <EyeOff className="h-4 w-4 text-slate-500" />
                  )}
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Messaging Read Receipts
                  </h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  When enabled, connected participants can see when you have read their messages.
                  If you turn this off, your read status is hidden and you also will not see read
                  receipts from others.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {(myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true)
                    ? 'On'
                    : 'Off'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={
                    myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true
                  }
                  aria-label="Toggle messaging read receipts"
                  disabled={savingReadReceipts}
                  onClick={async () => {
                    const current =
                      myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true;
                    const next = !current;
                    setSavingReadReceipts(true);
                    setStatusMsg('');
                    try {
                      await apiFetch('/api/profiles/me', {
                        method: 'PUT',
                        body: JSON.stringify({ readReceiptsEnabled: next }),
                      });
                      await Promise.all([refreshSession(), loadProfileAndPosts()]);
                      setStatusMsg(
                        next
                          ? 'Read receipts enabled for your messages.'
                          : 'Read receipts turned off. Your read status is now private.'
                      );
                    } catch (err: unknown) {
                      setStatusMsg(
                        err instanceof Error ? err.message : 'Unable to update read receipt setting'
                      );
                    } finally {
                      setSavingReadReceipts(false);
                    }
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] dark:focus-visible:outline-[#60A5FA] disabled:opacity-50 ${
                    (myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true)
                      ? 'bg-[#2563EB] dark:bg-[#60A5FA]'
                      : 'bg-slate-300 dark:bg-[#293548]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      (myProfile?.readReceiptsEnabled ?? viewedProfile.readReceiptsEnabled ?? true)
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          {/* Two-Factor Authentication (TOTP) */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-xl">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Two-Factor Authentication (TOTP)
                  </h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  Protect your account with a 6-digit time-based code from Google Authenticator,
                  1Password, or Authy.
                </p>
              </div>
              <span className="font-mono text-xs font-medium text-slate-700 dark:text-slate-300">
                {user?.mfaEnabled ? 'Enabled' : 'Not enabled'}
              </span>
            </div>

            {user?.mfaEnabled ? (
              <form onSubmit={handleDisableMfa} className="mt-4 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={mfaCodeInput}
                  onChange={(e) => setMfaCodeInput(e.target.value)}
                  placeholder="Enter 6-digit code to disable"
                  className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                />
                <button
                  type="submit"
                  disabled={mfaBusy}
                  className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  {mfaBusy ? 'Updating...' : 'Disable 2FA'}
                </button>
              </form>
            ) : mfaSetupSecret ? (
              <div className="mt-4 space-y-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-xs dark:border-[#293548] dark:bg-[#0B1220]">
                <p className="text-slate-700 dark:text-slate-300">
                  Add this key manually to your authenticator app, or open the setup URI below:
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <code className="rounded bg-white px-2.5 py-1 font-mono text-xs font-semibold text-[#0F172A] dark:bg-[#151F30] dark:text-[#F1F5F9]">
                    {mfaSetupSecret}
                  </code>
                  {mfaOtpAuthUri && (
                    <a
                      href={mfaOtpAuthUri}
                      className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                    >
                      Open Authenticator App
                    </a>
                  )}
                </div>
                <form onSubmit={handleVerifyMfa} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={mfaCodeInput}
                    onChange={(e) => setMfaCodeInput(e.target.value)}
                    placeholder="6-digit verification code"
                    className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-mono text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9]"
                  />
                  <button
                    type="submit"
                    disabled={mfaBusy}
                    className="rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-50"
                  >
                    {mfaBusy ? 'Verifying...' : 'Verify & Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMfaSetupSecret('');
                      setMfaOtpAuthUri('');
                    }}
                    className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs dark:border-[#293548]"
                  >
                    Cancel
                  </button>
                </form>
              </div>
            ) : (
              <div className="mt-4">
                <button
                  type="button"
                  disabled={mfaBusy}
                  onClick={handleSetupMfa}
                  className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-50"
                >
                  {mfaBusy ? 'Preparing...' : 'Set Up Two-Factor Auth'}
                </button>
              </div>
            )}
          </section>

          {isStaff && (
            <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
                <div className="flex items-center gap-2">
                  <Flag className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Moderation Queue
                  </h2>
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {reportsList.filter((r) => r.status === 'open').length} open
                </span>
              </div>

              {reportsList.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No reports submitted yet.</p>
              ) : (
                <div className="mt-3 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                  {reportsList.slice(0, 15).map((r) => (
                    <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {r.targetType.toUpperCase()} #{r.targetId} · {r.reason}
                        </p>
                        {r.details && (
                          <p className="mt-0.5 text-slate-600 dark:text-slate-400">{r.details}</p>
                        )}
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                          Reported by {r.reporterName} · {new Date(r.createdAt).toLocaleString()} ·{' '}
                          <span className="uppercase">{r.status}</span>
                        </p>
                      </div>
                      {r.status === 'open' && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={moderatingReportId === r.id}
                            onClick={() => handleModerateReport(r.id, 'dismissed', false)}
                            className="rounded border border-[#E2E8F0] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                          >
                            Dismiss
                          </button>
                          <button
                            type="button"
                            disabled={moderatingReportId === r.id}
                            onClick={() => handleModerateReport(r.id, 'resolved', true)}
                            className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700"
                          >
                            Resolve &amp; Hide
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  Active Sessions
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Revoke access from browsers or devices you no longer recognize.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRevokeOthers}
                className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
              >
                Revoke Other Sessions
              </button>
            </div>
            <div className="mt-3 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {sessions.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div>
                    <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                      {s.isCurrent ? 'Current Session' : 'Browser Session'} ·{' '}
                      <span className="font-mono">{s.ipAddress || 'unknown IP'}</span>
                    </p>
                    <p className="mt-0.5 max-w-xl truncate text-slate-500 dark:text-slate-400">{s.userAgent}</p>
                    <p className="mt-0.5 font-mono text-slate-400 tabular-nums">
                      Last active: {new Date(s.lastActiveAt).toLocaleString()} ·{' '}
                      {s.revoked ? 'Revoked' : 'Active'}
                    </p>
                  </div>
                  {!s.revoked && !s.isCurrent && (
                    <button
                      type="button"
                      onClick={() => handleRevokeSession(s.id)}
                      className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Data Export &amp; Account Control
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Download your ResuMind data in JSON format or permanently delete your account.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleExportData}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
              >
                <Download className="h-3.5 w-3.5" />
                Download My Data (JSON)
              </button>
              <button
                type="button"
                onClick={handleDeleteAccount}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Account
              </button>
            </div>
          </section>
        </div>
      ) : (
        <div className="space-y-5">
          {/* About */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">About</h2>
            {viewedProfile.about ? (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {viewedProfile.about}
              </p>
            ) : (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {isSelf
                  ? 'Add a brief summary of your background and career focus via Edit Profile.'
                  : 'No summary added yet.'}
              </p>
            )}
          </section>

          {/* Experience */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Experience</h2>
            {viewedProfile.experiences.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {isSelf
                  ? 'No work experience added yet. Click Edit Profile to list your roles.'
                  : 'No roles listed.'}
              </p>
            ) : (
              <div className="mt-3 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                {viewedProfile.experiences.map((exp) => (
                  <div key={exp.id} className="py-3 first:pt-0 last:pb-0">
                    <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {exp.title}
                    </h3>
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {exp.company}
                      {(exp.startDate || exp.endDate) && (
                        <span className="font-normal text-slate-500 dark:text-slate-400">
                          {' · '}
                          {exp.startDate} – {exp.endDate || 'Present'}
                        </span>
                      )}
                    </p>
                    {exp.description && (
                      <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                        {exp.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Education */}
          {viewedProfile.education.length > 0 && (
            <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Education</h2>
              <div className="mt-3 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                {viewedProfile.education.map((edu) => (
                  <div key={edu.id} className="py-3 first:pt-0 last:pb-0">
                    <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {edu.institution}
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {edu.degree}
                      {edu.endYear && ` · ${edu.endYear}`}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Skills & Languages */}
          {(viewedProfile.skills.length > 0 || viewedProfile.languages.length > 0) && (
            <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Skills &amp; Languages
              </h2>
              {viewedProfile.skills.length > 0 && (
                <div className="mt-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Skills</p>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {viewedProfile.skills.length}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {viewedProfile.skills.map((skill, idx) => (
                      <span
                        key={`${skill}-${idx}`}
                        className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${getSkillBadgeClasses(skill)}`}
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {viewedProfile.languages.length > 0 && (
                <div className="mt-4">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Languages
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {viewedProfile.languages.map((lang, idx) => (
                      <span
                        key={`${lang}-${idx}`}
                        className="inline-flex items-center rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-xs font-medium text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                      >
                        {lang}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Member Activity / Posts */}
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#293548]">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Posts</h2>
              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {memberPosts.length}
              </span>
            </div>
            {memberPosts.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No posts published yet.</p>
            ) : (
              <div className="mt-3 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
                {memberPosts.map((post) => (
                  <article key={post.id} className="py-4 first:pt-1 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <button
                          type="button"
                          onClick={() => onViewProfile?.(post.authorId)}
                          className="font-semibold text-[#0F172A] hover:underline dark:text-[#F1F5F9]"
                        >
                          {post.authorName}
                        </button>
                        <span aria-hidden="true">·</span>
                        <span>{post.topic}</span>
                        <span aria-hidden="true">·</span>
                        <time className="font-mono tabular-nums">
                          {new Date(post.createdAt).toLocaleDateString()}
                        </time>
                      </div>
                      {isSelf && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingPost(post)}
                            className="rounded p-1 text-slate-400 hover:bg-[#F8FAFC] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                            aria-label="Edit post"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                            aria-label="Delete post"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                    <PostViewTracker postId={post.id} onViewed={handleTrackView} />
                    <p
                      onClick={() => trackPostEvent(post.id, 'click')}
                      className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#0F172A] dark:text-[#F1F5F9]"
                    >
                      {post.content}
                    </p>
                    {post.imageUrl && (
                      <div
                        onClick={() => trackPostEvent(post.id, 'click')}
                        className="mt-3 overflow-hidden rounded-lg border border-[#E2E8F0] dark:border-[#293548]"
                      >
                        <img
                          src={post.imageUrl}
                          alt="Post media"
                          referrerPolicy="no-referrer"
                          className="max-h-72 w-full object-cover"
                        />
                      </div>
                    )}
                    {post.videoUrl && (
                      <div onClick={() => trackPostEvent(post.id, 'click')}>
                        <AuthenticatedPostVideo
                          videoUrl={post.videoUrl}
                          durationSeconds={post.videoDurationSeconds}
                        />
                      </div>
                    )}
                    <PostActionBar
                      post={post}
                      isOwn={isSelf}
                      commentsOpen={openCommentsPostId === post.id}
                      onReact={handleReaction}
                      onToggleComments={toggleComments}
                      onRepost={handleRepostPost}
                      onSave={handleSavePost}
                      onOpenAnalytics={setAnalyticsPostId}
                      onTrackClick={(id) => trackPostEvent(id, 'click')}
                    />

                    {openCommentsPostId === post.id && (
                      <div className="mt-3 space-y-3 border-t border-[#E2E8F0] pt-3 dark:border-[#293548]">
                        {(commentsByPost[post.id] || []).map((c) => (
                          <div
                            key={c.id}
                            className={`text-xs ${c.parentId ? 'ml-6 border-l border-[#E2E8F0] pl-3 dark:border-[#293548]' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => onViewProfile?.(c.authorId)}
                                className="font-semibold text-[#0F172A] hover:text-[#2563EB] hover:underline dark:text-[#F1F5F9] dark:hover:text-[#60A5FA]"
                              >
                                {c.authorName}
                              </button>
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => handleLikeComment(post.id, c.id)}
                                  className={`inline-flex items-center gap-1 transition-colors ${
                                    c.likedByMe
                                      ? 'font-medium text-[#2563EB] dark:text-[#60A5FA]'
                                      : 'text-slate-500 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                                  }`}
                                >
                                  <Heart
                                    className={`h-3 w-3 ${c.likedByMe ? 'fill-current' : ''}`}
                                  />
                                  <span className="font-mono tabular-nums">{c.likesCount}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setReplyParentId(c.id)}
                                  className="text-slate-500 hover:text-[#2563EB] dark:text-slate-400 dark:hover:text-[#60A5FA]"
                                >
                                  Reply
                                </button>
                                {c.authorId === user?.id && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteComment(post.id, c.id)}
                                    className="text-slate-400 hover:text-red-600"
                                    aria-label="Delete comment"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                            <p className="mt-0.5 text-slate-700 dark:text-slate-300">{c.content}</p>
                          </div>
                        ))}

                        {replyParentId && (
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>Replying to comment</span>
                            <button
                              type="button"
                              onClick={() => setReplyParentId(null)}
                              className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                            >
                              Cancel reply
                            </button>
                          </div>
                        )}

                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={commentInput[post.id] || ''}
                            onChange={(e) =>
                              setCommentInput((prev) => ({ ...prev, [post.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddComment(post.id);
                              }
                            }}
                            placeholder={replyParentId ? 'Write a reply...' : 'Add a comment...'}
                            className="flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                          />
                          <button
                            type="button"
                            onClick={() => handleAddComment(post.id)}
                            className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                          >
                            Send
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Clean EditProfileModal */}
      {editModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1220]/60 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setEditModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-xl dark:border-[#293548] dark:bg-[#151F30]"
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5 dark:border-[#293548]">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Edit Profile
              </h2>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                disabled={saving}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-[#F8FAFC] dark:text-slate-400 dark:hover:bg-[#1C293E]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Live Cover & Avatar Alignment Preview + Upload Controls */}
              <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] dark:border-[#293548] dark:bg-[#0B1220]">
                <div className="resumind-cover-banner relative h-24 w-full">
                  {coverUrl && (
                    <img
                      src={coverUrl}
                      alt="Cover preview"
                      className="absolute inset-0 z-0 h-full w-full object-cover object-center"
                    />
                  )}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-gradient-to-t from-black/30 to-transparent" />
                </div>
                <div className="relative z-20 flex flex-wrap items-end justify-between gap-4 px-4 pb-4">
                  <div className="flex items-end gap-3">
                    <div className="relative z-20 -mt-8 flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border-4 border-[#F8FAFC] bg-[#2563EB] text-lg font-bold text-white shadow-sm dark:border-[#0B1220]">
                      {avatarUrl ? (
                        <img src={avatarUrl} alt="Avatar preview" className="h-full w-full object-cover object-center" />
                      ) : (
                        (fullName || 'R').charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => avatarInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-slate-50 dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Upload avatar
                      </button>
                      {avatarUrl && (
                        <button
                          type="button"
                          onClick={() => setAvatarUrl('')}
                          className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => coverInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-slate-50 dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Upload cover banner
                    </button>
                    {coverUrl && (
                      <button
                        type="button"
                        onClick={() => setCoverUrl('')}
                        className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleImageUpload(e, 'avatar')}
                  className="hidden"
                />
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleImageUpload(e, 'cover')}
                  className="hidden"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Headline
                  </label>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Current Role
                  </label>
                  <input
                    type="text"
                    value={currentPosition}
                    onChange={(e) => setCurrentPosition(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      City
                    </label>
                    <input
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Country
                    </label>
                    <input
                      type="text"
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                    />
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    About
                  </label>
                  <textarea
                    rows={3}
                    value={about}
                    onChange={(e) => setAbout(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Skills (comma separated)
                  </label>
                  <input
                    type="text"
                    value={skillsText}
                    onChange={(e) => setSkillsText(e.target.value)}
                    placeholder="TypeScript, PostgreSQL, Finance"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Languages
                  </label>
                  <input
                    type="text"
                    value={languagesText}
                    onChange={(e) => setLanguagesText(e.target.value)}
                    placeholder="English, siSwati"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Website
                  </label>
                  <input
                    type="url"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Visibility
                  </label>
                  <select
                    value={visibility}
                    onChange={(e) =>
                      setVisibility(e.target.value as 'public' | 'connections' | 'private')
                    }
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9] dark:focus:border-[#60A5FA]"
                  >
                    <option value="public">Public</option>
                    <option value="connections">Connections only</option>
                    <option value="private">Private</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-6 sm:col-span-2">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={openToWork}
                      onChange={(e) => setOpenToWork(e.target.checked)}
                      className="rounded border-[#E2E8F0] text-[#2563EB] dark:border-[#293548]"
                    />
                    Open to career opportunities
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={showEmail}
                      onChange={(e) => setShowEmail(e.target.checked)}
                      className="rounded border-[#E2E8F0] text-[#2563EB] dark:border-[#293548]"
                    />
                    Show email on profile
                  </label>
                </div>
              </div>

              {/* Experience & Education inside modal */}
              <div className="border-t border-[#E2E8F0] pt-4 dark:border-[#293548]">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Experience &amp; Education
                  </h3>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExperiences((prev) => [
                          ...prev,
                          {
                            id: `exp-${Date.now()}`,
                            title: '',
                            company: '',
                            location: '',
                            startDate: '',
                            endDate: '',
                            current: false,
                            description: '',
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Role
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setEducation((prev) => [
                          ...prev,
                          {
                            id: `edu-${Date.now()}`,
                            institution: '',
                            degree: '',
                            field: '',
                            startYear: '',
                            endYear: '',
                            description: '',
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Education
                    </button>
                  </div>
                </div>

                {experiences.map((exp, idx) => (
                  <div
                    key={exp.id}
                    className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-[#E2E8F0] p-3 sm:grid-cols-2 dark:border-[#293548]"
                  >
                    <input
                      type="text"
                      placeholder="Role Title"
                      value={exp.title}
                      onChange={(e) => {
                        const next = [...experiences];
                        next[idx] = { ...exp, title: e.target.value };
                        setExperiences(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <input
                      type="text"
                      placeholder="Organization"
                      value={exp.company}
                      onChange={(e) => {
                        const next = [...experiences];
                        next[idx] = { ...exp, company: e.target.value };
                        setExperiences(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <input
                      type="text"
                      placeholder="Start (e.g. 2022)"
                      value={exp.startDate}
                      onChange={(e) => {
                        const next = [...experiences];
                        next[idx] = { ...exp, startDate: e.target.value };
                        setExperiences(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <input
                      type="text"
                      placeholder="End (or Present)"
                      value={exp.endDate}
                      onChange={(e) => {
                        const next = [...experiences];
                        next[idx] = { ...exp, endDate: e.target.value };
                        setExperiences(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <textarea
                      rows={2}
                      placeholder="Impact & responsibilities..."
                      value={exp.description}
                      onChange={(e) => {
                        const next = [...experiences];
                        next[idx] = { ...exp, description: e.target.value };
                        setExperiences(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] sm:col-span-2 dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <div className="sm:col-span-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => setExperiences((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-xs text-red-600 hover:underline dark:text-red-400"
                      >
                        Remove Role
                      </button>
                    </div>
                  </div>
                ))}

                {education.map((edu, idx) => (
                  <div
                    key={edu.id}
                    className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-[#E2E8F0] p-3 sm:grid-cols-3 dark:border-[#293548]"
                  >
                    <input
                      type="text"
                      placeholder="Institution"
                      value={edu.institution}
                      onChange={(e) => {
                        const next = [...education];
                        next[idx] = { ...edu, institution: e.target.value };
                        setEducation(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <input
                      type="text"
                      placeholder="Degree & Field"
                      value={edu.degree}
                      onChange={(e) => {
                        const next = [...education];
                        next[idx] = { ...edu, degree: e.target.value };
                        setEducation(next);
                      }}
                      className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Years"
                        value={edu.endYear}
                        onChange={(e) => {
                          const next = [...education];
                          next[idx] = { ...edu, endYear: e.target.value };
                          setEducation(next);
                        }}
                        className="flex-1 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#0B1220] dark:text-[#F1F5F9]"
                      />
                      <button
                        type="button"
                        onClick={() => setEducation((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-xs text-red-600 dark:text-red-400"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-4 dark:border-[#293548]">
                <button
                  type="button"
                  onClick={() => setEditModalOpen(false)}
                  className="rounded-lg border border-[#E2E8F0] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-5 py-2 text-xs font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingPost && (
        <PostModal
          isOpen={Boolean(editingPost)}
          onClose={() => setEditingPost(null)}
          authorName={user?.fullName || 'Member'}
          authorAvatar={myProfile?.avatarUrl}
          initialPost={editingPost}
          onSubmit={async (payload) => {
            await apiFetch(`/api/feed/${editingPost.id}`, {
              method: 'PATCH',
              body: JSON.stringify(payload),
            });
            await loadProfileAndPosts();
          }}
        />
      )}

      <PostAnalyticsModal postId={analyticsPostId} onClose={() => setAnalyticsPostId(null)} />
    </div>
  );
};
