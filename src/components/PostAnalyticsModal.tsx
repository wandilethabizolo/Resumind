import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  Bookmark,
  Eye,
  MessageSquare,
  MousePointerClick,
  Repeat2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { PostAnalytics } from '../types';
import { REACTION_LIST, ReactionIcon } from './ReactionPicker';

export const PostViewTracker: React.FC<{
  postId: number;
  onViewed: (postId: number) => void;
}> = ({ postId, onViewed }) => {
  const sentinelRef = useRef<HTMLSpanElement | null>(null);
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (triggeredRef.current || !sentinelRef.current || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const el = sentinelRef.current;
    let timer: number | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting && !triggeredRef.current) {
          timer = window.setTimeout(() => {
            if (!triggeredRef.current) {
              triggeredRef.current = true;
              onViewed(postId);
              observer.disconnect();
            }
          }, 500);
        } else if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: 0.4 }
    );
    observer.observe(el);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [onViewed, postId]);

  return <span ref={sentinelRef} className="pointer-events-none block h-px w-full" aria-hidden="true" />;
};

interface PostAnalyticsModalProps {
  postId: number | null;
  onClose: () => void;
}

export const PostAnalyticsModal: React.FC<PostAnalyticsModalProps> = ({ postId, onClose }) => {
  const { apiFetch } = useAuth();
  const [analytics, setAnalytics] = useState<PostAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!postId) {
      setAnalytics(null);
      setError('');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError('');
    apiFetch<{ analytics: PostAnalytics }>(`/api/feed/${postId}/analytics`)
      .then((res) => {
        if (!cancelled) {
          setAnalytics(res.analytics);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load post analytics');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [apiFetch, postId]);

  useEffect(() => {
    if (!postId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, postId]);

  if (!postId) return null;

  const activeReactions = analytics
    ? REACTION_LIST.filter((meta) => (analytics.reactionBreakdown?.[meta.type] ?? 0) > 0)
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1220]/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="post-analytics-title"
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-xl dark:border-[#293548] dark:bg-[#151F30]"
      >
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5 dark:border-[#293548]">
          <div className="flex items-center gap-2">
            <BarChart2 className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
            <h2
              id="post-analytics-title"
              className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
            >
              Post Analytics
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close post analytics"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-[#F8FAFC] dark:text-slate-400 dark:hover:bg-[#1C293E]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {loading ? (
            <div className="space-y-3 py-4">
              <div className="grid grid-cols-3 gap-3">
                {[1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="h-20 animate-pulse rounded-lg bg-[#F1F5F9] dark:bg-[#1C293E]"
                  />
                ))}
              </div>
              <div className="h-24 animate-pulse rounded-lg bg-[#F1F5F9] dark:bg-[#1C293E]" />
            </div>
          ) : error ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
              {error}
            </p>
          ) : analytics ? (
            <>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 dark:border-[#293548] dark:bg-[#0B1220]">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {analytics.topic}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{analytics.visibility}</span>
                  <span aria-hidden="true">·</span>
                  <time className="font-mono tabular-nums">
                    {new Date(analytics.createdAt).toLocaleDateString()}
                  </time>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  {analytics.contentPreview}
                </p>
              </div>

              {/* Primary Metrics */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg border border-[#E2E8F0] p-3 dark:border-[#293548]">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <Eye className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                    <span>Views</span>
                  </div>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                    {analytics.viewsCount}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    {analytics.uniqueViewers} unique{' '}
                    {analytics.uniqueViewers === 1 ? 'viewer' : 'viewers'}
                  </p>
                </div>

                <div className="rounded-lg border border-[#E2E8F0] p-3 dark:border-[#293548]">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <MousePointerClick className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                    <span>Clicks</span>
                  </div>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                    {analytics.clicksCount}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    {analytics.ctr}% click rate
                  </p>
                </div>

                <div className="rounded-lg border border-[#E2E8F0] p-3 dark:border-[#293548]">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <TrendingUp className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Engagements</span>
                  </div>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                    {analytics.totalEngagements}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    {analytics.engagementRate}% rate
                  </p>
                </div>
              </div>

              {/* Engagement Breakdown */}
              <div className="rounded-lg border border-[#E2E8F0] p-4 dark:border-[#293548]">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Engagement Breakdown
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-md bg-[#F8FAFC] px-3 py-2 dark:bg-[#0B1220]">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Reactions</p>
                    <p className="mt-0.5 font-mono text-base font-semibold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                      {analytics.reactionsCount}
                    </p>
                  </div>
                  <div className="rounded-md bg-[#F8FAFC] px-3 py-2 dark:bg-[#0B1220]">
                    <p className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <MessageSquare className="h-3 w-3" /> Comments
                    </p>
                    <p className="mt-0.5 font-mono text-base font-semibold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                      {analytics.commentsCount}
                    </p>
                  </div>
                  <div className="rounded-md bg-[#F8FAFC] px-3 py-2 dark:bg-[#0B1220]">
                    <p className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <Bookmark className="h-3 w-3" /> Saves
                    </p>
                    <p className="mt-0.5 font-mono text-base font-semibold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                      {analytics.savesCount}
                    </p>
                  </div>
                  <div className="rounded-md bg-[#F8FAFC] px-3 py-2 dark:bg-[#0B1220]">
                    <p className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <Repeat2 className="h-3 w-3" /> Reposts
                    </p>
                    <p className="mt-0.5 font-mono text-base font-semibold text-[#0F172A] tabular-nums dark:text-[#F1F5F9]">
                      {analytics.repostsCount}
                    </p>
                  </div>
                </div>

                {activeReactions.length > 0 && (
                  <div className="mt-3 border-t border-[#E2E8F0] pt-3 dark:border-[#293548]">
                    <p className="mb-2 text-[11px] font-medium text-slate-500 dark:text-slate-400">Reactions by emotion</p>
                    <div className="flex flex-wrap gap-2">
                      {activeReactions.map((meta) => (
                        <div
                          key={meta.type}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs dark:border-[#293548]"
                        >
                          <ReactionIcon type={meta.type} size={16} />
                          <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                            {meta.label}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                            {analytics.reactionBreakdown[meta.type]}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
