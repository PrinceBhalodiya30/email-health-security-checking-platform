/**
 * Validates an internal post-login redirect path so open-redirect URLs
 * (e.g. //evil.com, https://evil.com, javascript:...) are always rejected.
 */
export function getSafeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\')
  ) {
    return null;
  }
  if (trimmed === '/dashboard' || trimmed.startsWith('/dashboard/')) {
    return trimmed;
  }
  return null;
}

/** Builds a `/login` href preserving a safe `/dashboard/...` return path. */
export function buildLoginHref(pathname: string | null | undefined): string {
  const safe = getSafeNextPath(pathname);
  if (!safe || safe === '/dashboard') return '/login';
  return `/login?next=${encodeURIComponent(safe)}`;
}

/** Resolves where to navigate after authentication succeeds. */
export function resolvePostLoginTarget(
  hasPending: boolean,
  platformRole: string | undefined,
  nextPath: string | null,
): string {
  if (!hasPending && nextPath) return nextPath;
  return !hasPending && platformRole === 'ADMIN' ? '/admin' : '/dashboard';
}
