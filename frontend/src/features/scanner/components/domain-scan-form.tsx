'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertCircle, Globe, Loader2, Radar, Zap } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  getTurnstileSiteKey,
  TurnstileWidget,
} from '@/components/security/turnstile-widget';
import { Button } from '@/components/ui/button';
import { DomainChip } from '@/components/ui/chip';
import { useCreatePublicScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { ApiError } from '@/lib/api/client';
import { QUICK_TRY_DOMAINS } from '@/lib/constants/checks';
import {
  DomainScanFormValues,
  domainScanSchema,
} from '@/lib/validations/scan';
import { Input } from '@/components/ui/field';

export function DomainScanForm({
  inputId = 'store-domain-input',
  showQuickDomains = true,
}: Readonly<{
  inputId?: string;
  showQuickDomains?: boolean;
}>) {
  const router = useRouter();
  const mutation = useCreatePublicScanMutation();
  const [isNavigating, setIsNavigating] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  // The API only demands a challenge after repeated requests from one IP.
  const [captchaNeeded, setCaptchaNeeded] = useState(false);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<DomainScanFormValues>({
    resolver: zodResolver(domainScanSchema),
    defaultValues: { domain: '' },
  });

  const onSubmit = async (values: DomainScanFormValues) => {
    try {
      const result = await mutation.mutateAsync({
        domain: values.domain,
        ...(captchaToken ? { captchaToken } : {}),
      });
      setIsNavigating(true);
      router.push(`/scans/${result.scanId}`);
    } catch (error) {
      setIsNavigating(false);
      if (
        error instanceof ApiError &&
        /captcha/i.test(error.message) &&
        getTurnstileSiteKey()
      ) {
        setCaptchaNeeded(true);
      }
      // Tokens are single-use; get a fresh one for any retry.
      setCaptchaReset((n) => n + 1);
      // Error surfaced via mutation.error
    }
  };

  const isSubmitting = mutation.isPending || isNavigating;

  let apiError: string | null = null;
  if (mutation.error instanceof ApiError) {
    apiError = mutation.error.message;
  } else if (mutation.error) {
    apiError = 'Unable to start the scan right now. Please check your connection and try again.';
  }

  return (
    <div className="mx-auto w-full max-w-3xl">
      <form
        onSubmit={handleSubmit(onSubmit)}
        noValidate
        className="rounded-2xl border border-outline-subtle bg-surface p-3 shadow-sm sm:p-4"
      >
        <label
          htmlFor={inputId}
          className="mb-1.5 block text-left text-body-sm font-semibold text-on-surface"
        >
          Store domain
        </label>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex flex-1 items-center">
            <Globe
              className="pointer-events-none absolute left-3.5 h-5 w-5 text-on-surface-muted"
              aria-hidden="true"
            />
            <Input
              id={inputId}
              type="text"
              placeholder="yourdomain.com"
              inputMode="url"
              autoComplete="off"
              {...register('domain')}
              className="w-full rounded-lg border border-outline bg-surface py-3 pl-11 pr-4 font-mono text-body font-medium text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>

          <Button
            type="submit"
            size="lg"
            disabled={isSubmitting || (captchaNeeded && !captchaToken)}
            className="w-full sm:w-auto"
          >
            {isSubmitting ? (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            ) : (
              <Radar className="h-5 w-5" aria-hidden="true" />
            )}
            <span>{isSubmitting ? 'Starting scan...' : 'Scan Domain'}</span>
          </Button>
        </div>

        {captchaNeeded && (
          <div className="mt-3 flex justify-center">
            <TurnstileWidget
              onToken={setCaptchaToken}
              resetSignal={captchaReset}
            />
          </div>
        )}

        {errors.domain && (
          <p
            role="alert"
            className="mt-2.5 flex items-center gap-1.5 text-body-sm font-medium text-error"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errors.domain.message}</span>
          </p>
        )}

        {apiError && (
          <p
            role="alert"
            className="mt-2.5 flex items-center gap-1.5 text-body-sm font-medium text-error"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{apiError}</span>
          </p>
        )}
      </form>

      {showQuickDomains && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5 text-body-sm text-on-surface-muted">
          <span>Try a real domain:</span>
          {QUICK_TRY_DOMAINS.map((domain) => (
            <DomainChip
              key={domain}
              onClick={() => {
                setValue('domain', domain, { shouldValidate: true });
              }}
            >
              <Zap className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span>{domain}</span>
            </DomainChip>
          ))}
        </div>
      )}
    </div>
  );
}
