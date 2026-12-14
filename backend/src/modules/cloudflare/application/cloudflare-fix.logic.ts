/**
 * Pure planning logic for one-click Cloudflare DNS fixes. Nothing here calls
 * the network. The invariants it enforces:
 *  - only the single record we are asked to fix is ever touched (an SPF TXT
 *    at the apex, or the `_dmarc` name);
 *  - we never delete a record;
 *  - ambiguous situations (several SPF records, redirect=, a DMARC TXT where a
 *    CNAME is wanted) are refused rather than guessed at.
 */
export interface CfRecord {
  id: string;
  type: string;
  name: string;
  content: string;
}

export type PlanOp =
  | {
      op: 'noop';
      type: string;
      name: string;
      before: string;
      after: string;
      reason: string;
    }
  | { op: 'create'; type: string; name: string; after: string }
  | {
      op: 'update';
      type: string;
      name: string;
      recordId: string;
      before: string;
      after: string;
    };

export interface FixPlan {
  blocked: string | null;
  changes: PlanOp[];
}

export const stripQuotes = (v: string) => v.replace(/^"(.*)"$/s, '$1').trim();
const isSpf = (c: string) => /^v=spf1(\s|$)/i.test(stripQuotes(c));
const isAll = (t: string) => /^[+\-~?]?all$/i.test(t);

const blocked = (reason: string): FixPlan => ({ blocked: reason, changes: [] });

/** Inserts `include:<host>` ahead of the terminal `all`, leaving every other term intact. */
export function mergeSpfInclude(existing: string, includeHost: string): string {
  const terms = stripQuotes(existing).split(/\s+/);
  const wanted = `include:${includeHost}`.toLowerCase();
  if (terms.some((t) => t.toLowerCase().replace(/^[+]/, '') === wanted)) {
    return terms.join(' ');
  }
  const allIdx = terms.findIndex((t, i) => i > 0 && isAll(t));
  if (allIdx === -1) {
    terms.push(`include:${includeHost}`, '~all');
  } else {
    terms.splice(allIdx, 0, `include:${includeHost}`);
  }
  return terms.join(' ');
}

export function planSpfInclude(
  domain: string,
  txtRecords: CfRecord[],
  includeHost: string,
): FixPlan {
  const spf = txtRecords.filter(
    (r) => r.name.toLowerCase() === domain && isSpf(r.content),
  );
  if (spf.length > 1) {
    return blocked(
      'This domain has more than one SPF record, which is invalid. Remove the extra record in Cloudflare yourself, then try again.',
    );
  }
  if (spf.length === 0) {
    return {
      blocked: null,
      changes: [
        {
          op: 'create',
          type: 'TXT',
          name: domain,
          after: `v=spf1 include:${includeHost} ~all`,
        },
      ],
    };
  }
  const current = stripQuotes(spf[0].content);
  if (/\sredirect=/i.test(current)) {
    return blocked(
      'The current SPF record uses redirect=, so it cannot be safely extended. Edit it manually.',
    );
  }
  const after = mergeSpfInclude(current, includeHost);
  if (after === current) {
    return {
      blocked: null,
      changes: [
        {
          op: 'noop',
          type: 'TXT',
          name: domain,
          before: current,
          after,
          reason: 'Already included.',
        },
      ],
    };
  }
  return {
    blocked: null,
    changes: [
      {
        op: 'update',
        type: 'TXT',
        name: domain,
        recordId: spf[0].id,
        before: current,
        after,
      },
    ],
  };
}

export function planSpfHosted(
  domain: string,
  txtRecords: CfRecord[],
  hostedHost: string,
): FixPlan {
  const spf = txtRecords.filter(
    (r) => r.name.toLowerCase() === domain && isSpf(r.content),
  );
  const after = `v=spf1 redirect=${hostedHost}`;
  if (spf.length > 1) {
    return blocked(
      'This domain has more than one SPF record, which is invalid. Remove the extra record in Cloudflare yourself, then try again.',
    );
  }
  if (spf.length === 0) {
    return {
      blocked: null,
      changes: [{ op: 'create', type: 'TXT', name: domain, after }],
    };
  }
  const current = stripQuotes(spf[0].content);
  if (current.toLowerCase() === after.toLowerCase()) {
    return {
      blocked: null,
      changes: [
        {
          op: 'noop',
          type: 'TXT',
          name: domain,
          before: current,
          after,
          reason: 'Already pointing at the hosted record.',
        },
      ],
    };
  }
  return {
    blocked: null,
    changes: [
      {
        op: 'update',
        type: 'TXT',
        name: domain,
        recordId: spf[0].id,
        before: current,
        after,
      },
    ],
  };
}

