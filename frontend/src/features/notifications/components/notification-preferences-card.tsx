'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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

  const prefs = prefsQuery.data;
  const subPreferences = [
    {
      field: 'criticalAlerts',
      label: 'Critical & High Security Alerts',
      description:
        'Immediate emails for urgent SPF, DKIM, DMARC, or domain security issues.',
    },
    {
      field: 'warningAlerts',
      label: 'Warning & Configuration Drift Alerts',
      description:
        'Alerts when non-critical DNS or configuration changes are detected.',
    },
    {
      field: 'dailySummary',
      label: 'Daily Summary',
      description:
        'Your choice is saved with your account. Daily summary emails are not being sent yet.',
    },
    {
      field: 'weeklySummary',
      label: 'Weekly Posture Digest',
      description:
        'A weekly summary of your domains’ email health and score changes.',
    },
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
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-outline-subtle px-4 py-3">
            <div>
              <span className="block text-body font-medium text-on-surface">
                Email Notifications Enabled
              </span>
              <span className="block text-body-sm text-on-surface-subtle">
                Master switch for all alert and digest emails sent to your
                account.
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.emailEnabled}
              onChange={(e) =>
                updatePrefMutation.mutate({ emailEnabled: e.target.checked })
              }
              className="h-4 w-4 shrink-0 accent-primary"
            />
          </label>

          <div
            className={`space-y-2.5 pl-4 border-l-2 border-outline-subtle transition-opacity ${
              prefs.emailEnabled ? '' : 'opacity-50'
            }`}
          >
            {subPreferences.map(({ field, label, description }) => (
              <label
                key={field}
                className={`flex items-center justify-between gap-4 rounded-lg border border-outline-subtle px-4 py-3 ${
                  prefs.emailEnabled
                    ? 'cursor-pointer'
                    : 'cursor-not-allowed'
                }`}
              >
                <div>
                  <span className="block text-body font-medium text-on-surface">
                    {label}
                  </span>
                  <span className="block text-body-sm text-on-surface-subtle">
                    {description}
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={prefs[field]}
                  disabled={!prefs.emailEnabled}
                  onChange={(e) =>
                    updatePrefMutation.mutate({ [field]: e.target.checked })
                  }
                  className="h-4 w-4 shrink-0 accent-primary disabled:cursor-not-allowed"
                />
              </label>
            ))}
          </div>
        </>
      ) : null}
    </Card>
  );
}
