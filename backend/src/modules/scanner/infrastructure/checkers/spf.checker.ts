import { Inject, Injectable } from '@nestjs/common';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import {
  detectSpfSenders,
  MANAGED_SENDER_PLATFORMS,
} from '../../domain/sender-platforms';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

const LOOKUP_MECHANISMS = new Set(['include', 'a', 'mx', 'ptr', 'exists']);

const SPF_TOKEN_PATTERNS: RegExp[] = [
  /^all$/,
  /^include:\S+$/,
  /^a(?::[^/\s]+)?(?:\/\d+)?$/,
  /^mx(?::[^/\s]+)?(?:\/\d+)?$/,
  /^ip4:[0-9./]+$/,
  /^ip6:[0-9a-fA-F:/]+$/,
  /^exists:\S+$/,
  /^ptr(?::\S+)?$/,
  /^redirect=\S+$/,
  /^exp=\S+$/,
];

const MAX_SPF_DEPTH = 10;
const MAX_SPF_EVALUATED_LOOKUPS = 15;

interface SpfRecursiveState {
  totalLookupCount: number;
  voidLookupCount: number;
  loopDetected: boolean;
  loopChain: string[];
  lookupErrors: Array<{ domain: string; reason: string }>;
  evaluatedDomains: string[];
  macroTargetsSkipped: string[];
  truncatedAtLimit: boolean;
  redirectedAllQualifier: string | null;
  mxNameLimitExceeded: boolean;
  ptrMechanismPresent: boolean;
  /** Per-record DNS-lookup contribution, in evaluation order (nested includes included). */
  breakdown?: Array<{ domain: string; depth: number; lookups: number }>;
}

export interface SpfRecordAnalysis {
  valid: boolean;
  invalidTokens: string[];
  allQualifier: string | null;
  /** Lookup-causing mechanisms written directly in the supplied record. */
  topLevelLookupCount: number;
  /** Lookups across the record and every nested include/redirect (RFC 7208 §4.6.4). */
  totalLookupCount: number;
  lookupLimit: 10;
  exceedsLimit: boolean;
  /** True when evaluation stopped early, so the real total may be higher. */
  truncated: boolean;
  voidLookupCount: number;
  loopDetected: boolean;
  loopChain: string[];
  ptrMechanismPresent: boolean;
  mxNameLimitExceeded: boolean;
  lookupErrors: Array<{ domain: string; reason: string }>;
  breakdown: Array<{ domain: string; depth: number; lookups: number }>;
  /** Raw length of the record text. */
  recordLength: number;
}

function isValidSpfMechanism(token: string): boolean {
  const stripped = token.replace(/^[+\-~?]/, '');
  return SPF_TOKEN_PATTERNS.some((pattern) => pattern.test(stripped));
}

function parseSpfTokens(tokens: string[]): {
  invalidTokens: string[];
  includes: string[];
  redirectTarget: string | null;
  lookupCount: number;
  allQualifier: string | null;
  mxMechanisms: string[];
  ptrMechanismPresent: boolean;
} {
  const invalidTokens: string[] = [];
  const includes: string[] = [];
  let redirectTarget: string | null = null;
  let lookupCount = 0;
  let allQualifier: string | null = null;
  const mxMechanisms: string[] = [];
  let ptrMechanismPresent = false;
  let foundAll = false;

  for (const token of tokens) {
    if (foundAll) break;
    if (!isValidSpfMechanism(token)) {
      invalidTokens.push(token);
      continue;
    }
    const stripped = token.replace(/^[+\-~?]/, '');
    const mechName = stripped.split(/[:/=]/)[0].toLowerCase();

    if (LOOKUP_MECHANISMS.has(mechName) || mechName === 'redirect') {
      lookupCount += 1;
    }
    if (mechName === 'mx') {
      const stripped = token.replace(/^[+\-~?]/, '');
      mxMechanisms.push(
        stripped.includes(':')
          ? stripped.slice(stripped.indexOf(':') + 1).split('/')[0]
          : '',
      );
    }
    if (mechName === 'ptr') ptrMechanismPresent = true;
    if (mechName === 'include') {
      includes.push(stripped.slice('include:'.length).toLowerCase());
    }
    if (mechName === 'redirect') {
      redirectTarget = stripped.slice('redirect='.length).toLowerCase();
    }
    if (mechName === 'all') {
      const prefix = token[0];
      allQualifier = ['-', '~', '?', '+'].includes(prefix) ? prefix : '+';
      foundAll = true;
    }
  }

  // RFC 7208 §6.1: redirect= is ignored when an "all" mechanism is present, wherever it
  // appears, so it must neither be followed nor counted as a DNS lookup.
  if (allQualifier !== null && redirectTarget !== null) {
    redirectTarget = null;
    lookupCount -= 1;
  }

  return {
    invalidTokens,
    includes,
    redirectTarget,
    lookupCount,
    allQualifier,
    mxMechanisms,
    ptrMechanismPresent,
  };
}