export function planDmarcHosted(
  domain: string,
  recordsAtDmarcName: CfRecord[],
  hostedHost: string,
): FixPlan {
  const name = `_dmarc.${domain}`;
  const here = recordsAtDmarcName.filter((r) => r.name.toLowerCase() === name);
  const cname = here.find((r) => r.type === 'CNAME');
  const txt = here.filter((r) => r.type === 'TXT');
  if (txt.length > 0) {
    return blocked(
      `A DMARC TXT record already exists at ${name}. A CNAME cannot coexist with it; delete the TXT record in Cloudflare first (we never delete records for you).`,
    );
  }
  if (cname) {
    const target = stripQuotes(cname.content).replace(/\.$/, '').toLowerCase();
    if (target === hostedHost.toLowerCase()) {
      return {
        blocked: null,
        changes: [
          {
            op: 'noop',
            type: 'CNAME',
            name,
            before: target,
            after: hostedHost,
            reason: 'Already pointing at the hosted record.',
          },
        ],
      };
    }
    return {
      blocked: null,
      changes: [
        {
          op: 'update',
          type: 'CNAME',
          name,
          recordId: cname.id,
          before: target,
          after: hostedHost,
        },
      ],
    };
  }
  return {
    blocked: null,
    changes: [{ op: 'create', type: 'CNAME', name, after: hostedHost }],
  };
}

export interface VerificationResult {
  /** Every applied change is present exactly as intended. */
  verified: boolean;
  /** No record we did not mean to touch changed, appeared or vanished. */
  unrelatedUnchanged: boolean;
  problems: string[];
  /**
   * Informational only: whether public DNS already serves the new value.
   * Caches can lag Cloudflare's own API, so this never changes `verified`.
   */
  publicDns?: PublicDnsState;
}

export type PublicDnsState = 'MATCHES' | 'NOT_YET' | 'UNKNOWN';

/** Pure comparison of what public DNS returned with what we wrote. */
export function comparePublicDns(
  changes: PlanOp[],
  served: Map<string, string[]>,
): PublicDnsState {
  let state: PublicDnsState = 'MATCHES';
  for (const c of changes) {
    if (c.op === 'noop') continue;
    const values = served.get(`${c.type} ${c.name}`);
    if (!values) return 'UNKNOWN';
    const want = norm(c.type, c.after);
    if (!values.some((v) => norm(c.type, v) === want)) state = 'NOT_YET';
  }
  return state;
}

const norm = (type: string, v: string) => {
  const s = stripQuotes(v).trim().toLowerCase();
  return type === 'CNAME' ? s.replace(/\.$/, '') : s;
};

/**
 * Compares the zone's records before and after an apply. `before` and `after`
 * must be the same set of queries (same type+name pairs). Pure: no network.
 */
export function verifyApplied(
  changes: PlanOp[],
  before: CfRecord[],
  after: CfRecord[],
): VerificationResult {
  const problems: string[] = [];
  const touched = new Set<string>();
  let verified = true;
  for (const c of changes) {
    if (c.op === 'noop') continue;
    const here = after.filter(
      (r) => r.type === c.type && r.name.toLowerCase() === c.name,
    );
    const want = norm(c.type, c.after);
    if (c.op === 'update') {
      touched.add(c.recordId);
      const rec = here.find((r) => r.id === c.recordId);
      if (!rec) {
        verified = false;
        problems.push(`${c.type} ${c.name}: the updated record was not found.`);
      } else if (norm(c.type, rec.content) !== want) {
        verified = false;
        problems.push(
          `${c.type} ${c.name}: Cloudflare still shows the old value.`,
        );
      }
    } else {
      const match = here.filter((r) => norm(c.type, r.content) === want);
      if (match.length !== 1) {
        verified = false;
        problems.push(
          match.length === 0
            ? `${c.type} ${c.name}: the new record was not found.`
            : `${c.type} ${c.name}: the record exists more than once.`,
        );
      } else {
        touched.add(match[0].id);
      }
    }
    if (c.type === 'TXT' && isSpf(c.after)) {
      const spf = here.filter((r) => isSpf(r.content));
      if (spf.length !== 1) {
        verified = false;
        problems.push(
          `${c.name} has ${spf.length} SPF records after the change; expected exactly one.`,
        );
      }
    }
  }
  let unrelatedUnchanged = true;
  const afterById = new Map(after.map((r) => [r.id, r]));
  for (const r of before) {
    if (touched.has(r.id)) continue;
    const now = afterById.get(r.id);
    if (!now || norm(r.type, now.content) !== norm(r.type, r.content)) {
      unrelatedUnchanged = false;
      problems.push(`An unrelated ${r.type} record at ${r.name} changed.`);
    }
  }
  const beforeIds = new Set(before.map((r) => r.id));
  for (const r of after) {
    if (!beforeIds.has(r.id) && !touched.has(r.id)) {
      unrelatedUnchanged = false;
      problems.push(`An unexpected ${r.type} record appeared at ${r.name}.`);
    }
  }
  return { verified, unrelatedUnchanged, problems };
}
