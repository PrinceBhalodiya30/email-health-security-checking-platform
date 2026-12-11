import * as http from 'node:http';
import * as https from 'node:https';
import { URL } from 'node:url';
import { Injectable } from '@nestjs/common';
import { SsrfBlockedError, SsrfGuardService } from './ssrf-guard.service';

export interface SafeHttpRequestOptions {
  allowHttp?: boolean;
  maxRedirects?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  headers?: Record<string, string>;
}

export interface SafeHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  finalUrl: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MB

@Injectable()
export class SafeHttpClientService {
  constructor(private readonly ssrfGuard: SsrfGuardService) {}

  async get(
    rawUrl: string,
    options: SafeHttpRequestOptions = {},
  ): Promise<SafeHttpResponse> {
    const allowHttp = options.allowHttp ?? false;
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;

    let currentUrl = rawUrl;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const parsed = this.validateUrl(currentUrl, allowHttp);
      const { addresses } = await this.ssrfGuard.resolveAndValidatePublicHost(
        parsed.hostname,
      );
      const pinned = addresses[0];

      const result = await this.executePinnedRequest(
        parsed,
        pinned,
        timeoutMs,
        maxResponseBytes,
        options.headers,
      );

      if (
        result.statusCode >= 300 &&
        result.statusCode < 400 &&
        result.headers.location
      ) {
        if (hop === maxRedirects) {
          throw new SsrfBlockedError('Maximum redirect count exceeded');
        }
        currentUrl = new URL(
          result.headers.location,
          parsed.toString(),
        ).toString();
        continue;
      }

      return {
        ...result,
        finalUrl: parsed.toString(),
      };
    }

    throw new SsrfBlockedError('Maximum redirect count exceeded');
  }

  private validateUrl(rawUrl: string, allowHttp: boolean): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new SsrfBlockedError('Invalid target URL');
    }

    const allowedProtocols = allowHttp ? ['https:', 'http:'] : ['https:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
      throw new SsrfBlockedError(`Protocol ${parsed.protocol} is not allowed`);
    }

    if (parsed.username || parsed.password) {
      throw new SsrfBlockedError('URL credentials are not allowed');
    }

    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    const effectivePort = parsed.port || defaultPort;
    if (effectivePort !== '443' && (!allowHttp || effectivePort !== '80')) {
      throw new SsrfBlockedError(`Port ${effectivePort} is not allowed`);
    }

    return parsed;
  }

  private executePinnedRequest(
    parsed: URL,
    pinned: { address: string; family: 4 | 6 },
    timeoutMs: number,
    maxResponseBytes: number,
    headers?: Record<string, string>,
  ): Promise<{
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    body: string;
  }> {
    const client = parsed.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      // Pin the exact validated IP in lookup to prevent DNS rebinding (TOCTOU)
      const req = client.request(
        parsed,
        {
          method: 'GET',
          timeout: timeoutMs,
          headers,
          lookup: (_hostname, opts, cb) => {
            if (opts?.all) {
              (
                cb as unknown as (
                  err: NodeJS.ErrnoException | null,
                  addresses: Array<{ address: string; family: number }>,
                ) => void
              )(null, [{ address: pinned.address, family: pinned.family }]);
              return;
            }
            cb(null, pinned.address, pinned.family);
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxResponseBytes) {
              req.destroy(
                new SsrfBlockedError('Response exceeded maximum byte limit'),
              );
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('HTTP request timed out'));
      });

      req.on('error', (err) => {
        reject(err);
      });

      req.end();
    });
  }
}
