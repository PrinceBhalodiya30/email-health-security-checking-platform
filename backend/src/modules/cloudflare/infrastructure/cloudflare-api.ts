import { CfRecord } from '../application/cloudflare-fix.logic';

export const CLOUDFLARE_API = Symbol('CLOUDFLARE_API');

export interface CfZone {
  id: string;
  name: string;
}

export class CloudflareApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CloudflareApiError';
  }
}

export interface CloudflareApi {
  verifyToken(token: string): Promise<boolean>;
  findZones(token: string, name: string): Promise<CfZone[]>;
  listRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string,
  ): Promise<CfRecord[]>;
  createRecord(
    token: string,
    zoneId: string,
    rec: { type: string; name: string; content: string },
  ): Promise<void>;
  /** Updates `content` only; TTL, proxy and comments are left as they are. */
  updateRecordContent(
    token: string,
    zoneId: string,
    recordId: string,
    content: string,
  ): Promise<void>;
}

interface Envelope<T> {
  success: boolean;
  result: T;
  errors?: Array<{ message?: string }>;
}

/** fetch-based client. The token is only ever placed in the Authorization header. */
export class FetchCloudflareApi implements CloudflareApi {
  constructor(private readonly baseUrl: string) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:') {
      throw new Error('CLOUDFLARE_API_BASE must be https.');
    }
  }

  private async call<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    let json: Envelope<T> | null = null;
    try {
      json = (await res.json()) as Envelope<T>;
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok || !json?.success) {
      throw new CloudflareApiError(
        res.status,
        json?.errors?.[0]?.message ??
          `Cloudflare request failed (${res.status}).`,
      );
    }
    return json.result;
  }

  async verifyToken(token: string): Promise<boolean> {
    try {
      const r = await this.call<{ status: string }>(
        token,
        'GET',
        '/user/tokens/verify',
      );
      return r.status === 'active';
    } catch (e) {
      if (
        e instanceof CloudflareApiError &&
        (e.status === 401 || e.status === 403)
      )
        return false;
      throw e;
    }
  }

  findZones(token: string, name: string): Promise<CfZone[]> {
    return this.call<CfZone[]>(
      token,
      'GET',
      `/zones?name=${encodeURIComponent(name)}&per_page=5`,
    );
  }

  listRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string,
  ): Promise<CfRecord[]> {
    return this.call<CfRecord[]>(
      token,
      'GET',
      `/zones/${encodeURIComponent(zoneId)}/dns_records?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}&per_page=100`,
    );
  }

  async createRecord(
    token: string,
    zoneId: string,
    rec: { type: string; name: string; content: string },
  ): Promise<void> {
    await this.call(
      token,
      'POST',
      `/zones/${encodeURIComponent(zoneId)}/dns_records`,
      {
        ...rec,
        ttl: 1,
        ...(rec.type === 'CNAME' ? { proxied: false } : {}),
      },
    );
  }

  async updateRecordContent(
    token: string,
    zoneId: string,
    recordId: string,
    content: string,
  ): Promise<void> {
    await this.call(
      token,
      'PATCH',
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
      { content },
    );
  }
}
