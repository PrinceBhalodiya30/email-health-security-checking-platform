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
