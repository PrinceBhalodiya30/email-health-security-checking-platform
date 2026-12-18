'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { SkeletonRows } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api/client';

export interface NotificationPreferences {
  emailEnabled: boolean;
  criticalAlerts: boolean;
  warningAlerts: boolean;
  dailySummary: boolean;
  weeklySummary: boolean;
}

export function NotificationPreferencesCard({
  userId,
}: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const prefsQuery = useQuery({
    queryKey: ['notification-prefs', userId],
    queryFn: () =>
      apiRequest<NotificationPreferences>('/notifications/preferences'),
  });

  const updatePrefMutation = useMutation({
    mutationFn: (patch: Partial<NotificationPreferences>) =>
      apiRequest('/notifications/preferences', {
        method: 'PATCH',
        body: patch,
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setSavedMsg('Notification preferences saved.');
      setTimeout(() => setSavedMsg(null), 3000);
      void queryClient.invalidateQueries({
        queryKey: ['notification-prefs', userId],
      });
    },
    onError: (err: unknown) => {
      setSavedMsg(null);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to update notification preferences.',
      );
    },
  });

  const sendTestMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ sent: true; channel: 'EMAIL' }>('/notifications/test-alert', {
        method: 'POST',
        body: { channel: 'EMAIL' },
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setSavedMsg('Test email sent.');
      setTimeout(() => setSavedMsg(null), 3000);
    },
    onError: (err: unknown) => {
      setSavedMsg(null);
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to send test alert.',
      );
    },
  });

  const prefs = prefsQuery.data;
  const preferenceFields = [
    ['emailEnabled', 'Email Notifications Enabled'],
    ['criticalAlerts', 'Critical & High Security Alerts'],
    ['warningAlerts', 'Warning & Configuration Drift Alerts'],
    ['weeklySummary', 'Weekly Posture Digest'],
  ] as const;

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-h3 font-semibold text-on-surface">
            Notification Preferences
          </h2>
          <p className="mt-0.5 text-body-sm text-on-surface-subtle">
            Choose which email alerts and digests you receive. Security and
            monitoring alerts are delivered for workspaces on Protect.
          </p>
        </div>
        {savedMsg && (
          <span
            role="status"
            aria-live="polite"
            className="text-caption font-semibold text-on-pass-container"
          >
            {savedMsg}
          </span>
        )}
      </div>

      {errorMsg && (
        <Alert variant="error">{errorMsg}</Alert>
      )}

      {prefsQuery.isLoading ? (
        <SkeletonRows rows={3} label="Loading notification preferences" />
      ) : prefsQuery.isError ? (
        <Alert variant="error">Unable to load notification preferences.</Alert>
      ) : prefs ? (
        <>
          {preferenceFields.map(([field, label]) => (
            <label
              key={field}
              className="flex cursor-pointer items-center justify-between rounded-lg border border-outline-subtle px-4 py-3"
            >
              <span className="text-body font-medium text-on-surface">
                {label}
              </span>
              <input
                type="checkbox"
                checked={prefs[field]}
                onChange={(e) =>
                  updatePrefMutation.mutate({ [field]: e.target.checked })
                }
                className="h-4 w-4 accent-primary"
              />
            </label>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-3">
            <p className="text-body-sm text-on-surface-muted">
              Send a test email to your own account address to confirm email
              alerts are delivered.
            </p>
            <Button
              size="sm"
              variant="secondary"
              disabled={sendTestMutation.isPending}
              onClick={() => sendTestMutation.mutate()}
            >
              Send test email
            </Button>
          </div>
        </>
      ) : null}
    </Card>
  );
}