@Injectable()
export class SpfChecker implements DomainChecker {
  readonly checkType = 'SPF' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    let resolverSource = 'dns-txt';
    try {
      const txtLookup = this.dnsResolver.resolveTxtWithMeta
        ? await this.dnsResolver.resolveTxtWithMeta(context.domain)
        : {
            records: await this.dnsResolver.resolveTxt(context.domain),
            resolver: 'dns-txt',
          };
      const txtRows = txtLookup.records;
      resolverSource = `dns-txt:${txtLookup.resolver}`;
      const txtStrings = txtRows.map((chunks) => chunks.join(''));
      const spfRecords = txtStrings.filter((s) =>
        /^v=spf1(\s|$)/i.test(s.trim()),
      );

      const dnsRecord = {
        queryName: context.domain,
        recordType: 'TXT',
        rcode: 'NOERROR',
        answers: txtStrings,
        queriedAt: observedAt,
      };

      if (spfRecords.length === 0) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: null,
          expectedCondition:
            'Exactly one valid v=spf1 TXT record ending with -all or ~all',
          evidence: { spfRecords: [] },
          source: resolverSource,
          observedAt,
          explanation: 'No SPF (v=spf1) record was found.',
          recommendationCode: 'ADD_SPF_RECORD',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (spfRecords.length > 1) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: spfRecords.join(' | '),
          expectedCondition: 'Only one SPF record per domain (RFC 7208)',
          evidence: { spfRecords },
          source: resolverSource,
          observedAt,
          explanation: `Multiple SPF records (${spfRecords.length}) found. RFC 7208 treats multiple SPF records as PermError.`,
          recommendationCode: 'MERGE_SPF_RECORDS',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      const raw = spfRecords[0].trim();
      const tokens = raw.split(/\s+/).slice(1);
      const {
        invalidTokens,
        includes,
        redirectTarget,
        lookupCount,
        allQualifier,
        mxMechanisms,
        ptrMechanismPresent,
      } = parseSpfTokens(tokens);

      const detectedSenders = this.detectSenders(includes);
      const managedSenders = detectedSenders.filter((sender) =>
        MANAGED_SENDER_PLATFORMS.has(sender),
      );

      if (invalidTokens.length > 0) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: raw,
          expectedCondition: 'Syntactically valid SPF mechanisms',
          evidence: {
            spfRecords,
            invalidTokens,
            lookupCount,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation: `SPF record contains invalid syntax tokens: ${invalidTokens.join(', ')}.`,
          recommendationCode: 'FIX_SPF_SYNTAX',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (allQualifier === '+') {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'CRITICAL',
          observedValue: raw,
          expectedCondition: 'SPF should end with -all or ~all, never +all',
          evidence: {
            spfRecords,
            allQualifier,
            lookupCount,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation:
            'SPF uses +all, allowing any server on the internet to pass SPF for this domain.',
          recommendationCode: 'FIX_SPF_PLUS_ALL',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      const state: SpfRecursiveState = {
        totalLookupCount: lookupCount,
        voidLookupCount: 0,
        loopDetected: false,
        loopChain: [],
        lookupErrors: [],
        evaluatedDomains: [],
        macroTargetsSkipped: [],
        truncatedAtLimit: false,
        redirectedAllQualifier: null,
        mxNameLimitExceeded: false,
        ptrMechanismPresent: false,
      };
      state.ptrMechanismPresent = ptrMechanismPresent;
      await this.checkMxMechanismNames(context.domain, mxMechanisms, state);
      const initialTargets: Array<{ domain: string; isRedirect: boolean }> = [
        ...includes.map((d) => ({ domain: d, isRedirect: false })),
        ...(redirectTarget && allQualifier === null
          ? [{ domain: redirectTarget, isRedirect: true }]
          : []),
      ];
      await this.evaluateSpfTargets(
        initialTargets,
        1,
        new Set([context.domain.toLowerCase()]),
        state,
      );

      const effectiveAllQualifier =
        allQualifier ?? state.redirectedAllQualifier;

      if (state.mxNameLimitExceeded) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: raw,
          expectedCondition:
            'An mx mechanism must not resolve to more than 10 MX names',
          evidence: {
            spfRecords,
            allQualifier,
            totalLookupCount: state.totalLookupCount,
            mxNameLimitExceeded: true,
            ptrMechanismPresent: state.ptrMechanismPresent,
          },
          source: resolverSource,
          observedAt,
          explanation:
            'SPF mx mechanism resolved to more than 10 MX names (permanent RFC 7208 error).',
          recommendationCode: 'REDUCE_SPF_MX_NAMES',
          errorReason: 'MX mechanism exceeded 10-name limit',
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (state.loopDetected) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: raw,
          expectedCondition: 'Acyclic SPF include/redirect chain (RFC 7208)',
          evidence: {
            spfRecords,
            allQualifier,
            topLevelLookupCount: lookupCount,
            totalLookupCount: state.totalLookupCount,
            loopChain: state.loopChain,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation: `SPF evaluation detected a recursive include/redirect loop (${state.loopChain.join(' -> ')}).`,
          recommendationCode: 'FIX_SPF_LOOP',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (state.totalLookupCount > 10) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: raw,
          expectedCondition:
            'SPF DNS lookup count must not exceed 10 across recursive includes (RFC 7208)',
          evidence: {
            spfRecords,
            allQualifier,
            topLevelLookupCount: lookupCount,
            totalLookupCount: state.totalLookupCount,
            evaluatedDomains: state.evaluatedDomains,
            truncatedAtLimit: state.truncatedAtLimit,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation: `Recursive SPF evaluation counted ${state.totalLookupCount} DNS lookups across nested includes (RFC 7208 limit is 10).`,
          recommendationCode: 'REDUCE_SPF_LOOKUPS',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (state.voidLookupCount > 2) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: raw,
          expectedCondition:
            'SPF void lookups must not exceed 2 (RFC 7208 Section 4.6.4)',
          evidence: {
            spfRecords,
            allQualifier,
            totalLookupCount: state.totalLookupCount,
            voidLookupCount: state.voidLookupCount,
            evaluatedDomains: state.evaluatedDomains,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation: `Recursive SPF evaluation encountered ${state.voidLookupCount} void lookups (limit is 2).`,
          recommendationCode: 'FIX_SPF_VOID_LOOKUPS',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      if (effectiveAllQualifier === '+') {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'CRITICAL',
          observedValue: raw,
          expectedCondition: 'SPF should end with -all or ~all, never +all',
          evidence: {
            spfRecords,
            allQualifier: effectiveAllQualifier,
            redirectTarget,
            totalLookupCount: state.totalLookupCount,
            evaluatedDomains: state.evaluatedDomains,
            detectedSenders,
            managedSenders,
          },
          source: resolverSource,
          observedAt,
          explanation:
            'SPF uses +all, allowing any server on the internet to pass SPF for this domain.',
          recommendationCode: 'FIX_SPF_PLUS_ALL',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [dnsRecord],
        };
      }

      const missingStrictAll =
        effectiveAllQualifier === null || effectiveAllQualifier === '?';
      const hasNestedIssues =
        state.lookupErrors.length > 0 || state.voidLookupCount > 0;
      const isWarning = missingStrictAll || hasNestedIssues;

      let explanation = `Valid SPF record with ${state.totalLookupCount} total recursive DNS lookup(s) and enforcement qualifier.`;
      let recommendationCode: string | null = null;
      if (missingStrictAll) {
        explanation =
          'SPF record is syntactically valid but lacks a strict -all or ~all enforcement qualifier.';
        recommendationCode = 'STRENGTHEN_SPF_ALL';
      } else if (hasNestedIssues) {
        explanation = `SPF record has ${state.totalLookupCount} lookup(s), with ${state.voidLookupCount} void lookup(s) and ${state.lookupErrors.length} nested DNS error(s).`;
        recommendationCode = 'REVIEW_SPF_INCLUDES';
      }

      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: isWarning ? 'WARNING' : 'PASS',
        severity: missingStrictAll ? 'MEDIUM' : 'LOW',
        observedValue: raw,
        expectedCondition:
          'Valid SPF record with <= 10 recursive DNS lookups and -all or ~all',
        evidence: {
          spfRecords,
          includes,
          redirectTarget,
          allQualifier: effectiveAllQualifier,
          topLevelLookupCount: lookupCount,
          totalLookupCount: state.totalLookupCount,
          voidLookupCount: state.voidLookupCount,
          evaluatedDomains: state.evaluatedDomains,
          lookupErrors: state.lookupErrors,
          macroTargetsSkipped: state.macroTargetsSkipped,
          ptrMechanismPresent: state.ptrMechanismPresent,
          ptrNote: state.ptrMechanismPresent
            ? 'ptr is discouraged by RFC 7208 and is not resolved.'
            : null,
          truncatedAtLimit: state.truncatedAtLimit,
          detectedSenders,
          managedSenders,
        },
        source: resolverSource,
        observedAt,
        explanation,
        recommendationCode,
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [dnsRecord],
      };
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: 'HIGH',
          observedValue: null,
          expectedCondition: 'Valid v=spf1 TXT record',
          evidence: { spfRecords: [] },
          source: resolverSource,
          observedAt,
          explanation: 'No TXT/SPF record found for this domain.',
          recommendationCode: 'ADD_SPF_RECORD',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }

      const reason = getDnsErrorMessage(error);
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Valid SPF record',
        evidence: { error: reason },
        source: resolverSource,
        observedAt,
        explanation:
          'SPF DNS lookup failed due to a resolver error or timeout.',
        recommendationCode: null,
        errorReason: reason,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }
  }

  /**
   * Counts DNS lookups for an arbitrary SPF record text, following nested
   * include/redirect targets through DNS exactly like the scanner does. Used by
   * the record generators so a draft record can be checked against the
   * 10-lookup limit before it is published.
   */
  async analyzeRecord(
    domain: string,
    record: string,
  ): Promise<SpfRecordAnalysis> {
    const trimmed = record.trim().replace(/^"+|"+$/g, '');
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    const empty: SpfRecordAnalysis = {
      valid: false,
      invalidTokens: [],
      allQualifier: null,
      topLevelLookupCount: 0,
      totalLookupCount: 0,
      lookupLimit: 10,
      exceedsLimit: false,
      truncated: false,
      voidLookupCount: 0,
      loopDetected: false,
      loopChain: [],
      ptrMechanismPresent: false,
      mxNameLimitExceeded: false,
      lookupErrors: [],
      breakdown: [],
      recordLength: trimmed.length,
    };
    if (tokens.length === 0 || tokens[0].toLowerCase() !== 'v=spf1') {
      return { ...empty, invalidTokens: tokens.slice(0, 1) };
    }
    const parsed = parseSpfTokens(tokens.slice(1));
    if (parsed.invalidTokens.length > 0) {
      return {
        ...empty,
        invalidTokens: parsed.invalidTokens,
        allQualifier: parsed.allQualifier,
        topLevelLookupCount: parsed.lookupCount,
        totalLookupCount: parsed.lookupCount,
        exceedsLimit: parsed.lookupCount > 10,
      };
    }
    const state: SpfRecursiveState = {
      totalLookupCount: parsed.lookupCount,
      voidLookupCount: 0,
      loopDetected: false,
      loopChain: [],
      lookupErrors: [],
      evaluatedDomains: [],
      macroTargetsSkipped: [],
      truncatedAtLimit: false,
      redirectedAllQualifier: null,
      mxNameLimitExceeded: false,
      ptrMechanismPresent: parsed.ptrMechanismPresent,
      breakdown: [
        { domain: domain.toLowerCase(), depth: 0, lookups: parsed.lookupCount },
      ],
    };
    await this.checkMxMechanismNames(domain, parsed.mxMechanisms, state);
    await this.evaluateSpfTargets(
      [
        ...parsed.includes.map((d) => ({ domain: d, isRedirect: false })),
        ...(parsed.redirectTarget && parsed.allQualifier === null
          ? [{ domain: parsed.redirectTarget, isRedirect: true }]
          : []),
      ],
      1,
      new Set([domain.toLowerCase()]),
      state,
    );
    return {
      valid: true,
      invalidTokens: [],
      allQualifier: parsed.allQualifier,
      topLevelLookupCount: parsed.lookupCount,
      totalLookupCount: state.totalLookupCount,
      lookupLimit: 10,
      exceedsLimit: state.totalLookupCount > 10,
      truncated: state.truncatedAtLimit,
      voidLookupCount: state.voidLookupCount,
      loopDetected: state.loopDetected,
      loopChain: state.loopChain,
      ptrMechanismPresent: state.ptrMechanismPresent,
      mxNameLimitExceeded: state.mxNameLimitExceeded,
      lookupErrors: state.lookupErrors,
      breakdown: state.breakdown ?? [],
      recordLength: trimmed.length,
    };
  }

  private detectSenders(includes: string[]): string[] {
    return detectSpfSenders(includes);
  }

  private async checkMxMechanismNames(
    baseDomain: string,
    mxMechanisms: string[],
    state: SpfRecursiveState,
  ): Promise<void> {
    for (const mechanismDomain of mxMechanisms) {
      const domain = mechanismDomain || baseDomain;
      try {
        const mx = await this.dnsResolver.resolveMx(domain);
        if (mx.length > 10) {
          state.mxNameLimitExceeded = true;
          return;
        }
      } catch {
        // MX lookup failures are handled by the normal SPF lookup-error paths.
      }
    }
  }

  private async evaluateSpfTargets(
    targets: Array<{ domain: string; isRedirect: boolean }>,
    depth: number,
    pathDomains: Set<string>,
    state: SpfRecursiveState,
    index = 0,
  ): Promise<void> {
    if (
      index >= targets.length ||
      state.loopDetected ||
      state.totalLookupCount > 10 ||
      state.totalLookupCount >= MAX_SPF_EVALUATED_LOOKUPS
    ) {
      if (
        index < targets.length &&
        !state.loopDetected &&
        state.totalLookupCount >= MAX_SPF_EVALUATED_LOOKUPS
      ) {
        state.truncatedAtLimit = true;
      }
      return;
    }

    if (depth > MAX_SPF_DEPTH) {
      state.truncatedAtLimit = true;
      return;
    }

    await this.evaluateSingleTarget(targets[index], depth, pathDomains, state);
    await this.evaluateSpfTargets(
      targets,
      depth,
      pathDomains,
      state,
      index + 1,
    );
  }

  private async evaluateSingleTarget(
    targetEntry: { domain: string; isRedirect: boolean },
    depth: number,
    pathDomains: Set<string>,
    state: SpfRecursiveState,
  ): Promise<void> {
    const { domain: target, isRedirect } = targetEntry;
    if (target.includes('%{')) {
      state.macroTargetsSkipped.push(target);
      return;
    }

    if (pathDomains.has(target)) {
      state.loopDetected = true;
      state.loopChain = [...pathDomains, target];
      return;
    }

    state.evaluatedDomains.push(target);
    try {
      const txtRows = await this.dnsResolver.resolveTxt(target);
      const spf = txtRows
        .map((chunks) => chunks.join(''))
        .find((s) => /^v=spf1(\s|$)/i.test(s.trim()));

      if (!spf) {
        state.voidLookupCount += 1;
        return;
      }

      const parsed = parseSpfTokens(spf.trim().split(/\s+/).slice(1));
      state.totalLookupCount += parsed.lookupCount;
      state.breakdown?.push({
        domain: target,
        depth,
        lookups: parsed.lookupCount,
      });
      if (parsed.ptrMechanismPresent) {
        state.ptrMechanismPresent = true;
      }
      await this.checkMxMechanismNames(target, parsed.mxMechanisms, state);

      if (isRedirect && parsed.allQualifier !== null) {
        state.redirectedAllQualifier = parsed.allQualifier;
      }

      const childTargets: Array<{ domain: string; isRedirect: boolean }> = [
        ...parsed.includes.map((d) => ({ domain: d, isRedirect: false })),
        ...(parsed.redirectTarget &&
        (!isRedirect || parsed.allQualifier === null)
          ? [{ domain: parsed.redirectTarget, isRedirect }]
          : []),
      ];
      if (childTargets.length > 0) {
        const nextPath = new Set(pathDomains);
        nextPath.add(target);
        await this.evaluateSpfTargets(childTargets, depth + 1, nextPath, state);
      }
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        state.voidLookupCount += 1;
      } else {
        state.lookupErrors.push({
          domain: target,
          reason: getDnsErrorMessage(error),
        });
      }
    }
  }
}
