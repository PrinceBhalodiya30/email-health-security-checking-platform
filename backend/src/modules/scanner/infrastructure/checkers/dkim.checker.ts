import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { createPublicKey } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import { SENDER_PLATFORMS } from '../../domain/sender-platforms';
import {
  CheckerContext,
  CheckerResult,
  ObservedDnsRecord,
} from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

const MAX_DKIM_SELECTORS = 40;
const MAX_SPF_INCLUDE_DEPTH = 6;
const MAX_SPF_INCLUDE_LOOKUPS = 15;

export const DEFAULT_DKIM_SELECTORS = [
  'default',
  'google',
  'selector1',
  'selector2',
  'k1',
  'k2',
  'k3',
  'kl',
  'kl2',
  's1',
  's2',
  'smtpapi',
  'dkim',
  'dkim1',
  'mail',
  'zoho',
  'sig1',
  'cm',
  'mandrill',
  'everlytickey1',
  'mxvault',
  'protonmail',
  'protonmail2',
  'protonmail3',
  'scph0118',
  'mimecast',
  'pp',
  'hubspot',
  'hs1',
  'hs2',
] as const;

const SPF_SENDER_SELECTOR_MAP = SENDER_PLATFORMS;

interface EvaluatedSpfInclude {
  domain: string;
  platform: string;
}

interface FoundDkimSelector {
  selector: string;
  record: string;
  cnameTarget?: string | null;
  validKey: boolean;
  keyType: string | null;
  keyBits: number | null;
  flags: string | null;
  revoked: boolean;
  hadVersionTag: boolean;
  testing: boolean;
  keyNote: string | null;
}

interface SelectorOutcome {
  selector: string;
  dnsRecords: ObservedDnsRecord[];
  found: FoundDkimSelector | null;
  transientError: string | null;
  cnameTarget: string | null;
  cnameIssue: string | null;
}

interface SelectorOutcomeSummary {
  foundSelectors: FoundDkimSelector[];
  dnsRecords: ObservedDnsRecord[];
  cnameIssues: Array<{ selector: string; target: string; issue: string }>;
  transientErrorCount: number;
  lastError: string | null;
}

