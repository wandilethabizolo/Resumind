import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { AppTab } from '../types';

interface NotificationRow {
  id: number;
  type: string;
  title: string;
  body: string;
  linkTab: AppTab;
  read: boolean;
  createdAt: string;
}

interface NotificationsViewProps {
  onNavigate: (tab: AppTab) => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({ onNavigate }) => {
  const { apiFetch, socket, setUnreadNotifications } = useAuth();
  const { showToast } = useToast();
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ notifications: NotificationRow[] }>('/api/notifications');
      const list = data.notifications || [];
      setItems(list);
      setUnreadNotifications(list.filter((n) => !n.read).length);
    } finally {
      setLoading(false);
    }
  }, [apiFetch, setUnreadNotifications]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!socket) return;
    const onNewNotification = (incoming: NotificationRow) => {
      if (!incoming?.id) return;
      setItems((prev) => {
        if (prev.some((n) => n.id === incoming.id)) return prev;
        return [incoming, ...prev];
      });
    };
    socket.on('notification:new', onNewNotification);
    return () => {
      socket.off('notification:new', onNewNotification);
    };
  }, [socket]);

  const markRead = async (n: NotificationRow) => {
    if (!n.read) {
      try {
        await apiFetch(`/api/notifications/${n.id}/read`, { method: 'POST' });
        setItems((prev) => prev.map((row) => (row.id === n.id ? { ...row, read: true } : row)));
        setUnreadNotifications((c) => Math.max(0, c - 1));
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'Unable to mark alert as read', 'error');
      }
    }
    if (n.linkTab) {
      onNavigate(n.linkTab);
    }
  };

  const markAllRead = async () => {
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      setItems((prev) => prev.map((row) => ({ ...row, read: true })));
      setUnreadNotifications(0);
      showToast('All alerts marked as read.', 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Unable to update alerts', 'error');
    }
  };

  const unreadCount = items.filter((n) => !n.read).length;
  const displayedItems = filter === 'unread' ? items.filter((n) => !n.read) : items;

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-4 dark:border-[#293548]">
        <div>
          <h1 className="font-display text-xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">
            Alerts
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Invitations, reactions, comments, likes, messages, and application updates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg bg-[#F1F5F9] p-1 dark:bg-[#151F30]">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                filter === 'all'
                  ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#1C293E] dark:text-[#F1F5F9]'
                  : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
              }`}
            >
              All <span className="ml-1 font-mono tabular-nums opacity-75">{items.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setFilter('unread')}
              className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                filter === 'unread'
                  ? 'bg-white text-[#0F172A] shadow-sm dark:bg-[#1C293E] dark:text-[#F1F5F9]'
                  : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
              }`}
            >
              Unread{' '}
              <span className="ml-1 font-mono tabular-nums opacity-75">{unreadCount}</span>
            </button>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] dark:border-[#293548] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E]"
            >
              <CheckCheck className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
              Mark All Read
            </button>
          )}
        </div>
      </div>

      <div className="divide-y divide-[#E2E8F0] overflow-hidden rounded-xl border border-[#E2E8F0] bg-white dark:divide-[#293548] dark:border-[#293548] dark:bg-[#151F30]">
        {loading ? (
          <div className="divide-y divide-[#E2E8F0] dark:divide-[#293548]" aria-busy="true" aria-label="Loading alerts">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="flex animate-pulse items-start justify-between gap-4 p-4">
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-1/2 rounded bg-slate-200 dark:bg-[#293548]" />
                  <div className="h-3 w-3/4 rounded bg-slate-100 dark:bg-[#1C293E]" />
                </div>
                <div className="h-3 w-16 rounded bg-slate-100 dark:bg-[#1C293E]" />
              </div>
            ))}
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="flex flex-col items-center p-10 text-center text-slate-500 dark:text-slate-400">
            <Bell className="h-6 w-6 text-slate-400" />
            <p className="mt-2 text-sm">
              {filter === 'unread' ? 'No unread alerts right now.' : 'You are all caught up.'}
            </p>
          </div>
        ) : (
          displayedItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => markRead(item)}
              className={`flex w-full items-start justify-between gap-4 p-4 text-left transition-colors ${
                item.read
                  ? 'hover:bg-[#F8FAFC] dark:hover:bg-[#1C293E]/60'
                  : 'bg-blue-50/60 hover:bg-blue-50 dark:bg-[#1C293E]/70 dark:hover:bg-[#1C293E]'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {!item.read && (
                  <span
                    className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#2563EB] dark:bg-[#60A5FA]"
                    aria-hidden="true"
                  />
                )}
                <div>
                  <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    {item.title}
                  </p>
                  {item.body && (
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{item.body}</p>
                  )}
                </div>
              </div>
              <span className="shrink-0 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {new Date(item.createdAt).toLocaleDateString()}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
};
