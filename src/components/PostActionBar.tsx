import React from 'react';
import { BarChart2, Bookmark, MessageSquare } from 'lucide-react';
import { PostDownloadMenu, PostShareMenu } from '../lib/postMedia';
import { FeedPost, ReactionType } from '../types';
import { PostReactionButton, ReactionSummary } from './ReactionPicker';

interface PostActionBarProps {
  post: FeedPost;
  isOwn: boolean;
  commentsOpen?: boolean;
  onReact: (postId: number, type: ReactionType) => void;
  onToggleComments: (postId: number) => void;
  onRepost?: (post: FeedPost) => Promise<void> | void;
  onSave: (postId: number) => void;
  onOpenAnalytics?: (postId: number) => void;
  onTrackClick?: (postId: number) => void;
}

export const PostActionBar: React.FC<PostActionBarProps> = ({
  post,
  isOwn,
  commentsOpen = false,
  onReact,
  onToggleComments,
  onRepost,
  onSave,
  onOpenAnalytics,
  onTrackClick,
}) => {
  const trackClick = () => onTrackClick?.(post.id);

  return (
    <>
      {(post.reactionCount > 0 || (isOwn && onOpenAnalytics)) && (
        <div className="mt-3 flex min-h-7 flex-wrap items-center justify-between gap-2">
          <div>
            <ReactionSummary
              reactionCount={post.reactionCount}
              reactionBreakdown={post.reactionBreakdown}
              className="mt-0"
            />
          </div>
          {isOwn && onOpenAnalytics && (
            <button
              type="button"
              onClick={() => onOpenAnalytics(post.id)}
              title="View post analytics"
              className="ml-auto inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#E2E8F0] px-2.5 text-[11px] font-medium text-[#0F172A] transition-colors hover:border-[#2563EB] hover:bg-[#F8FAFC] hover:text-[#2563EB] focus-visible:outline-2 focus-visible:outline-[#2563EB] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:border-[#60A5FA] dark:hover:bg-[#1C293E] dark:hover:text-[#60A5FA] dark:focus-visible:outline-[#60A5FA]"
            >
              <BarChart2 className="h-3.5 w-3.5 shrink-0" />
              <span>View Analytics</span>
            </button>
          )}
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-between gap-0.5 border-t border-[#E2E8F0] pt-1.5 sm:grid sm:grid-cols-5 sm:gap-1 dark:border-[#293548]">
        <div className="flex min-w-0 justify-start sm:w-full sm:justify-center">
          <PostReactionButton
            userReaction={post.userReaction}
            reactionCount={post.reactionCount}
            fullWidth
            onReact={(type) => {
              trackClick();
              onReact(post.id, type);
            }}
          />
        </div>

        <button
          type="button"
          onClick={() => {
            trackClick();
            onToggleComments(post.id);
          }}
          aria-expanded={commentsOpen}
          aria-label={`Comments (${post.commentCount})`}
          title={`Comments (${post.commentCount})`}
          className={`inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium transition-colors hover:bg-[#F1F5F9] focus-visible:outline-2 focus-visible:outline-[#2563EB] sm:w-full sm:px-2.5 sm:text-xs dark:hover:bg-[#1C293E] dark:focus-visible:outline-[#60A5FA] ${
            commentsOpen
              ? 'text-[#2563EB] dark:text-[#60A5FA]'
              : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" />
          <span className="font-mono tabular-nums">{post.commentCount}</span>
          <span className="hidden sm:inline">Comments</span>
        </button>

        <div className="flex min-w-0 justify-center sm:w-full">
          <PostShareMenu
            post={post}
            onRepost={onRepost}
            fullWidth
            menuAlign="center"
            onActionClick={trackClick}
          />
        </div>

        <div className="flex min-w-0 justify-center sm:w-full">
          <PostDownloadMenu
            post={post}
            fullWidth
            menuAlign="right"
            onActionClick={trackClick}
          />
        </div>

        <button
          type="button"
          onClick={() => {
            trackClick();
            onSave(post.id);
          }}
          aria-pressed={Boolean(post.isSaved)}
          title={post.isSaved ? 'Remove from saved posts' : 'Save post'}
          className={`inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium transition-colors hover:bg-[#F1F5F9] focus-visible:outline-2 focus-visible:outline-[#2563EB] sm:w-full sm:px-2.5 sm:text-xs dark:hover:bg-[#1C293E] dark:focus-visible:outline-[#60A5FA] ${
            post.isSaved
              ? 'text-[#2563EB] dark:text-[#60A5FA]'
              : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
          }`}
        >
          <Bookmark className={`h-3.5 w-3.5 shrink-0 ${post.isSaved ? 'fill-current' : ''}`} />
          <span>{post.isSaved ? 'Saved' : 'Save'}</span>
        </button>
      </div>
    </>
  );
};