@Injectable()
export class DkimChecker implements DomainChecker {
  readonly checkType = 'DKIM' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    private readonly configService: ConfigService,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const rawSelectors = this.configService.get<string>(
      'DKIM_SELECTORS',
      DEFAULT_DKIM_SELECTORS.join(','),
    );
    const defaultSelectors = rawSelectors
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[a-z0-9._-]+$/.test(s));

    const { spfDerivedSelectors, evaluatedIncludes } =
      await this.resolveSpfDerivedSelectors(context.domain);
    const allCandidateSelectors = [
      ...new Set([...spfDerivedSelectors, ...defaultSelectors]),
    ];
    const selectorsTruncated =
      allCandidateSelectors.length > MAX_DKIM_SELECTORS;
    const selectors = allCandidateSelectors.slice(0, MAX_DKIM_SELECTORS);

    const selectorOutcomes = await Promise.all(
      selectors.map((selector) =>
        this.lookupSelector(selector, context.domain),
      ),
    );

    const summary = this.summarizeSelectorOutcomes(selectorOutcomes);

    const resultContext = {
      observedAt,
      selectors,
      spfDerivedSelectors,
      evaluatedIncludes,
      selectorsTruncated,
      allCandidateSelectors,
    };
    return summary.foundSelectors.length === 0
      ? this.buildNoSelectorResult(resultContext, summary)
      : this.buildFoundSelectorResult(resultContext, summary);
  }

  async checkCustomSelector(
    domain: string,
    rawSelector: string,
  ): Promise<{
    selector: string;
    fqdn: string;
    status: 'VALID' | 'INVALID_KEY' | 'REVOKED' | 'NOT_FOUND' | 'DNS_ERROR';
    validKey: boolean;
    keyType: string | null;
    keyBits: number | null;
    record: string | null;
    cnameTarget: string | null;
    detail: string;
  }> {
    const selector = rawSelector.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(selector)) {
      throw new BadRequestException(
        'DKIM selector must contain 1-63 letters, numbers, dots, underscores or hyphens and start/end with a letter or number.',
      );
    }
    const fqdn = `${selector}._domainkey.${domain}`;
    const outcome = await this.lookupSelector(selector, domain);
    if (outcome.transientError) {
      return {
        selector,
        fqdn,
        status: 'DNS_ERROR',
        validKey: false,
        keyType: null,
        keyBits: null,
        record: null,
        cnameTarget: outcome.cnameTarget,
        detail: `DNS lookup failed (${outcome.transientError}). Could not verify selector.`,
      };
    }
    if (!outcome.found) {
      return {
        selector,
        fqdn,
        status: 'NOT_FOUND',
        validKey: false,
        keyType: null,
        keyBits: null,
        record: null,
        cnameTarget: outcome.cnameTarget,
        detail: outcome.cnameIssue
          ? `CNAME at ${fqdn} points to ${outcome.cnameTarget}, but ${outcome.cnameIssue}.`
          : `No DKIM public key TXT record found at ${fqdn}.`,
      };
    }
    const found = outcome.found;
    if (found.revoked) {
      return {
        selector,
        fqdn,
        status: 'REVOKED',
        validKey: false,
        keyType: found.keyType,
        keyBits: found.keyBits,
        record: found.record,
        cnameTarget: found.cnameTarget ?? null,
        detail: `DKIM selector ${selector} has an empty public key (p=), which revokes it.`,
      };
    }
    if (!found.validKey) {
      return {
        selector,
        fqdn,
        status: 'INVALID_KEY',
        validKey: false,
        keyType: found.keyType,
        keyBits: found.keyBits,
        record: found.record,
        cnameTarget: found.cnameTarget ?? null,
        detail:
          found.keyNote ??
          `DKIM record found at ${fqdn}, but the public key is invalid.`,
      };
    }
    return {
      selector,
      fqdn,
      status: 'VALID',
      validKey: true,
      keyType: found.keyType,
      keyBits: found.keyBits,
      record: found.record,
      cnameTarget: found.cnameTarget ?? null,
      detail: `Valid ${found.keyType?.toUpperCase() ?? 'DKIM'}${found.keyBits ? ` (${found.keyBits}-bit)` : ''} public key found at ${fqdn}.${found.cnameTarget ? ` CNAME delegates to ${found.cnameTarget}.` : ''}`,
    };
  }

  private buildNoSelectorResult(
    context: {
      observedAt: Date;
      selectors: string[];
      spfDerivedSelectors: string[];
      evaluatedIncludes: EvaluatedSpfInclude[];
      selectorsTruncated: boolean;
      allCandidateSelectors: string[];
    },
    summary: SelectorOutcomeSummary,
  ): CheckerResult {
    if (
      summary.transientErrorCount === context.selectors.length &&
      context.selectors.length > 0
    ) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'DKIM public key record for active selector(s)',
        evidence: {
          checkedSelectors: context.selectors,
          error: summary.lastError,
          cnameIssues: summary.cnameIssues,
        },
        source: 'dns-txt-dkim',
        observedAt: context.observedAt,
        explanation: 'DKIM selector lookups failed due to DNS resolver errors.',
        recommendationCode: null,
        errorReason: summary.lastError,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: summary.dnsRecords,
      };
    }

    const truncationNote = context.selectorsTruncated
      ? ` Selector list truncated to ${MAX_DKIM_SELECTORS} of ${context.allCandidateSelectors.length} candidates.`
      : '';
    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: 'NOT_ASSESSED',
      severity: 'LOW',
      observedValue: null,
      expectedCondition:
        'Valid DKIM public key published at active selector._domainkey.domain',
      evidence: {
        checkedSelectors: context.selectors,
        spfDerivedSelectors: context.spfDerivedSelectors,
        evaluatedIncludes: context.evaluatedIncludes,
        selectorsTruncated: context.selectorsTruncated,
        totalCandidateSelectors: context.allCandidateSelectors.length,
        note: 'DKIM selectors are domain/provider-specific; absence of common selectors does not prove DKIM is missing.',
      },
      source: 'dns-txt-dkim',
      observedAt: context.observedAt,
      explanation: `We didn't find a DKIM key among the names we tried (tried: ${context.selectors.join(', ')}).${truncationNote}`,
      recommendationCode: 'VERIFY_DKIM_SELECTOR',
      errorReason:
        'No matching DKIM selector discovered from common selector list',
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: summary.dnsRecords,
    };
  }

  private buildFoundSelectorResult(
    context: {
      observedAt: Date;
      selectors: string[];
      spfDerivedSelectors: string[];
      evaluatedIncludes: EvaluatedSpfInclude[];
      selectorsTruncated: boolean;
      allCandidateSelectors: string[];
    },
    summary: SelectorOutcomeSummary,
  ): CheckerResult {
    const { foundSelectors } = summary;
    const validFound = foundSelectors.filter((item) => item.validKey);
    const invalidFound = foundSelectors.filter(
      (item) => !item.validKey && !item.revoked,
    );
    const revokedFound = foundSelectors.filter((item) => item.revoked);
    const testingFound = foundSelectors.filter((item) => item.testing);
    const advisoryNotes = foundSelectors
      .map((item) => item.keyNote)
      .filter((note): note is string => Boolean(note));
    const hasNonWeakInvalid = invalidFound.some(
      (item) =>
        item.keyType !== 'rsa' || item.keyBits === null || item.keyBits >= 1024,
    );
    const hasInvalidOnly = validFound.length === 0 && invalidFound.length > 0;
    const hasRevokedOnly =
      validFound.length === 0 &&
      invalidFound.length === 0 &&
      revokedFound.length > 0;
    const hasWarning =
      testingFound.length > 0 || revokedFound.length > 0 || hasNonWeakInvalid;
    const logicalStatus = this.getDkimLogicalStatus(hasInvalidOnly, hasWarning);
    const truncationNote = context.selectorsTruncated
      ? ` (selector list truncated to ${MAX_DKIM_SELECTORS} of ${context.allCandidateSelectors.length} candidates)`
      : '';

    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus,
      severity: this.getDkimSeverity(logicalStatus),
      observedValue: foundSelectors.map((item) => item.selector).join(', '),
      expectedCondition: 'Valid non-empty DKIM public key (p=...)',
      evidence: {
        checkedSelectors: context.selectors,
        spfDerivedSelectors: context.spfDerivedSelectors,
        evaluatedIncludes: context.evaluatedIncludes,
        selectorsTruncated: context.selectorsTruncated,
        totalCandidateSelectors: context.allCandidateSelectors.length,
        cnameIssues: summary.cnameIssues,
        foundSelectors: foundSelectors.map((item) => ({
          selector: item.selector,
          validKey: item.validKey,
          keyType: item.keyType,
          keyBits: item.keyBits,
          cnameTarget: item.cnameTarget ?? null,
          flags: item.flags,
          revoked: item.revoked,
          hadVersionTag: item.hadVersionTag,
          testing: item.testing,
          keyNote: item.keyNote,
        })),
        keyAdvisories: advisoryNotes,
      },
      source: 'dns-txt-dkim',
      observedAt: context.observedAt,
      explanation: this.getDkimExplanation({
        hasInvalidOnly,
        hasRevokedOnly,
        hasTestingSelectors: testingFound.length > 0,
        validSelectors: validFound.map((item) => item.selector),
        truncationNote,
      }),
      recommendationCode: this.getDkimRecommendation(
        hasInvalidOnly,
        hasRevokedOnly,
      ),
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: summary.dnsRecords,
    };
  }

  private getDkimLogicalStatus(
    hasInvalidOnly: boolean,
    hasWarning: boolean,
  ): 'PASS' | 'WARNING' | 'FAIL' {
    if (hasInvalidOnly) return 'FAIL';
    if (hasWarning) return 'WARNING';
    return 'PASS';
  }

  private getDkimSeverity(
    status: 'PASS' | 'WARNING' | 'FAIL',
  ): 'HIGH' | 'MEDIUM' | 'LOW' {
    if (status === 'FAIL') return 'HIGH';
    if (status === 'WARNING') return 'MEDIUM';
    return 'LOW';
  }

  private getDkimExplanation(input: {
    hasInvalidOnly: boolean;
    hasRevokedOnly: boolean;
    hasTestingSelectors: boolean;
    validSelectors: string[];
    truncationNote: string;
  }): string {
    if (input.hasInvalidOnly) {
      return `DKIM selector record(s) contain an invalid public key.${input.truncationNote}`;
    }
    if (input.hasRevokedOnly) {
      return `DKIM selector record(s) found, but the public key appears empty/revoked (p=).${input.truncationNote}`;
    }
    if (input.hasTestingSelectors) {
      return `DKIM key found, but t=y marks it as in testing mode.${input.truncationNote}`;
    }
    return `Valid DKIM public key record found for selector(s): ${input.validSelectors.join(', ')}.${input.truncationNote}`;
  }

  private getDkimRecommendation(
    hasInvalidOnly: boolean,
    hasRevokedOnly: boolean,
  ): string | null {
    if (hasInvalidOnly) return 'FIX_DKIM_KEY';
    if (hasRevokedOnly) return 'ROTATE_DKIM_KEY';
    return null;
  }

  private summarizeSelectorOutcomes(
    selectorOutcomes: SelectorOutcome[],
  ): SelectorOutcomeSummary {
    const foundSelectors: FoundDkimSelector[] = [];
    const dnsRecords: ObservedDnsRecord[] = [];
    const cnameIssues: SelectorOutcomeSummary['cnameIssues'] = [];
    let transientErrorCount = 0;
    let lastError: string | null = null;

    for (const outcome of selectorOutcomes) {
      dnsRecords.push(...outcome.dnsRecords);
      if (outcome.found) {
        foundSelectors.push(outcome.found);
      }
      if (outcome.cnameTarget && outcome.cnameIssue) {
        cnameIssues.push({
          selector: outcome.selector,
          target: outcome.cnameTarget,
          issue: outcome.cnameIssue,
        });
      }
      if (outcome.transientError) {
        transientErrorCount += 1;
        lastError = outcome.transientError;
      }
    }

    return {
      foundSelectors,
      dnsRecords,
      cnameIssues,
      transientErrorCount,
      lastError,
    };
  }

  private async lookupSelector(
    selector: string,
    domain: string,
  ): Promise<SelectorOutcome> {
    const fqdn = `${selector}._domainkey.${domain}`;
    let txtRows: string[][] = [];
    let transientError: string | null = null;
    try {
      txtRows = await this.dnsResolver.resolveTxt(fqdn);
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        transientError = getDnsErrorMessage(error);
      }
    }

    const dnsRecords: ObservedDnsRecord[] = [];
    let cnameTarget: string | null = null;
    let cnameIssue: string | null = null;
    if (!transientError) {
      try {
        const targets = await this.dnsResolver.resolveCname(fqdn);
        cnameTarget = targets[0]?.replace(/\.$/, '').toLowerCase() ?? null;
        if (targets.length > 0) {
          dnsRecords.push({
            queryName: fqdn,
            recordType: 'CNAME',
            rcode: 'NOERROR',
            answers: targets,
            queriedAt: new Date(),
          });
        }
      } catch (error) {
        if (!isDnsNotFoundError(error)) {
          if (txtRows.length === 0) {
            transientError = getDnsErrorMessage(error);
          } else {
            cnameIssue = `the CNAME target could not be checked (${getDnsErrorMessage(error)})`;
          }
        }
      }
    }

    let txtRecords = txtRows.map((chunks) => chunks.join('').trim());
    let resolvedFromTarget = false;
    if (txtRecords.length === 0 && cnameTarget && !transientError) {
      try {
        txtRows = await this.dnsResolver.resolveTxt(cnameTarget);
        resolvedFromTarget = true;
        txtRecords = txtRows.map((chunks) => chunks.join('').trim());
        if (txtRecords.length === 0) {
          cnameIssue = 'its target has no TXT records';
        }
      } catch (error) {
        if (isDnsNotFoundError(error)) {
          cnameIssue = 'its target does not resolve to TXT records';
        } else {
          transientError = getDnsErrorMessage(error);
        }
      }
    }

    if (txtRecords.length > 0) {
      dnsRecords.push({
        queryName: resolvedFromTarget && cnameTarget ? cnameTarget : fqdn,
        recordType: 'TXT',
        rcode: 'NOERROR',
        answers: txtRecords,
        queriedAt: new Date(),
      });
    }

    const keyRecord = txtRecords
      .map((record) => ({ record, parsed: this.parseDkimTags(record) }))
      .find(({ parsed }) => Object.hasOwn(parsed.tags, 'p'));
    if (!keyRecord) {
      return {
        selector,
        dnsRecords,
        found: null,
        transientError,
        cnameTarget,
        cnameIssue,
      };
    }

    return {
      selector,
      dnsRecords,
      found: {
        selector,
        record: keyRecord.record,
        cnameTarget,
        ...this.assessDkimKey(keyRecord.parsed),
      },
      transientError,
      cnameTarget,
      cnameIssue,
    };
  }

  private assessDkimKey(parsed: {
    tags: Record<string, string>;
    entries: Array<{ key: string; value: string }>;
  }): Omit<FoundDkimSelector, 'selector' | 'record'> {
    const versionIndex = parsed.entries.findIndex((entry) => entry.key === 'v');
    const version = parsed.entries[versionIndex];
    let versionError: string | null = null;
    if (versionIndex > 0) {
      versionError = 'The v= tag must be the first DKIM key tag.';
    } else if (version?.value !== undefined && version.value !== 'DKIM1') {
      versionError = `Unsupported DKIM key version: ${version.value}.`;
    }

    const keyType = (parsed.tags.k ?? 'rsa').trim().toLowerCase();
    const publicKey = (parsed.tags.p ?? '').replaceAll(/\s+/g, '');
    const revoked = versionError === null && publicKey.length === 0;
    const testing = (parsed.tags.t ?? '')
      .split(':')
      .some((flag) => flag.trim() === 'y');
    let assessment: {
      validKey: boolean;
      keyBits: number | null;
      keyNote: string | null;
    } = { validKey: false, keyBits: null, keyNote: null };

    if (versionError) {
      assessment.keyNote = versionError;
    } else if (revoked) {
      assessment.keyNote = 'The public key is revoked.';
    } else if (keyType === 'rsa') {
      assessment = this.assessRsaKey(publicKey);
    } else if (keyType === 'ed25519') {
      assessment = this.assessEd25519Key(publicKey);
    } else {
      assessment = {
        validKey: true,
        keyBits: null,
        keyNote: `Unknown DKIM key type: ${keyType}.`,
      };
    }

    if (testing && assessment.keyNote === null) {
      assessment.keyNote = 't=y marks this key as in testing mode.';
    }

    return {
      ...assessment,
      keyType,
      flags: parsed.tags.t ?? null,
      revoked,
      hadVersionTag: versionIndex >= 0,
      testing,
    };
  }

  private assessRsaKey(publicKey: string): {
    validKey: boolean;
    keyBits: number | null;
    keyNote: string | null;
  } {
    try {
      const der = this.decodeStrictBase64(publicKey);
      if (!der) {
        return {
          validKey: false,
          keyBits: null,
          keyNote: 'The RSA public key could not be decoded or parsed.',
        };
      }

      let publicKeyObject: ReturnType<typeof createPublicKey>;
      try {
        publicKeyObject = createPublicKey({
          key: der,
          format: 'der',
          type: 'spki',
        });
      } catch {
        publicKeyObject = createPublicKey({
          key: der,
          format: 'der',
          type: 'pkcs1',
        });
      }
      const jwk = publicKeyObject.export({ format: 'jwk' });
      if (!jwk.n) {
        return {
          validKey: false,
          keyBits: null,
          keyNote: 'The RSA public key could not be decoded or parsed.',
        };
      }
      const keyBits = this.decodeBase64UrlBitLength(jwk.n);
      if (keyBits < 1024) {
        return {
          validKey: false,
          keyBits,
          keyNote: `RSA key is ${keyBits} bits; it is too short.`,
        };
      }
      return {
        validKey: true,
        keyBits,
        keyNote:
          keyBits === 1024 ? 'works, but 2048 bits is recommended' : null,
      };
    } catch {
      return {
        validKey: false,
        keyBits: null,
        keyNote: 'The RSA public key could not be decoded or parsed.',
      };
    }
  }

  private assessEd25519Key(publicKey: string): {
    validKey: boolean;
    keyBits: number | null;
    keyNote: string | null;
  } {
    const der = this.decodeStrictBase64(publicKey);
    if (der?.length === 32) {
      return { validKey: true, keyBits: 256, keyNote: null };
    }
    return {
      validKey: false,
      keyBits: null,
      keyNote: 'The Ed25519 public key must decode to 32 bytes.',
    };
  }

  private parseDkimTags(record: string): {
    tags: Record<string, string>;
    entries: Array<{ key: string; value: string }>;
  } {
    const tags: Record<string, string> = {};
    const entries: Array<{ key: string; value: string }> = [];
    for (const part of record.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim().toLowerCase();
      const value = trimmed.slice(idx + 1).trim();
      entries.push({ key, value });
      tags[key] = value;
    }
    return { tags, entries };
  }

  private decodeStrictBase64(value: string): Buffer | null {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
      return null;
    }
    const decoded = Buffer.from(value, 'base64');
    if (
      decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')
    ) {
      return null;
    }
    return decoded;
  }

  private decodeBase64UrlBitLength(value: string): number {
    const paddingLength = (4 - (value.length % 4)) % 4;
    const decoded = Buffer.from(
      value.replaceAll('-', '+').replaceAll('_', '/') +
        '='.repeat(paddingLength),
      'base64',
    );
    let firstNonZero = 0;
    while (firstNonZero < decoded.length && decoded[firstNonZero] === 0) {
      firstNonZero += 1;
    }
    const significant = decoded.subarray(firstNonZero);
    if (significant.length === 0) return 0;
    const topBitLength =
      significant[0].toString(2).length - 1 + (significant.length - 1) * 8;
    return topBitLength + 1;
  }

  private async resolveSpfDerivedSelectors(domain: string): Promise<{
    spfDerivedSelectors: string[];
    evaluatedIncludes: EvaluatedSpfInclude[];
  }> {
    const derived: string[] = [];
    const evaluatedIncludes: EvaluatedSpfInclude[] = [];
    const visited = new Set<string>();
    const state = { lookups: 0 };

    await this.collectSpfIncludesRecursive(
      domain.toLowerCase(),
      0,
      visited,
      state,
      evaluatedIncludes,
      derived,
      false,
    );

    return {
      spfDerivedSelectors: [...new Set(derived)],
      evaluatedIncludes,
    };
  }

  private async collectSpfIncludesRecursive(
    domain: string,
    depth: number,
    visited: Set<string>,
    state: { lookups: number },
    evaluatedIncludes: EvaluatedSpfInclude[],
    derived: string[],
    recordTarget: boolean,
  ): Promise<void> {
    if (
      depth > MAX_SPF_INCLUDE_DEPTH ||
      state.lookups >= MAX_SPF_INCLUDE_LOOKUPS ||
      visited.has(domain)
    ) {
      return;
    }
    visited.add(domain);

    if (recordTarget) {
      const matched = SPF_SENDER_SELECTOR_MAP.find((m) =>
        m.pattern.test(domain),
      );
      const cleanDomain = domain
        .replaceAll(/%\{[^}]+\}\.?/g, '')
        .replace(/^\.+/, '');
      evaluatedIncludes.push({
        domain: cleanDomain || (matched?.platform ?? 'macro-spf-include'),
        platform: matched?.platform ?? 'unknown sender',
      });
      if (matched && matched.selectors.length > 0) {
        derived.push(...matched.selectors);
      }
    }

    if (domain.includes('%{')) {
      return;
    }

    try {
      const txtRows = await this.dnsResolver.resolveTxt(domain);
      const spf = txtRows
        .map((chunks) => chunks.join(''))
        .find((s) => /^v=spf1(\s|$)/i.test(s.trim()));

      if (!spf) {
        return;
      }

      const targets = this.extractSpfTargets(spf, state);
      await Promise.all(
        targets.map((target) =>
          this.collectSpfIncludesRecursive(
            target,
            depth + 1,
            visited,
            state,
            evaluatedIncludes,
            derived,
            true,
          ),
        ),
      );
    } catch {
      // Ignore transient/missing TXT on nested SPF include during DKIM hint discovery
    }
  }

  private extractSpfTargets(spf: string, state: { lookups: number }): string[] {
    const targets: string[] = [];
    for (const token of spf.trim().split(/\s+/).slice(1)) {
      if (state.lookups >= MAX_SPF_INCLUDE_LOOKUPS) {
        break;
      }
      const stripped = token.replace(/^[+\-~?]/, '').toLowerCase();
      let target = '';
      if (stripped.startsWith('include:')) {
        target = stripped.slice('include:'.length);
      } else if (stripped.startsWith('redirect=')) {
        target = stripped.slice('redirect='.length);
      }
      if (target) {
        state.lookups += 1;
        targets.push(target);
      }
    }
    return targets;
  }
}
