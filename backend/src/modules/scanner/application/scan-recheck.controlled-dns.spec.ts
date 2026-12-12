/**
 * Controlled-DNS verification of per-fix recheck (feature 1.6).
 *
 * Evidence label: FIXTURE. The DNS answers come from an in-memory resolver that this
 * test mutates ("the customer publishes the fix"); no real DNS is queried or changed.
 * Everything else is real: SPF/DMARC/MX checkers, ScoringService, ScanRecheckService
 * and PostgreSQL (a QA-labelled anonymous scan row + `scan_recheck_results` rows).
 *
 * The database part only runs when QA_DB_INTEGRATION=1 so the default hermetic Jest run
 * never touches PostgreSQL.
 */
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
  MxRecordResult,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { CheckerResult } from '../domain/scanner.types';
import { DmarcChecker } from '../infrastructure/checkers/dmarc.checker';
import { MxChecker } from '../infrastructure/checkers/mx.checker';
import { SpfChecker } from '../infrastructure/checkers/spf.checker';
import { ScanRecheckService } from './scan-recheck.service';
import { ScoringService } from './scoring.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';

const allowAllRateLimit = {
  consume: jest.fn().mockResolvedValue({
    allowed: true,
    current: 1,
    limit: 100,
    retryAfterSeconds: 0,
  }),
} as unknown as RateLimitService;

class MutableDns implements DnsResolver {
  txt = new Map<string, string[][]>();
  mx = new Map<string, MxRecordResult[]>();
  a = new Map<string, string[]>();

  resolveTxt(hostname: string): Promise<string[][]> {
    const hit = this.txt.get(hostname.toLowerCase());
    return hit
      ? Promise.resolve(hit)
      : Promise.reject(new DnsLookupError('NODATA', `no TXT ${hostname}`));
  }
  resolveMx(hostname: string): Promise<MxRecordResult[]> {
    const hit = this.mx.get(hostname.toLowerCase());
    return hit
      ? Promise.resolve(hit)
      : Promise.reject(new DnsLookupError('NODATA', `no MX ${hostname}`));
  }
  resolveA(hostname: string): Promise<string[]> {
    const hit = this.a.get(hostname.toLowerCase());
    return hit
      ? Promise.resolve(hit)
      : Promise.reject(new DnsLookupError('NODATA', `no A ${hostname}`));
  }
  resolveAaaa(): Promise<string[]> {
    return Promise.reject(new DnsLookupError('NODATA', 'no AAAA'));
  }
  resolveCaa(): Promise<never[]> {
    return Promise.resolve([]);
  }
  resolveNs(): Promise<string[]> {
    return Promise.resolve(['ns1.fixture.test']);
  }
  resolveCname(): Promise<string[]> {
    return Promise.reject(new DnsLookupError('NODATA', 'no CNAME'));
  }
}

const dbDescribe =
  process.env.QA_DB_INTEGRATION === '1' ? describe : describe.skip;

dbDescribe('per-fix recheck with controlled DNS (real PostgreSQL)', () => {
  const prisma = new PrismaService();
  const domain = `qa-recheck-${Date.now()}.example.com`;
  let scanId = '';

  beforeAll(async () => {
    await prisma.$connect();
    const scan = await prisma.scans.create({
      data: {
        normalized_domain: domain,
        expires_at: new Date(Date.now() + 3 * 24 * 3600 * 1000),
        correlation_id: 'qa-controlled-dns-recheck',
      },
    });
    scanId = scan.id;
  });

  afterAll(async () => {
    // QA evidence is intentionally preserved (rows are labelled by domain/correlation id).
    await prisma.$disconnect();
  });

  it('DMARC p=none -> p=reject is FIXED with a higher score; an unchanged SPF is NOT_YET with delta 0', async () => {
    const dns = new MutableDns();
    dns.mx.set(domain, [{ exchange: `mx.${domain}`, priority: 10 }]);
    dns.a.set(`mx.${domain}`, ['93.184.216.34']);
    dns.txt.set(domain, [['v=spf1 include:_spf.google.com ~all']]);
    dns.txt.set('_spf.google.com', [['v=spf1 ip4:35.190.247.0/24 ~all']]);
    // BEFORE: DMARC exists but only monitors (p=none)
    dns.txt.set(`_dmarc.${domain}`, [
      ['v=DMARC1; p=none; rua=mailto:dmarc@example.com'],
    ]);

    const mxChecker = new MxChecker(dns);
    const spfChecker = new SpfChecker(dns);
    const dmarcChecker = new DmarcChecker(dns);
    const scoring = new ScoringService();
    const context = { scanId, domain, rulesVersion: 'v1.1.0' };

    const before: CheckerResult[] = [];
    for (const c of [mxChecker, spfChecker, dmarcChecker]) {
      before.push(await c.execute(context));
    }
    const beforeScores = scoring.calculate(before, 'v1.1.0');
    expect(beforeScores.scoreTotal).not.toBeNull();
    expect(before.find((r) => r.checkType === 'DMARC')?.logicalStatus).not.toBe(
      'PASS',
    );

    const previousChecks = before.map((r) => ({
      checkType: r.checkType,
      category: r.category,
      status: r.logicalStatus === 'WARNING' ? 'WARN' : r.logicalStatus,
      observedValue: r.observedValue,
      expectedCondition: r.expectedCondition,
      recommendationCode: r.recommendationCode,
      errorReason: r.errorReason,
      evidenceSummary: r.evidence,
    }));

    const service = new ScanRecheckService(
      [mxChecker, spfChecker, dmarcChecker],
      {} as never,
      scoring,
      prisma,
      allowAllRateLimit,
    );
    const base = {
      scanId,
      domain,
      rulesVersion: 'v1.1.0',
      previousScoreTotal: beforeScores.scoreTotal,
      previousChecks,
    };

    // 1) Nothing changed yet -> NOT_YET, no score movement.
    const notYet = await service.recheckSingleCheck({
      ...base,
      checkType: 'DMARC',
    });
    expect(notYet.outcome).toBe('NOT_YET');
    expect(notYet.scoreDelta).toBe(0);

    // 2) The customer "publishes the fix" (controlled in-memory change only).
    dns.txt.set(`_dmarc.${domain}`, [
      ['v=DMARC1; p=reject; rua=mailto:dmarc@example.com'],
    ]);
    const fixed = await service.recheckSingleCheck({
      ...base,
      checkType: 'DMARC',
    });
    expect(fixed.outcome).toBe('FIXED');
    expect(fixed.currentStatus).toBe('PASS');
    expect(fixed.previousScore).toBe(beforeScores.scoreTotal);
    expect(fixed.newScore).toBeGreaterThan(beforeScores.scoreTotal as number);
    expect(fixed.scoreDelta).toBe(
      (fixed.newScore as number) - (beforeScores.scoreTotal as number),
    );

    // 3) Both outcomes were persisted for the scan.
    const history = await service.getResults(scanId);
    expect(history.map((h) => h.outcome).sort()).toEqual(['FIXED', 'NOT_YET']);
    const persistedFixed = history.find((h) => h.outcome === 'FIXED');
    expect(persistedFixed?.scoreDelta).toBe(fixed.scoreDelta);

    // 4) A regression is reported as NOT_YET with a negative delta (not silently FIXED).
    dns.txt.delete(`_dmarc.${domain}`);
    const regressed = await service.recheckSingleCheck({
      ...base,
      checkType: 'DMARC',
    });
    expect(regressed.outcome).toBe('NOT_YET');
    expect(regressed.scoreDelta).toBeLessThan(0);
  });
});
