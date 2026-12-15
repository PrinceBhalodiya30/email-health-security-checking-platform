import { createHash, randomBytes } from 'node:crypto';

export const CLOUDFLARE_OAUTH = Symbol('CLOUDFLARE_OAUTH');

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Seconds until the access token expires. */
  expiresInSeconds: number;
}

export type OAuthErrorKind = 'REJECTED' | 'UNAVAILABLE';

export class CloudflareOAuthError extends Error {
  constructor(
    message: string,
    /** REJECTED: the code/refresh token is no longer valid (user must reconnect). */
    public readonly kind: OAuthErrorKind,
  ) {
    super(message);
    this.name = 'CloudflareOAuthError';
  }
}

export interface CloudflareOAuthClient {
  /** false until a client id, secret and redirect URI are configured. */
  enabled(): boolean;
  authorizeUrl(input: { state: string; codeChallenge: string }): string;
  exchangeCode(code: string, codeVerifier: string): Promise<OAuthTokens>;
  refresh(refreshToken: string): Promise<OAuthTokens>;
}

export interface CloudflareOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string;
}

export const newOAuthState = () => randomBytes(32).toString('base64url');

/** RFC 7636 S256 PKCE pair. */
export function newPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

const TIMEOUT_MS = 10_000;

/**
 * Authorization Code + PKCE client. The client secret and tokens are only ever
 * sent to the configured https token endpoint, never logged and never returned.
 */
export class FetchCloudflareOAuth implements CloudflareOAuthClient {
  constructor(private readonly cfg: CloudflareOAuthConfig) {
    for (const u of [cfg.authorizeUrl, cfg.tokenUrl]) {
      if (cfg.clientId && new URL(u).protocol !== 'https:') {
        throw new Error('Cloudflare OAuth URLs must be https.');
      }
    }
  }

  enabled(): boolean {
    return Boolean(
      this.cfg.clientId && this.cfg.clientSecret && this.cfg.redirectUri,
    );
  }

  authorizeUrl(input: { state: string; codeChallenge: string }): string {
    const url = new URL(this.cfg.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.cfg.clientId);
    url.searchParams.set('redirect_uri', this.cfg.redirectUri);
    url.searchParams.set('scope', this.cfg.scopes);
    url.searchParams.set('state', input.state);
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  exchangeCode(code: string, codeVerifier: string): Promise<OAuthTokens> {
    return this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.cfg.redirectUri,
      code_verifier: codeVerifier,
    });
  }

  refresh(refreshToken: string): Promise<OAuthTokens> {
    return this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  private async token(form: Record<string, string>): Promise<OAuthTokens> {
    let res: Response;
    try {
      res = await fetch(this.cfg.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          ...form,
          client_id: this.cfg.clientId,
          client_secret: this.cfg.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new CloudflareOAuthError(
        'Could not reach Cloudflare to complete sign-in.',
        'UNAVAILABLE',
      );
    }
    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* non-JSON body */
    }
    if (!res.ok) {
      const rejected = res.status === 400 || res.status === 401;
      throw new CloudflareOAuthError(
        rejected
          ? 'Cloudflare rejected the authorization. Connect again.'
          : 'Cloudflare could not complete sign-in.',
        rejected ? 'REJECTED' : 'UNAVAILABLE',
      );
    }
    const access = json?.access_token;
    if (typeof access !== 'string' || access.length === 0) {
      throw new CloudflareOAuthError(
        'Cloudflare returned an unexpected response.',
        'UNAVAILABLE',
      );
    }
    const refresh = json?.refresh_token;
    const expires = Number(json?.expires_in);
    return {
      accessToken: access,
      refreshToken: typeof refresh === 'string' && refresh ? refresh : null,
      expiresInSeconds:
        Number.isFinite(expires) && expires > 0 ? Math.floor(expires) : 3600,
    };
  }
}
