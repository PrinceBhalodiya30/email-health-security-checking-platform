import { CfRecord } from '../application/cloudflare-fix.logic';

export const CLOUDFLARE_API = Symbol('CLOUDFLARE_API');

export interface CfZone {
  id: string;
  name: string;
  status?: string;
}

export type CloudflareErrorKind = 'HTTP' | 'TIMEOUT' | 'NETWORK' | 'INVALID';

export class CloudflareApiError extends Error {
  constructor(
    /** HTTP status; 0 when no response was received. */
    public readonly status: number,
    message: string,
    public readonly kind: CloudflareErrorKind = 'HTTP',
  ) {
    super(message);
    this.name = 'CloudflareApiError';
  }
}

export interface CloudflareApi {
  verifyToken(token: string): Promise<boolean>;
  listZones(token: string): Promise<CfZone[]>;
  getZone(token: string, zoneId: string): Promise<CfZone | null>;
  /**
   * Asks Cloudflare whether the token may create DNS records in the zone,
   * without creating one: the request carries an invalid record type, so a
   * token that is authorised gets a validation error and a token that is not
   * gets 401/403. true = authorised, false = denied, null = could not tell.
   */
  probeDnsEdit(token: string, zoneId: string): Promise<boolean | null>;
  listRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string,
  ): Promise<CfRecord[]>;
  createRecord(
    token: string,
    zoneId: string,
    rec: { type: string; name: string; content: string; priority?: number },
  ): Promise<{ id: string | null }>;
  /**
   * Updates `content` only; TTL and comments are left as they are. For CNAME
   * and TXT records `proxied` is forced to false (DNS only).
   */
  updateRecordContent(
    token: string,
    zoneId: string,
    recordId: string,
    content: string,
    type?: string,
  ): Promise<void>;
  /** Removes exactly one record by id. Only rollback uses this. */
  deleteRecord(token: string, zoneId: string, recordId: string): Promise<void>;
}

interface Envelope<T> {
  success: boolean;
  result: T;
  errors?: Array<{ message?: string }>;
}

const CF_ID = /^[A-Za-z0-9]{16,64}$/;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ZONE_PAGES = 4;
const ZONE_PAGE_SIZE = 50;
const RETRY_DELAY_MS = 400;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function invalid(what: string): never {
  throw new CloudflareApiError(
    502,
    `Cloudflare returned an unexpected ${what}.`,
    'INVALID',
  );
}

function parseZone(v: unknown): CfZone {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.name !== 'string') {
    return invalid('zone');
  }
  const zone: CfZone = { id: v.id, name: v.name.toLowerCase() };
  if (typeof v.status === 'string') zone.status = v.status;
  // `permissions` is deliberately ignored: Cloudflare documents it as legacy
  // user-membership data, not the scopes of the API token we are using.
  return zone;
}

