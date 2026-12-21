"use client";

import { useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, Info, Loader2, Mail } from "lucide-react";
import { SendoraLogoMark } from "@/components/brand/sendora-logo";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  getTurnstileSiteKey,
  TurnstileWidget,
} from "@/components/security/turnstile-widget";
import { Suspense, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { PublicFooter } from "@/components/layout/public-footer";
import { PublicNavbar } from "@/components/layout/public-navbar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuthSession } from "@/features/auth/use-auth";
import { getApiBaseUrl } from "@/lib/api/client";
import {
  getPendingClaimScan,
  clearPendingInvite,
  getPendingInvite,
  savePendingClaimScan,
} from "@/lib/auth/scan-token-store";
import { getSafeNextPath, resolvePostLoginTarget } from "@/lib/auth/safe-next";
import { Input } from "@/components/ui/field";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
});

type LoginValues = z.infer<typeof loginSchema>;

const RESEND_COOLDOWN_SECONDS = 60;

function LoginContent() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const tokenParam = searchParams.get("token");
  const claimParam = searchParams.get("claim");
  const nextParam = getSafeNextPath(searchParams.get("next"));
  const oauthErrorParam = searchParams.get("error");
  const authQuery = useAuthSession();

  const [hasPendingClaim, setHasPendingClaim] = useState(false);
  const [hasPendingInvite, setHasPendingInvite] = useState(false);
  const [invitePreview, setInvitePreview] = useState<{
    workspaceName: string;
    role: string;
    invitedEmailHint: string;
    status: string;
  } | null>(null);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [otpFormatError, setOtpFormatError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const captchaRequired = getTurnstileSiteKey().length > 0;
  const otpInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (claimParam) {
      savePendingClaimScan(claimParam);
    }
    setHasPendingClaim(Boolean(claimParam || getPendingClaimScan()));
    const pendingInviteToken = getPendingInvite();
    setHasPendingInvite(Boolean(pendingInviteToken));
    if (!pendingInviteToken) {
      setInvitePreview(null);
      return;
    }
    let cancelled = false;
    fetch(
      `${getApiBaseUrl()}/workspaces/invitations/preview?token=${encodeURIComponent(pendingInviteToken)}`,
      { credentials: "include" },
    )
      .then(async (res) => {
        if (!res.ok) {
          // Unknown or invalid token: stop re-sending it on later pages.
          if (res.status === 404) clearPendingInvite();
          return null;
        }
        return (await res.json()) as {
          workspaceName: string;
          role: string;
          invitedEmailHint: string;
          status: string;
        };
      })
      .then((preview) => {
        if (cancelled) return;
        if (!preview) {
          setHasPendingInvite(Boolean(getPendingInvite()));
          return;
        }
        if (preview.status !== "PENDING") {
          clearPendingInvite();
          setHasPendingInvite(false);
          setInvitePreview(null);
          return;
        }
        setInvitePreview(preview);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [claimParam]);

  useEffect(() => {
    if (
      !authQuery.isLoading &&
      !authQuery.isFetching &&
      !authQuery.isError &&
      authQuery.data &&
      !tokenParam
    ) {
      const hasPending = Boolean(getPendingClaimScan() || getPendingInvite());
      const target = resolvePostLoginTarget(
        hasPending,
        authQuery.data.platformRole,
        nextParam,
      );
      router.replace(target);
    }
  }, [
    authQuery.isLoading,
    authQuery.isFetching,
    authQuery.isError,
    authQuery.data,
    tokenParam,
    nextParam,
    router,
  ]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "" },
  });

  // One-time token: React Strict Mode runs effects twice in dev, so remember what was submitted.
  const submittedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!tokenParam || submittedTokenRef.current === tokenParam) {
      return;
    }
    submittedTokenRef.current = tokenParam;

    const cancelled = false;
    setIsSubmitting(true);
    setErrorMessage(null);

    fetch(`${getApiBaseUrl()}/auth/verify`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: tokenParam }),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
          user?: { platformRole?: string };
        };
        if (!res.ok) {
          throw new Error(
            failureMessage(res, body.message, "Invalid or expired magic link."),
          );
        }
        if (!cancelled) {
          await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
          const hasPending = Boolean(
            getPendingClaimScan() || getPendingInvite(),
          );
          const target = resolvePostLoginTarget(
            hasPending,
            body.user?.platformRole,
            nextParam,
          );
          router.push(target);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : "Magic link verification failed.",
          );
          setIsSubmitting(false);
        }
      });

    // No cleanup cancel: the ref guard already prevents a second request, and cancelling here would
    // discard the only response when Strict Mode simulates an unmount.
  }, [tokenParam, nextParam, router, queryClient]);

  const onSubmitEmail = async (values: LoginValues) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/magic-link`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: values.email,
          ...(captchaToken ? { captchaToken } : {}),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
      };
      if (!res.ok) {
        throw new Error(
          failureMessage(res, body.message, "Unable to send sign-in link."),
        );
      }

      setSubmittedEmail(values.email);
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setStatusMessage(
        body.message ||
          "If your email address is eligible, a sign-in link and 6-digit code have been sent.",
      );
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to send sign-in link.",
      );
    } finally {
      setIsSubmitting(false);
      // Turnstile tokens are single-use; always request a fresh one.
      setCaptchaReset((n) => n + 1);
    }
  };

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const onResendCode = async () => {
    if (!submittedEmail) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    setOtpFormatError(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/magic-link`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: submittedEmail,
          ...(captchaToken ? { captchaToken } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        throw new Error(
          failureMessage(res, body.message, "Unable to resend the code."),
        );
      }
      setOtp("");
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setStatusMessage(
        "If your email address is eligible, a new link and code have been sent.",
      );
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to resend the code.",
      );
    } finally {
      setIsSubmitting(false);
      setCaptchaReset((n) => n + 1);
    }
  };

  const onVerifyOtp = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanedOtp = otp.replaceAll(/\D/g, "");
    if (!submittedEmail || cleanedOtp.length !== 6) {
      setOtpFormatError("Enter a valid 6-digit numeric verification code.");
      setErrorMessage("Enter the 6-digit verification code from your email.");
      otpInputRef.current?.focus();
      return;
    }

    setOtpFormatError(null);
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/verify`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: submittedEmail, otp: cleanedOtp }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
        user?: { platformRole?: string };
      };
      if (!res.ok) {
        throw new Error(
          failureMessage(
            res,
            body.message,
            "Invalid or expired verification code.",
          ),
        );
      }

      await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      const hasPending = Boolean(getPendingClaimScan() || getPendingInvite());
      const target = resolvePostLoginTarget(
        hasPending,
        body.user?.platformRole,
        nextParam,
      );
      router.push(target);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Verification failed.",
      );
      setIsSubmitting(false);
      otpInputRef.current?.focus();
    }
  };

  return (
    <Card variant="elevated" className="w-full max-w-md">
      <div className="text-center">
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary-container text-primary">
          <SendoraLogoMark className="h-6 w-6" />
        </span>
        <h1 className="mt-4 text-[24px] font-bold text-on-surface">
          Sign in to your Email Security Workspace
        </h1>
        <p className="mt-2 text-body text-on-surface-subtle">
          Continue with Google or get a one-time link &amp; 6-digit code in your
          inbox.
        </p>
      </div>

      {hasPendingClaim && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-primary/30 bg-primary-container/60 p-3 text-body-sm text-on-primary-container">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Sign in to save and claim your scan report into your workspace.
          </span>
        </div>
      )}

      {hasPendingInvite && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-primary/30 bg-primary-container/60 p-3 text-body-sm text-on-primary-container">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {invitePreview ? (
              <>
                You&apos;ve been invited to{" "}
                <strong>{invitePreview.workspaceName}</strong> as{" "}
                <strong>{invitePreview.role}</strong> (
                <span className="font-mono">
                  {invitePreview.invitedEmailHint}
                </span>
                ). Sign in with that email address (via Google or Email) to
                accept.
              </>
            ) : (
              <>
                Sign in with the <strong>invited email address</strong> (via
                Google or Email) to accept your workspace invitation.
              </>
            )}
          </span>
        </div>
      )}

      {oauthErrorParam?.startsWith("google_") && !errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
        >
          {oauthErrorParam === "google_unavailable"
            ? "Google sign-in is not available right now. Use the email option instead."
            : "Google sign-in could not be completed. Please try again or use the email option."}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm text-on-pass-container">
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0"
            aria-hidden="true"
          />
          <span>{statusMessage}</span>
        </div>
      )}

      <div className="mt-6">
        <a
          href={`${getApiBaseUrl()}/auth/google`}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-outline bg-surface px-4 py-2.5 text-body font-semibold text-on-surface transition-colors hover:bg-surface-subtle"
        >
          <svg
            viewBox="0 0 18 18"
            className="h-[18px] w-[18px]"
            aria-hidden="true"
          >
            <path
              fill="#4285F4"
              d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
            />
            <path
              fill="#34A853"
              d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"
            />
            <path
              fill="#FBBC05"
              d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z"
            />
            <path
              fill="#EA4335"
              d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"
            />
          </svg>
          Continue with Google
        </a>
      </div>

      <div className="my-5 flex items-center gap-3 text-caption text-on-surface-muted">
        <span className="h-px flex-1 bg-outline-subtle" />
        <span>OR</span>
        <span className="h-px flex-1 bg-outline-subtle" />
      </div>

      {!submittedEmail ? (
        <form
          onSubmit={handleSubmit(onSubmitEmail)}
          noValidate
          className="space-y-4"
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-body-sm font-semibold text-on-surface">
              Work or Store Email Address
            </span>
            <div className="relative flex items-center">
              <Mail
                className="pointer-events-none absolute left-3.5 h-4 w-4 text-on-surface-muted"
                aria-hidden="true"
              />
              <Input
                type="email"
                placeholder="founder@yourstore.com"
                {...register("email")}
                className="w-full rounded-lg border border-outline bg-surface py-2.5 pl-10 pr-4 text-body text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
            {errors.email && (
              <span className="text-caption font-medium text-error">
                {errors.email.message}
              </span>
            )}
          </label>

          {captchaRequired && (
            <TurnstileWidget
              onToken={setCaptchaToken}
              resetSignal={captchaReset}
            />
          )}

          <Button
            type="submit"
            disabled={isSubmitting || (captchaRequired && !captchaToken)}
            className="w-full disabled:opacity-70"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending...
              </>
            ) : (
              "Continue with Email"
            )}
          </Button>
        </form>
      ) : (
        <form onSubmit={onVerifyOtp} className="space-y-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-body-sm font-semibold text-on-surface">
              6-Digit Verification Code
            </span>
            <Input
              ref={otpInputRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              autoComplete="one-time-code"
              maxLength={6}
              value={otp}
              aria-invalid={Boolean(otpFormatError)}
              aria-describedby={otpFormatError ? "otp-format-error" : undefined}
              onChange={(e) => {
                const raw = e.target.value;
                const digitsOnly = raw.replaceAll(/\D/g, "").slice(0, 6);
                if (raw !== digitsOnly) {
                  setOtpFormatError("Only digits (0–9) are allowed.");
                } else {
                  setOtpFormatError(null);
                }
                setOtp(digitsOnly);
              }}
              placeholder="123456"
              className="w-full rounded-lg border border-outline bg-surface px-4 py-2.5 text-center font-mono text-[18px] tracking-widest text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            {otpFormatError && (
              <span
                id="otp-format-error"
                role="alert"
                className="text-caption font-medium text-error"
              >
                {otpFormatError}
              </span>
            )}
          </label>
          <Button
            type="submit"
            disabled={isSubmitting || otp.length !== 6}
            className="w-full"
          >
            {isSubmitting ? "Verifying..." : "Verify Code & Sign In"}
          </Button>
          <button
            type="button"
            onClick={() => {
              setSubmittedEmail(null);
              setOtp("");
              setOtpFormatError(null);
              setErrorMessage(null);
              setStatusMessage(null);
              setResendCooldown(0);
            }}
            className="w-full text-center text-body-sm font-medium text-primary hover:underline cursor-pointer"
          >
            Use a different email
          </button>
          <button
            type="button"
            disabled={isSubmitting || resendCooldown > 0}
            onClick={() => {
              void onResendCode();
            }}
            className="w-full cursor-pointer text-center text-body-sm font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:text-on-surface-muted disabled:no-underline"
          >
            {resendCooldown > 0
              ? `Resend code in ${resendCooldown}s`
              : "Resend code"}
          </button>
        </form>
      )}

      <div className="mt-6 border-t border-outline-subtle pt-4 text-center text-body-sm text-on-surface-muted">
        Want to check a domain now?{" "}
        <Link href="/" className="font-semibold text-primary hover:underline">
          Run a free public scan
        </Link>
      </div>
    </Card>
  );
}

/** Builds a user-facing failure message; on HTTP 429 includes how long to wait. */
function failureMessage(
  res: Response,
  message: string | undefined,
  fallback: string,
): string {
  if (res.status === 429) {
    const seconds = Number.parseInt(res.headers.get("Retry-After") ?? "", 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      const wait =
        seconds >= 90
          ? `${Math.ceil(seconds / 60)} minutes`
          : `${seconds} seconds`;
      return `Too many attempts. Please try again in ${wait}.`;
    }
    return "Too many attempts. Please wait a few minutes and try again.";
  }
  return message || fallback;
}

export default function MagicLinkLoginPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="outline-none flex flex-1 items-center justify-center bg-surface-subtle px-4 py-16"
      >
        <Suspense fallback={<Card className="w-full max-w-md p-8" />}>
          <LoginContent />
        </Suspense>
      </main>

      <PublicFooter />
    </div>
  );
}
