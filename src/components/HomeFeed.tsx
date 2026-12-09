import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  Edit3,
  Film,
  Flag,
  Heart,
  ImagePlus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { AuthenticatedPostVideo } from '../lib/postMedia';
import { AppTab, FeedPost, ReactionType } from '../types';
import { PostActionBar } from './PostActionBar';
import { PostAnalyticsModal, PostViewTracker } from './PostAnalyticsModal';
import { PostModal } from './PostModal';
import { ReportModal } from './ReportModal';

interface CommentRow {
  id: number;
  postId: number;
  authorId: number;
  parentId: number | null;
  content: string;
  authorName: string;
  authorHeadline: string;
  authorAvatar: string;
  likesCount: number;
  likedByMe: boolean;
  createdAt: string;
}

interface HomeFeedProps {
  onNavigate: (tab: AppTab) => void;
  onViewProfile: (userId: number) => void;
  focusedPostId?: number | null;
  onClearFocusedPost?: () => void;
  onOpenQuickSetup?: () => void;
}

export const HomeFeed: React.FC<HomeFeedProps> = ({
  onNavigate,
  onViewProfile,
  focusedPostId,
  onClearFocusedPost,
  onOpenQuickSetup,
}) => {
  const { user, profile, apiFetch, socket } = useAuth();
  const { showToast } = useToast();
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [trendingTopics, setTrendingTopics] = useState<Array<{ topic: string; count: number }>>([]);
  const [suggestedOrgs, setSuggestedOrgs] = useState<
    Array<{ id: number; name: string; industry: string; location: string; country: string; verified: boolean }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [activeTopic, setActiveTopic] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [scope, setScope] = useState<'all' | 'connections'>('all');
  const [pendingNewPostsCount, setPendingNewPostsCount] = useState(0);

  // Modal composer state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalFocusMedia, setModalFocusMedia] = useState(false);
  const [modalFocusVideo, setModalFocusVideo] = useState(false);
  const [modalPostType, setModalPostType] = useState<'update' | 'achievement' | 'article'>('update');
  const [editingPost, setEditingPost] = useState<FeedPost | null>(null);

  // Comments & reporting state
  const [openCommentsPostId, setOpenCommentsPostId] = useState<number | null>(null);
  const [commentsByPost, setCommentsByPost] = useState<Record<number, CommentRow[]>>({});
  const [commentInput, setCommentInput] = useState<Record<number, string>>({});
  const [replyParentId, setReplyParentId] = useState<number | null>(null);
  const [reportTarget, setReportTarget] = useState<{ id: number; label: string } | null>(null);
  const [analyticsPostId, setAnalyticsPostId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [hasUploadedCv, setHasUploadedCv] = useState<boolean | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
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

  const loadFeed = useCallback(
    async (offset = 0, append = false) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      try {
        const qs = new URLSearchParams();
        if (focusedPostId) qs.set('postId', String(focusedPostId));
        if (activeTopic) qs.set('topic', activeTopic);
        if (savedOnly) qs.set('saved', 'true');
        if (scope === 'connections') qs.set('scope', 'connections');
        qs.set('limit', '20');
        qs.set('offset', String(offset));

        const data = await apiFetch<{
          posts: FeedPost[];
          hasMore?: boolean;
          trendingTopics: Array<{ topic: string; count: number }>;
          suggestedOrganizations: Array<{
            id: number;
            name: string;
            industry: string;
            location: string;
            country: string;
            verified: boolean;
          }>;
        }>(`/api/feed?${qs.toString()}`);

        const nextPosts = data.posts || [];
        setPosts((prev) => (append ? [...prev, ...nextPosts] : nextPosts));
        setHasMore(Boolean(data.hasMore));
        if (!append) {
          setTrendingTopics(data.trendingTopics || []);
          setSuggestedOrgs(data.suggestedOrganizations || []);
          setPendingNewPostsCount(0);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load feed');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [activeTopic, apiFetch, focusedPostId, savedOnly, scope]
  );

  useEffect(() => {
    loadFeed(0, false);
  }, [loadFeed]);

  useEffect(() => {
    if (!user?.id) return;
    try {
      const dismissed = window.localStorage.getItem(`resumind_onboarding_done_${user.id}`) === '1';
      setOnboardingDismissed(dismissed);
    } catch {
      // ignore storage restrictions
    }
    apiFetch<{ cvs?: Array<{ id: number }> }>('/api/career/cvs')
      .then((res) => setHasUploadedCv(Array.isArray(res?.cvs) && res.cvs.length > 0))
      .catch(() => setHasUploadedCv(true));
  }, [apiFetch, user?.id]);

  useEffect(() => {
    if (!socket) return;
    const onNewPost = (payload: { postId?: number; authorId?: number }) => {
      if (!payload?.postId || payload.authorId === user?.id) return;
      setPendingNewPostsCount((c) => c + 1);
    };
    socket.on('post:new', onNewPost);
    return () => {
      socket.off('post:new', onNewPost);
    };
  }, [socket, user?.id]);

  const openCreateModal = (opts?: {
    focusMedia?: boolean;
    focusVideo?: boolean;
    postType?: 'update' | 'achievement' | 'article';
  }) => {
    setEditingPost(null);
    setModalFocusMedia(Boolean(opts?.focusMedia));
    setModalFocusVideo(Boolean(opts?.focusVideo));
    setModalPostType(opts?.postType || 'update');
    setModalOpen(true);
  };

  const openEditModal = (post: FeedPost) => {
    setEditingPost(post);
    setModalFocusMedia(false);
    setModalFocusVideo(false);
    setModalOpen(true);
  };

  const handleModalSubmit = async (payload: {
    content: string;
    topic: string;
    postType: 'update' | 'achievement' | 'article';
    visibility: 'public' | 'connections';
    imageUrl: string | null;
    videoUrl: string | null;
    videoDurationSeconds: number | null;
  }) => {
    if (editingPost) {
      await apiFetch(`/api/feed/${editingPost.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      showToast('Post updated.', 'success');
    } else {
      await apiFetch('/api/feed', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast('Post published to your feed.', 'success');
    }
    await loadFeed(0, false);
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
      setPosts((prev) =>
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

  const handleSave = async (postId: number) => {
    const target = posts.find((p) => p.id === postId);
    const prevSaved = Boolean(target?.isSaved);
    const nextSaved = !prevSaved;

    setPosts((prev) =>
      savedOnly && !nextSaved
        ? prev.filter((p) => p.id !== postId)
        : prev.map((p) => (p.id === postId ? { ...p, isSaved: nextSaved } : p))
    );

    try {
      await apiFetch(`/api/feed/${postId}/save`, { method: 'POST' });
      showToast(nextSaved ? 'Post saved.' : 'Removed from saved posts.', 'success');
    } catch (err: unknown) {
      if (savedOnly && !nextSaved && target) {
        await loadFeed(0, false);
      } else {
        setPosts((prev) =>
          prev.map((p) => (p.id === postId ? { ...p, isSaved: prevSaved } : p))
        );
      }
      showToast(err instanceof Error ? err.message : 'Unable to update saved post', 'error');
    }
  };

  const handleRepost = async (post: FeedPost) => {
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
      await loadFeed(0, false);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to repost', 'error');
    }
  };

  const handleDeletePost = async (postId: number) => {
    try {
      await apiFetch(`/api/feed/${postId}`, { method: 'DELETE' });
      setPosts((prev) => prev.filter((p) => p.id !== postId));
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
      setPosts((prev) =>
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
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId ? { ...p, commentCount: Math.max(0, p.commentCount - 1) } : p
        )
      );
      showToast('Comment removed.', 'info');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to delete comment', 'error');
    }
  };

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-12">
      {/* Left Rail: Profile Card & Live Widgets */}
      <aside className="space-y-4 lg:col-span-4">
        <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white dark:border-[#293548] dark:bg-[#151F30]">
          <div className="resumind-cover-banner relative h-20 w-full">
            {profile?.coverUrl && (
              <img
                src={profile.coverUrl}
                alt="Cover banner"
                referrerPolicy="no-referrer"
                className="absolute inset-0 z-0 h-full w-full object-cover object-center"
              />
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-gradient-to-t from-black/25 to-transparent" />
          </div>
          <div className="relative z-20 px-4 pb-4">
            <button
              type="button"
              onClick={() => user && onViewProfile(user.id)}
              className="relative z-20 -mt-8 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border-4 border-white bg-[#2563EB] text-lg font-bold text-white shadow-sm dark:border-[#151F30]"
            >
              {profile?.avatarUrl ? (
                <img
                  src={profile.avatarUrl}
                  alt={user?.fullName || 'Profile'}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover object-center"
                />
              ) : (
                (user?.fullName || 'R').charAt(0).toUpperCase()
              )}
            </button>

            <button
              type="button"
              onClick={() => user && onViewProfile(user.id)}
              className="mt-2.5 block text-left text-base font-semibold text-[#0F172A] hover:text-[#2563EB] hover:underline dark:text-[#F1F5F9] dark:hover:text-[#60A5FA]"
            >
              {user?.fullName}
            </button>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              {profile?.headline || 'Add your professional headline'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {profile?.location || 'Mbabane'}, {profile?.country || 'Eswatini'}
            </p>

            <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-[#E2E8F0] pt-3 text-xs dark:border-[#293548]">
              <button
                type="button"
                onClick={() => user && onViewProfile(user.id)}
                className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
              >
                View Profile
              </button>
              <button
                type="button"
                onClick={() => setSavedOnly((v) => !v)}
                className="font-medium text-[#0F172A] hover:underline dark:text-slate-300"
              >
                {savedOnly ? 'All Posts' : 'Saved Posts'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('coach')}
                className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
              >
                AI Job Coach
              </button>
              <button
                type="button"
                onClick={() => onNavigate('employers')}
                className="font-medium text-[#0F172A] hover:underline dark:text-slate-300"
              >
                Post a Job
              </button>
            </div>
          </div>
        </div>

        {trendingTopics.length > 0 && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Active Topics
            </h3>
            <div className="mt-2 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {trendingTopics.map((item) => (
                <button
                  key={item.topic}
                  type="button"
                  onClick={() => setActiveTopic(item.topic)}
                  className="flex w-full items-center justify-between py-2 text-left text-xs transition-colors hover:text-[#2563EB] dark:hover:text-[#60A5FA]"
                >
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {item.topic}
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums dark:text-slate-400">
                    {item.count}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {suggestedOrgs.length > 0 && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Organizations
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('jobs')}
                className="text-xs font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
              >
                Jobs
              </button>
            </div>
            <div className="mt-2 divide-y divide-[#E2E8F0] dark:divide-[#293548]">
              {suggestedOrgs.map((org) => (
                <div key={org.id} className="py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {org.name}
                    </span>
                    {org.verified && (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {org.industry} · {org.location}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* Main Feed Column */}
      <main className="space-y-4 lg:col-span-8">
        {/* Clean LinkedIn-style PostUpdate trigger card */}
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => user && onViewProfile(user.id)}
              className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2563EB] text-sm font-bold text-white"
            >
              {profile?.avatarUrl ? (
                <img
                  src={profile.avatarUrl}
                  alt={user?.fullName || 'Profile'}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                (user?.fullName || 'R').charAt(0).toUpperCase()
              )}
            </button>
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="flex-1 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 text-left text-sm font-medium text-slate-600 transition-colors hover:bg-[#F1F5F9] dark:border-[#293548] dark:bg-[#0B1220] dark:text-slate-300 dark:hover:bg-[#1C293E]"
            >
              Start a post
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-2.5 dark:border-[#293548]">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => openCreateModal({ focusMedia: true })}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:bg-[#1C293E]"
              >
                <ImagePlus className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                Photo
              </button>
              <button
                type="button"
                onClick={() => openCreateModal({ focusVideo: true })}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:bg-[#1C293E]"
              >
                <Film className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Video (≤ 3m)
              </button>
              <button
                type="button"
                onClick={() => openCreateModal({ postType: 'achievement' })}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:bg-[#1C293E]"
              >
                <Award className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                Milestone
              </button>
            </div>

            <div className="flex items-center rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-[#0B1220]">
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  scope === 'all'
                    ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#151F30] dark:text-[#F1F5F9]'
                    : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                }`}
              >
                All Updates
              </button>
              <button
                type="button"
                onClick={() => setScope('connections')}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  scope === 'connections'
                    ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#151F30] dark:text-[#F1F5F9]'
                    : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
                }`}
              >
                Connections
              </button>
            </div>
          </div>

          {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>

        {!onboardingDismissed &&
          hasUploadedCv !== null &&
          (!(profile?.headline && profile.headline !== 'Professional on ResuMind' && (profile.skills?.length ?? 0) >= 2) ||
            !hasUploadedCv) && (
            <section className="rounded-xl border border-[#2563EB]/30 bg-white p-4 dark:border-[#60A5FA]/30 dark:bg-[#151F30]">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    Complete Your ResuMind Setup
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    Finish these steps to unlock personalized AI job coaching and one-click applications.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenQuickSetup && (
                    <button
                      type="button"
                      onClick={onOpenQuickSetup}
                      className="shrink-0 whitespace-nowrap rounded-lg bg-[#2563EB] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                    >
                      Quick Setup
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      if (user?.id) {
                        try {
                          window.localStorage.setItem(`resumind_onboarding_done_${user.id}`, '1');
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    aria-label="Dismiss setup checklist"
                    className="rounded p-1 text-slate-400 hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => onNavigate('profile')}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2 text-left text-xs transition-colors hover:border-[#2563EB] dark:border-[#293548] dark:hover:border-[#60A5FA]"
                >
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {profile?.headline && profile.headline !== 'Professional on ResuMind' && (profile.skills?.length ?? 0) >= 2
                      ? 'Profile Ready'
                      : 'Add Headline & Skills'}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('coach')}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2 text-left text-xs transition-colors hover:border-[#2563EB] dark:border-[#293548] dark:hover:border-[#60A5FA]"
                >
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {hasUploadedCv ? 'CV Uploaded' : 'Upload Your CV'}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('jobs')}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2 text-left text-xs transition-colors hover:border-[#2563EB] dark:border-[#293548] dark:hover:border-[#60A5FA]"
                >
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    Explore Open Roles
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                </button>
              </div>
            </section>
          )}

        {pendingNewPostsCount > 0 && (
          <button
            type="button"
            onClick={() => loadFeed(0, false)}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2563EB]/30 bg-blue-50 px-4 py-2 text-xs font-medium text-[#2563EB] transition-colors hover:bg-blue-100 dark:border-[#60A5FA]/30 dark:bg-[#151F30] dark:text-[#60A5FA] dark:hover:bg-[#1C293E]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>
              <span className="font-mono tabular-nums">{pendingNewPostsCount}</span> new{' '}
              {pendingNewPostsCount === 1 ? 'update' : 'updates'} available — Refresh feed
            </span>
          </button>
        )}

        {(focusedPostId || activeTopic || savedOnly) && (
          <div className="flex items-center justify-between rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] dark:border-[#293548] dark:bg-[#151F30] dark:text-slate-300">
            <span>
              {focusedPostId
                ? `Viewing shared post #${focusedPostId}`
                : `Filtering by: ${savedOnly ? 'Saved Posts' : activeTopic}`}
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveTopic('');
                setSavedOnly(false);
                onClearFocusedPost?.();
              }}
              className="font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
            >
              {focusedPostId ? 'Show all feed' : 'Clear filter'}
            </button>
          </div>
        )}

        {loading ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading feed updates">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="animate-pulse rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]"
              >
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 shrink-0 rounded-full bg-slate-200 dark:bg-[#293548]" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-40 rounded bg-slate-200 dark:bg-[#293548]" />
                    <div className="h-2.5 w-56 rounded bg-slate-100 dark:bg-[#1C293E]" />
                  </div>
                </div>
                <div className="mt-4 space-y-2">
                  <div className="h-3 w-full rounded bg-slate-100 dark:bg-[#1C293E]" />
                  <div className="h-3 w-5/6 rounded bg-slate-100 dark:bg-[#1C293E]" />
                  <div className="h-3 w-2/3 rounded bg-slate-100 dark:bg-[#1C293E]" />
                </div>
                <div className="mt-4 flex gap-4 border-t border-[#E2E8F0] pt-3 dark:border-[#293548]">
                  <div className="h-4 w-14 rounded bg-slate-100 dark:bg-[#1C293E]" />
                  <div className="h-4 w-14 rounded bg-slate-100 dark:bg-[#1C293E]" />
                  <div className="h-4 w-14 rounded bg-slate-100 dark:bg-[#1C293E]" />
                </div>
              </div>
            ))}
          </div>
        ) : posts.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-8 text-center dark:border-[#293548] dark:bg-[#151F30]">
            <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {savedOnly
                ? 'No saved posts yet.'
                : scope === 'connections'
                ? 'No updates from your connections yet.'
                : 'Your feed is quiet.'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {savedOnly
                ? 'Bookmark any post to return to it here.'
                : 'Start a post above or connect with colleagues in Network.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {posts.map((post) => {
              const isOwn = post.authorId === user?.id;
              return (
                <article
                  key={post.id}
                  className="rounded-xl border border-[#E2E8F0] bg-white p-4 dark:border-[#293548] dark:bg-[#151F30]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => onViewProfile(post.authorId)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-200 text-sm font-semibold text-[#0F172A] dark:bg-[#293548] dark:text-[#F1F5F9]"
                      >
                        {post.authorAvatar ? (
                          <img
                            src={post.authorAvatar}
                            alt={post.authorName}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          post.authorName.charAt(0).toUpperCase()
                        )}
                      </button>
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onViewProfile(post.authorId)}
                            className="text-left text-sm font-semibold text-[#0F172A] hover:text-[#2563EB] hover:underline dark:text-[#F1F5F9] dark:hover:text-[#60A5FA]"
                          >
                            {post.authorName}
                          </button>
                          {post.organization && (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                              <span aria-hidden="true">·</span>
                              {post.organization.name}
                              {post.organization.verified && (
                                <CheckCircle2 className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                              )}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {post.authorHeadline}
                        </p>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>{post.topic}</span>
                          <span aria-hidden="true">·</span>
                          <time className="font-mono tabular-nums">
                            {new Date(post.createdAt).toLocaleDateString()}
                          </time>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      {isOwn ? (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditModal(post)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                            aria-label="Edit post"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            aria-label="Delete post"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setReportTarget({ id: post.id, label: 'post' })}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                          aria-label="Report post"
                        >
                          <Flag className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <PostViewTracker postId={post.id} onViewed={handleTrackView} />
                  <p
                    onClick={() => trackPostEvent(post.id, 'click')}
                    className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-[#0F172A] dark:text-[#F1F5F9]"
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
                        alt="Post attachment"
                        referrerPolicy="no-referrer"
                        className="max-h-96 w-full object-cover"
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
                    isOwn={isOwn}
                    commentsOpen={openCommentsPostId === post.id}
                    onReact={handleReaction}
                    onToggleComments={toggleComments}
                    onRepost={handleRepost}
                    onSave={handleSave}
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
                              onClick={() => onViewProfile(c.authorId)}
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
                                  className="text-slate-400 hover:text-red-600 dark:hover:text-red-400"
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
                          className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
                        >
                          Send
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}

            {hasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => loadFeed(posts.length, true)}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-5 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] disabled:opacity-50 dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
                >
                  {loadingMore ? 'Loading...' : 'Load older posts'}
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      <PostModal
        isOpen={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditingPost(null);
        }}
        authorName={user?.fullName || 'Member'}
        authorAvatar={profile?.avatarUrl}
        initialPost={editingPost}
        initialFocusMedia={modalFocusMedia}
        initialFocusVideo={modalFocusVideo}
        initialPostType={modalPostType}
        onSubmit={handleModalSubmit}
      />

      {reportTarget && (
        <ReportModal
          targetType="post"
          targetId={reportTarget.id}
          label={reportTarget.label}
          onClose={() => setReportTarget(null)}
        />
      )}

      <PostAnalyticsModal postId={analyticsPostId} onClose={() => setAnalyticsPostId(null)} />
    </div>
  );
};
