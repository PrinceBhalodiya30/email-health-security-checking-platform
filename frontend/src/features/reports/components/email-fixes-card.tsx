'use client';

import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Loader2, Send } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Field, Input, Textarea } from '@/components/ui/field';
import { apiRequest } from '@/lib/api/client';

interface EmailFixesResult {
  status: 'SENT' | 'DEV_NOOP';
  recipient: string;
  replyTo: string;
  stepCount: number;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidDeveloperEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length <= 254 && EMAIL_PATTERN.test(trimmed);
}

/** Emails every fix, with exact DNS values, to a developer. Replies go to the signed-in user. */
export function EmailFixesCard({ scanId }: Readonly<{ scanId: string }>) {
  const [developerEmail, setDeveloperEmail] = useState('');
  const [note, setNote] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      apiRequest<EmailFixesResult>(`/fix-plans/by-scan/${scanId}/email`, {
        method: 'POST',
        body: {
          developerEmail: developerEmail.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      }),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!isValidDeveloperEmail(developerEmail)) {
      setValidationError('Enter a valid email address for your developer.');
      return;
    }
    setValidationError(null);
    mutation.mutate();
  };

  const result = mutation.data;

  return (
    <Card data-testid="email-fixes-card">
      <h2 className="text-h3 font-semibold text-on-surface">
        Email these fixes to your developer
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-subtle">
        We send every fix with the exact DNS values (type, host, current value and new value). Their
        replies come straight back to you. Nothing is changed in your DNS.
      </p>
      <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-3" noValidate>
        <Field label="Developer email" error={validationError}>
          <Input
            type="email"
            name="developerEmail"
            value={developerEmail}
            onChange={(e) => setDeveloperEmail(e.target.value)}
            placeholder="developer@agency.com"
            autoComplete="off"
          />
        </Field>
        <Field label="Message (optional)">
          <Textarea
            name="note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            rows={3}
          />
        </Field>
        {mutation.isError && (
          <Alert variant="error">
            {mutation.error instanceof Error
              ? mutation.error.message
              : 'The email could not be sent.'}
          </Alert>
        )}
        {result && (
          <p
            role="status"
            className="flex items-start gap-2 text-body-sm text-on-surface"
            data-testid="email-fixes-success"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              {result.status === 'DEV_NOOP'
                ? `Development mode: no real email provider is configured, so nothing was delivered to ${result.recipient}.`
                : `Sent ${result.stepCount} fix(es) to ${result.recipient}. Replies will go to ${result.replyTo}.`}
            </span>
          </p>
        )}
        <div>
          <Button type="submit" size="sm" disabled={mutation.isPending}>
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{mutation.isPending ? 'Sending...' : 'Email fixes'}</span>
          </Button>
        </div>
      </form>
    </Card>
  );
}