function parseRecord(v: unknown): CfRecord {
  if (
    !isObj(v) ||
    typeof v.id !== 'string' ||
    typeof v.type !== 'string' ||
    typeof v.name !== 'string' ||
    typeof v.content !== 'string'
  ) {
    return invalid('DNS record');
  }
  return {
    id: v.id,
    type: v.type,
    name: v.name.toLowerCase(),
    content: v.content,
    ...(typeof v.priority === 'number' ? { priority: v.priority } : {}),
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * fetch-based client. The token is only ever placed in the Authorization
 * header; the base URL is fixed at construction (https only) and every path
 * segment is validated, so callers cannot redirect a request elsewhere.
 */
export class FetchCloudflareApi implements CloudflareApi {
  constructor(private readonly baseUrl: string) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:') {
      throw new Error('CLOUDFLARE_API_BASE must be https.');
    }
  }

  private id(value: string): string {
    if (!CF_ID.test(value)) {
      throw new CloudflareApiError(400, 'Invalid Cloudflare identifier.');
    }
    return value;
  }

  private async once<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (e) {
      const timedOut =
        e instanceof Error &&
        (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new CloudflareApiError(
        0,
        timedOut
          ? 'Cloudflare did not respond in time.'
          : 'Could not reach Cloudflare.',
        timedOut ? 'TIMEOUT' : 'NETWORK',
      );
    }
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

  /**
   * Reads are retried once on timeouts, 429 and 5xx. Writes (`retry: false`)
   * are never retried: a lost response does not mean the write did not happen.
   */
  private async call<T>(
    token: string,
    method: string,
    path: string,
    opts: { body?: unknown; retry?: boolean } = {},
  ): Promise<T> {
    try {
      return await this.once<T>(token, method, path, opts.body);
    } catch (e) {
      const transient =
        e instanceof CloudflareApiError &&
        (e.kind === 'TIMEOUT' ||
          e.kind === 'NETWORK' ||
          e.status === 429 ||
          e.status >= 500);
      if (!opts.retry || !transient) throw e;
      await sleep(RETRY_DELAY_MS);
      return this.once<T>(token, method, path, opts.body);
    }
  }

  async verifyToken(token: string): Promise<boolean> {
    try {
      const r = await this.call<{ status?: unknown }>(
        token,
        'GET',
        '/user/tokens/verify',
        { retry: true },
      );
      return isObj(r) && r.status === 'active';
    } catch (e) {
      if (
        e instanceof CloudflareApiError &&
        (e.status === 401 || e.status === 403)
      )
        return false;
      throw e;
    }
  }

  async listZones(token: string): Promise<CfZone[]> {
    const zones: CfZone[] = [];
    for (let page = 1; page <= MAX_ZONE_PAGES; page++) {
      const batch = await this.call<unknown>(
        token,
        'GET',
        `/zones?per_page=${ZONE_PAGE_SIZE}&page=${page}`,
        { retry: true },
      );
      if (!Array.isArray(batch)) return invalid('zone list');
      zones.push(...batch.map(parseZone));
      if (batch.length < ZONE_PAGE_SIZE) break;
    }
    return zones;
  }

  async getZone(token: string, zoneId: string): Promise<CfZone | null> {
    try {
      return parseZone(
        await this.call<unknown>(
          token,
          'GET',
          `/zones/${encodeURIComponent(this.id(zoneId))}`,
          { retry: true },
        ),
      );
    } catch (e) {
      if (e instanceof CloudflareApiError && e.status === 404) return null;
      throw e;
    }
  }

  async probeDnsEdit(token: string, zoneId: string): Promise<boolean | null> {
    const zone = encodeURIComponent(this.id(zoneId));
    try {
      const created = await this.call<unknown>(
        token,
        'POST',
        `/zones/${zone}/dns_records`,
        {
          body: {
            type: 'DP_PERMISSION_PROBE',
            name: '_dp-permission-probe',
            content: 'probe',
          },
        },
      );
      // Cloudflare should never accept this. If it somehow did, remove exactly
      // the record the probe made so a permission check cannot leave DNS dirty.
      if (isObj(created) && typeof created.id === 'string') {
        await this.call(
          token,
          'DELETE',
          `/zones/${zone}/dns_records/${encodeURIComponent(this.id(created.id))}`,
        ).catch(() => undefined);
      }
      return true;
    } catch (e) {
      if (!(e instanceof CloudflareApiError)) throw e;
      if (e.status === 401 || e.status === 403) return false;
      if (e.status === 400 || e.status === 422) return true;
      return null;
    }
  }

  async listRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string,
  ): Promise<CfRecord[]> {
    const batch = await this.call<unknown>(
      token,
      'GET',
      `/zones/${encodeURIComponent(this.id(zoneId))}/dns_records?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}&per_page=100`,
      { retry: true },
    );
    if (!Array.isArray(batch)) return invalid('record list');
    return batch.map(parseRecord);
  }

  async createRecord(
    token: string,
    zoneId: string,
    rec: { type: string; name: string; content: string; priority?: number },
  ): Promise<{ id: string | null }> {
    const created = await this.call<unknown>(
      token,
      'POST',
      `/zones/${encodeURIComponent(this.id(zoneId))}/dns_records`,
      {
        body: {
          ...rec,
          ttl: 1,
          // Mail records must never be proxied (orange cloud).
          proxied: false,
        },
      },
    );
    return {
      id: isObj(created) && typeof created.id === 'string' ? created.id : null,
    };
  }

  async updateRecordContent(
    token: string,
    zoneId: string,
    recordId: string,
    content: string,
    type?: string,
  ): Promise<void> {
    await this.call(
      token,
      'PATCH',
      `/zones/${encodeURIComponent(this.id(zoneId))}/dns_records/${encodeURIComponent(this.id(recordId))}`,
      {
        body:
          type === 'CNAME' || type === 'TXT'
            ? { content, proxied: false }
            : { content },
      },
    );
  }

  async deleteRecord(
    token: string,
    zoneId: string,
    recordId: string,
  ): Promise<void> {
    await this.call(
      token,
      'DELETE',
      `/zones/${encodeURIComponent(this.id(zoneId))}/dns_records/${encodeURIComponent(this.id(recordId))}`,
    );
  }
}
