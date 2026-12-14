import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { RedisService } from '../redis/redis.service';

export type AlertSeverity = 'critical' | 'warning';

export interface OperationalAlert {
  severity: AlertSeverity;
  /** Short stable title, e.g. "API 5xx error". Used (with dedupKey) for de-duplication. */
  title: string;
  /** Human-readable detail. Must not contain secrets or personal data. */
  detail: string;
  /** Alerts with the same key are sent at most once per cooldown window. */
  dedupKey?: string;
}

/**
 * Sends operational alerts to the team through ALERT_WEBHOOK_URL (Slack, Microsoft Teams
 * and Discord-compatible incoming webhooks all accept the `text` field).
 *
 * - Never throws: alerting must not take down the request or job that triggered it.
 * - De-duplicates per key with a Redis cooldown so an outage does not flood the channel.
 * - If no webhook is configured the alert is still written to the structured log as an
 *   error, so it stays visible in log aggregation; nothing is reported as "delivered".
 */
@Injectable()
export class OperationalAlertService {
  private readonly logger = new Logger(OperationalAlertService.name);
  private readonly localCooldown = new Map<string, number>();

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  /** Returns true only when the webhook accepted the alert. */
  async send(alert: OperationalAlert): Promise<boolean> {
    try {
      const key = createHash('sha256')
        .update(`${alert.title}|${alert.dedupKey ?? ''}`)
        .digest('hex')
        .slice(0, 32);
      if (!(await this.acquireCooldown(key))) {
        return false;
      }

      const env = this.configService.get<string>('NODE_ENV', 'development');
      const text = `[${alert.severity.toUpperCase()}] ${alert.title} (${env})\n${alert.detail}`;
      this.logger.error(
        `ALERT ${alert.severity}: ${alert.title} - ${alert.detail}`,
      );

      const url = this.configService
        .get<string>('ALERT_WEBHOOK_URL', '')
        .trim();
      if (!url) {
        return false;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text, content: text }),
          signal: controller.signal,
        });
        if (!res.ok) {
          this.logger.warn(`Alert webhook responded HTTP ${res.status}`);
        }
        return res.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      this.logger.warn(
        `Alert delivery failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return false;
    }
  }

  private async acquireCooldown(key: string): Promise<boolean> {
    const seconds = Number(
      this.configService.get<number>('ALERT_COOLDOWN_SECONDS', 900),
    );
    if (this.redis) {
      try {
        const res = await this.redis
          .getClient()
          .set(`ops:alert:${key}`, '1', 'EX', seconds, 'NX');
        return res === 'OK';
      } catch {
        // fall through to the in-process cooldown
      }
    }
    const now = Date.now();
    const last = this.localCooldown.get(key) ?? 0;
    if (now - last < seconds * 1000) return false;
    this.localCooldown.set(key, now);
    return true;
  }
}
