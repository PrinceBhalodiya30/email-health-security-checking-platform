'use client';

import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import { ALERT_POLL_MS, LIVE_QUERY_OPTIONS } from '@/features/live/polling';

export function unreadAlertsKey(userId: string) {
  return ['alerts-unread-count', userId] as const;
}

/** Lightweight unread-alert count, polled while the tab is visible. */
export function useUnreadAlertCount(userId: string | undefined) {
  return useQuery({
    queryKey: unreadAlertsKey(userId ?? 'anon'),
    enabled: Boolean(userId),
    queryFn: () =>
      apiRequest<{ unreadCount: number }>('/notifications/alerts/unread-count'),
    refetchInterval: ALERT_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });
}
