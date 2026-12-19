import { Injectable } from '@nestjs/common';

/** What billing needs from monitoring to protect a domain; billing never imports MonitoringModule. */
export interface ProtectActivationPort {
  /** Idempotent. Runs every normal entitlement and ownership check of enabling monitoring. */
  enableProtection(domainId: string, userId: string): Promise<unknown>;
}

/**
 * Late-bound link between billing (global, shared by API and worker) and monitoring. The
 * monitoring module registers itself at start-up; without a registration (or in a process that
 * never loads monitoring) auto-activation is simply skipped and the manual flow still works.
 */
@Injectable()
export class ProtectActivationRegistry {
  private port: ProtectActivationPort | null = null;

  register(port: ProtectActivationPort): void {
    this.port = port;
  }

  get(): ProtectActivationPort | null {
    return this.port;
  }
}
