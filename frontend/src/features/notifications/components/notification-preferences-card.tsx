'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Input } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api/client';

export interface NotificationPreferences {
  emailEnabled: boolean;
  criticalAlerts: boolean;
  warningAlerts: boolean;
  dailySummary: boolean;
  weeklySummary: boolean;
  slackEnabled: boolean;
  teamsEnabled: boolean;
  slackConfigured: boolean;
  teamsConfigured: boolean;
  slackWebhookUrl?: string;
  teamsWebhookUrl?: string;
}

export function NotificationPreferencesCard({
  userId,
}: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [slackWebhookUrl, setSlackWebhookUrl] = useState('');
  const [teamsWebhookUrl, setTeamsWebhookUrl] = useState('');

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
    mutationFn: (channel: 'EMAIL' | 'SLACK' | 'TEAMS') =>
      apiRequest<{ sent: true; channel: 'EMAIL' | 'SLACK' | 'TEAMS' }>(
        '/notifications/test-alert',
        {
          method: 'POST',
          body: { channel },
        },
      ),
    onSuccess: (res) => {
      setErrorMsg(null);
      setSavedMsg(`${res.channel} test alert sent.`);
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
    ['slackEnabled', 'Slack Notifications'],
    ['teamsEnabled', 'Microsoft Teams Notifications'],
  ] as const;

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-h3 font-semibold text-on-surface">
            Notification Preferences
          </h2>
          <p className="mt-0.5 text-body-sm text-on-surface-subtle">
            Choose which alerts and digests you receive, and configure webhook
            channels. Security and monitoring alerts are delivered for
            workspaces on Protect.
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
              onClick={() => sendTestMutation.mutate('EMAIL')}
            >
              Send test email
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-2 rounded-lg border border-outline-subtle p-4">
              <p className="text-body-sm font-semibold text-on-surface">Slack</p>
              <p className="text-caption text-on-surface-muted">
                {prefs.slackConfigured
                  ? 'Webhook configured'
                  : 'Webhook not configured'}
              </p>
              <Input
                type="url"
                aria-label="Slack webhook URL"
                value={slackWebhookUrl}
                onChange={(e) => setSlackWebhookUrl(e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={!slackWebhookUrl || updatePrefMutation.isPending}
                  onClick={() =>
                    updatePrefMutation.mutate({
                      slackWebhookUrl,
                      slackEnabled: true,
                    })
                  }
                >
                  Save Slack
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!prefs.slackConfigured || sendTestMutation.isPending}
                  onClick={() => sendTestMutation.mutate('SLACK')}
                >
                  Send Test
                </Button>
              </div>
            </div>

            <div className="space-y-2 rounded-lg border border-outline-subtle p-4">
              <p className="text-body-sm font-semibold text-on-surface">
                Microsoft Teams
              </p>
              <p className="text-caption text-on-surface-muted">
                {prefs.teamsConfigured
                  ? 'Webhook configured'
                  : 'Webhook not configured'}
              </p>
              <Input
                type="url"
                aria-label="Microsoft Teams webhook URL"
                value={teamsWebhookUrl}
                onChange={(e) => setTeamsWebhookUrl(e.target.value)}
                placeholder="https://...webhook.office.com/..."
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={!teamsWebhookUrl || updatePrefMutation.isPending}
                  onClick={() =>
                    updatePrefMutation.mutate({
                      teamsWebhookUrl,
                      teamsEnabled: true,
                    })
                  }
                >
                  Save Teams
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!prefs.teamsConfigured || sendTestMutation.isPending}
                  onClick={() => sendTestMutation.mutate('TEAMS')}
                >
                  Send Test
                </Button>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </Card>
  );
}
