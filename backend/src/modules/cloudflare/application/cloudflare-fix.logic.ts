/**
 * Pure planning logic for one-click Cloudflare DNS fixes. Nothing here calls
 * the network. The invariants it enforces:
 *  - only the single record we are asked to fix is ever touched (an SPF TXT
 *    at the apex, or the `_dmarc` name);
 *  - fixes never delete a record (only a rollback removes a record that the
 *    change being rolled back created itself);
 *  - ambiguous situations (several SPF records, redirect=, a DMARC TXT where a
 *    CNAME is wanted) are refused rather than guessed at.
 */
export interface CfRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  /** MX priority; absent for other types. */
  priority?: number;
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
  | {
      op: 'create';
      type: string;
      name: string;
      after: string;
      priority?: number;
    }
  | {
      op: 'delete';
      type: string;
      name: string;
      recordId: string;
      before: string;
    }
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
    if (c.op === 'noop' || c.op === 'delete') continue;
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
    if (c.op === 'delete') {
      touched.add(c.recordId);
      if (after.some((r) => r.id === c.recordId)) {
        verified = false;
        problems.push(`${c.type} ${c.name}: the record is still present.`);
      }
      continue;
    }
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

// ---------------------------------------------------------------------------
// Expanded fix actions: DMARC policy, DKIM record, custom record, rollback.
// ---------------------------------------------------------------------------

export const DMARC_POLICIES = ['none', 'quarantine', 'reject'] as const;
export type DmarcPolicy = (typeof DMARC_POLICIES)[number];
export const CUSTOM_RECORD_TYPES = ['TXT', 'CNAME', 'MX'] as const;
export type CustomRecordType = (typeof CUSTOM_RECORD_TYPES)[number];

/** Flat, validated parameters for the actions that need input. */
export interface FixParams {
  /** DMARC_SET_POLICY */
  policy?: DmarcPolicy;
  /** DMARC_SET_POLICY: normalised `mailto:a@x,mailto:b@x` */
  rua?: string;
  /** DKIM_ADD_RECORD */
  selector?: string;
  /** DKIM_ADD_RECORD (TXT | CNAME) and CUSTOM_DNS_RECORD (TXT | CNAME | MX) */
  recordType?: CustomRecordType;
  /** CUSTOM_DNS_RECORD: fully-qualified, lower-case, inside the domain */
  name?: string;
  /** DKIM_ADD_RECORD / CUSTOM_DNS_RECORD */
  value?: string;
  /** CUSTOM_DNS_RECORD (MX) */
  priority?: number;
}

export type ParamsResult =
  { ok: true; params: FixParams } | { ok: false; error: string };

const fail = (error: string): ParamsResult => ({ ok: false, error });
const SELECTOR = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
// no control characters, no line breaks; quotes are stripped separately
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function normaliseHost(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (host.length === 0 || host.length > 253) return null;
  const labels = host.split('.');
  if (labels.length < 2) return null;
  for (const l of labels) {
    if (!/^_?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return null;
  }
  return host;
}

/** Normalises `rua` to mailto: URIs; at most three, each a plain email. */
function normaliseRua(raw: string): string | null {
  const parts = raw
    .split(',')
    .map((p) => p.trim().replace(/^mailto:/i, ''))
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 3) return null;
  if (!parts.every((p) => EMAIL.test(p))) return null;
  return parts.map((p) => `mailto:${p}`).join(',');
}

/**
 * The only places a CUSTOM_DNS_RECORD may write, relative to the domain.
 * Everything else (SPF, DMARC, DKIM) has a dedicated, safer action.
 */
function customNameAllowed(
  rel: string,
  type: CustomRecordType,
  value: string,
): string | null {
  if (rel === '') {
    if (type === 'CNAME')
      return 'A CNAME cannot be created at the domain root.';
    if (type === 'TXT' && /^v=(spf1|dmarc1)\b/i.test(value)) {
      return 'Use the SPF or DMARC fix for SPF and DMARC records.';
    }
    return null;
  }
  if (rel === '_mta-sts' && type === 'TXT') return null;
  if (rel === 'mta-sts' && type === 'CNAME') return null;
  if (rel === '_smtp._tls' && type === 'TXT') return null;
  return 'That record name is not allowed. Allowed: the domain root (TXT, MX), _mta-sts (TXT), mta-sts (CNAME), _smtp._tls (TXT, for TLS-RPT).';
}

/** Only real strings count as input; objects and the like become empty. */
const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

/**
 * A DKIM key record is a `;`-separated tag list: an optional leading `v=DKIM1`, an optional
 * `k=rsa|ed25519`, and a `p=` public key in base64 (an empty `p=` means revoked and is refused).
 */
export function isValidDkimTxt(value: string): boolean {
  const tags = value
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const i = t.indexOf('=');
      return i < 0
        ? ([t.toLowerCase(), ''] as const)
        : ([
            t.slice(0, i).trim().toLowerCase(),
            t.slice(i + 1).trim(),
          ] as const);
    });
  if (tags.length === 0) return false;
  const map = new Map(tags);
  if (map.size !== tags.length) return false; // duplicate tag
  const v = map.get('v');
  if (v !== undefined && v.toUpperCase() !== 'DKIM1') return false;
  if (v !== undefined && tags[0][0] !== 'v') return false; // v= must come first
  const k = map.get('k');
  if (k !== undefined && !/^(rsa|ed25519)$/i.test(k)) return false;
  const p = (map.get('p') ?? '').replace(/\s+/g, '');
  return p.length >= 16 && /^[A-Za-z0-9+/]+={0,2}$/.test(p);
}

/** Validates and normalises the parameters an action needs. Pure. */
export function validateFixParams(
  action: string,
  raw: Partial<Record<keyof FixParams, unknown>>,
  domain: string,
): ParamsResult {
  if (action === 'DMARC_SET_POLICY') {
    const policy = str(raw.policy).toLowerCase();
    if (!(DMARC_POLICIES as readonly string[]).includes(policy)) {
      return fail('Choose a DMARC policy: none, quarantine or reject.');
    }
    const out: FixParams = { policy: policy as DmarcPolicy };
    if (raw.rua !== undefined && str(raw.rua).trim() !== '') {
      const rua = normaliseRua(str(raw.rua));
      if (!rua) {
        return fail(
          'Report addresses must be 1 to 3 valid email addresses separated by commas.',
        );
      }
      out.rua = rua;
    }
    return { ok: true, params: out };
  }
  if (action === 'DKIM_ADD_RECORD') {
    const selector = str(raw.selector).trim().toLowerCase();
    if (!SELECTOR.test(selector)) {
      return fail(
        'The DKIM selector may only contain letters, digits and hyphens.',
      );
    }
    const recordType = str(raw.recordType).toUpperCase();
    if (recordType !== 'CNAME' && recordType !== 'TXT') {
      return fail('A DKIM record must be a CNAME or a TXT record.');
    }
    const rawValue = str(raw.value);
    if (CONTROL.test(rawValue)) return fail('The DKIM value is not valid.');
    if (recordType === 'CNAME') {
      const host = normaliseHost(rawValue);
      if (!host) return fail('The DKIM CNAME target must be a valid hostname.');
      return {
        ok: true,
        params: { selector, recordType: 'CNAME', value: host },
      };
    }
    const value = stripQuotes(rawValue).trim();
    if (value.length === 0 || value.length > 2048 || !isValidDkimTxt(value)) {
      return fail(
        'A DKIM TXT value must look like v=DKIM1; k=rsa; p=<base64 public key>',
      );
    }
    return { ok: true, params: { selector, recordType: 'TXT', value } };
  }
  if (action === 'CUSTOM_DNS_RECORD') {
    const type = str(raw.recordType).toUpperCase();
    if (!(CUSTOM_RECORD_TYPES as readonly string[]).includes(type)) {
      return fail('A custom record must be TXT, CNAME or MX.');
    }
    const recordType = type as CustomRecordType;
    let name = str(raw.name).trim().toLowerCase().replace(/\.$/, '');
    if (name === '' || name === '@') name = domain;
    else if (name !== domain && !name.endsWith(`.${domain}`)) {
      name = `${name}.${domain}`;
    }
    const rel = name === domain ? '' : name.slice(0, -(domain.length + 1));
    if (rel !== '' && !rel.split('.').every((l) => /^_?[a-z0-9-]+$/.test(l))) {
      return fail('The record name is not valid.');
    }
    const rawValue = str(raw.value);
    if (CONTROL.test(rawValue)) return fail('The record value is not valid.');
    let value: string;
    let priority: number | undefined;
    if (recordType === 'TXT') {
      value = stripQuotes(rawValue).trim();
      if (value.length === 0 || value.length > 1024) {
        return fail('A TXT value must be between 1 and 1024 characters.');
      }
    } else {
      const host = normaliseHost(rawValue);
      if (!host) return fail('The target must be a valid hostname.');
      value = host;
      if (recordType === 'CNAME' && host === name) {
        return fail('A CNAME cannot point at itself.');
      }
      if (recordType === 'MX') {
        const p = Number(raw.priority);
        if (!Number.isInteger(p) || p < 0 || p > 65535) {
          return fail('An MX record needs a priority between 0 and 65535.');
        }
        priority = p;
      }
    }
    const denied = customNameAllowed(rel, recordType, value);
    if (denied) return fail(denied);
    return {
      ok: true,
      params: {
        recordType,
        name,
        value,
        ...(priority === undefined ? {} : { priority }),
      },
    };
  }
  return { ok: true, params: {} };
}

const isDmarc = (c: string) => /^v=DMARC1\b/i.test(stripQuotes(c));

/** Parses `k=v; k=v` DMARC tags, preserving order. */
function parseTags(record: string): Array<[string, string]> {
  return stripQuotes(record)
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const i = t.indexOf('=');
      return i === -1
        ? ([t.toLowerCase(), ''] as [string, string])
        : ([t.slice(0, i).trim().toLowerCase(), t.slice(i + 1).trim()] as [
            string,
            string,
          ]);
    });
}

/** Sets `p` (and optionally `rua`) while keeping every other tag as it was. */
export function mergeDmarcPolicy(
  existing: string | null,
  policy: DmarcPolicy,
  rua?: string,
): string {
  const tags = existing ? parseTags(existing) : [];
  const rest = tags.filter(([k]) => k !== 'v' && k !== 'p');
  let replaced = false;
  const ordered = rest.map(([k, v]): [string, string] => {
    if (rua && k === 'rua') {
      replaced = true;
      return [k, rua];
    }
    return [k, v];
  });
  if (rua && !replaced) ordered.push(['rua', rua]);
  return [
    'v=DMARC1',
    `p=${policy}`,
    ...ordered.map(([k, v]) => (v === '' ? k : `${k}=${v}`)),
  ].join('; ');
}

export function planDmarcPolicy(
  domain: string,
  recordsAtDmarcName: CfRecord[],
  params: Pick<FixParams, 'policy' | 'rua'>,
): FixPlan {
  const name = `_dmarc.${domain}`;
  const here = recordsAtDmarcName.filter((r) => r.name.toLowerCase() === name);
  if (!params.policy) return blocked('Choose a DMARC policy.');
  if (here.some((r) => r.type === 'CNAME')) {
    return blocked(
      `${name} is a CNAME (hosted DMARC). Change the hosted DMARC record instead, or remove the CNAME in Cloudflare yourself first.`,
    );
  }
  const dmarc = here.filter((r) => r.type === 'TXT' && isDmarc(r.content));
  if (dmarc.length > 1) {
    return blocked(
      `${name} has more than one DMARC record, which is invalid. Remove the extra record in Cloudflare yourself, then try again.`,
    );
  }
  if (dmarc.length === 0) {
    return {
      blocked: null,
      changes: [
        {
          op: 'create',
          type: 'TXT',
          name,
          after: mergeDmarcPolicy(null, params.policy, params.rua),
        },
      ],
    };
  }
  const current = stripQuotes(dmarc[0].content);
  const after = mergeDmarcPolicy(current, params.policy, params.rua);
  const same =
    parseTags(current)
      .map(([k, v]) => `${k}=${v}`)
      .join(';')
      .toLowerCase() ===
    parseTags(after)
      .map(([k, v]) => `${k}=${v}`)
      .join(';')
      .toLowerCase();
  if (same) {
    return {
      blocked: null,
      changes: [
        {
          op: 'noop',
          type: 'TXT',
          name,
          before: current,
          after: current,
          reason: 'This DMARC policy is already set.',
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
        name,
        recordId: dmarc[0].id,
        before: current,
        after,
      },
    ],
  };
}

export function planDkimRecord(
  domain: string,
  recordsAtName: CfRecord[],
  params: Pick<FixParams, 'selector' | 'recordType' | 'value'>,
): FixPlan {
  if (!params.selector || !params.recordType || !params.value) {
    return blocked('A selector, record type and value are required.');
  }
  const name = `${params.selector}._domainkey.${domain}`;
  const here = recordsAtName.filter((r) => r.name.toLowerCase() === name);
  const type = params.recordType;
  const same = here.filter((r) => r.type === type);
  if (
    here.some(
      (r) => r.type !== type && (r.type === 'CNAME' || type === 'CNAME'),
    )
  ) {
    return blocked(
      `${name} already has a ${type === 'CNAME' ? 'TXT' : 'CNAME'} record, which cannot coexist with a ${type} record. Remove it in Cloudflare yourself first (we never delete records for you).`,
    );
  }
  if (same.length > 1) {
    return blocked(
      `${name} has more than one ${type} record. Remove the extras in Cloudflare yourself, then try again.`,
    );
  }
  const want = norm(type, params.value);
  if (same.length === 1) {
    const current = stripQuotes(same[0].content);
    if (norm(type, current) === want) {
      return {
        blocked: null,
        changes: [
          {
            op: 'noop',
            type,
            name,
            before: current,
            after: params.value,
            reason: 'This DKIM record already exists.',
          },
        ],
      };
    }
    return {
      blocked: null,
      changes: [
        {
          op: 'update',
          type,
          name,
          recordId: same[0].id,
          before: current,
          after: params.value,
        },
      ],
    };
  }
  return {
    blocked: null,
    changes: [{ op: 'create', type, name, after: params.value }],
  };
}

export function planCustomRecord(
  domain: string,
  recordsAtName: CfRecord[],
  params: Pick<FixParams, 'recordType' | 'name' | 'value' | 'priority'>,
): FixPlan {
  const { recordType: type, name, value } = params;
  if (!type || !name || !value) {
    return blocked('A record type, name and value are required.');
  }
  const here = recordsAtName.filter((r) => r.name.toLowerCase() === name);
  const want = norm(type, value);
  const noop = (before: string): FixPlan => ({
    blocked: null,
    changes: [
      {
        op: 'noop',
        type,
        name,
        before,
        after: value,
        reason: 'This record already exists.',
      },
    ],
  });
  if (type === 'CNAME') {
    if (here.some((r) => r.type !== 'CNAME')) {
      return blocked(
        `${name} already has other records, which cannot coexist with a CNAME. Remove them in Cloudflare yourself first.`,
      );
    }
    const cname = here.filter((r) => r.type === 'CNAME');
    if (cname.length > 1) return blocked(`${name} has more than one CNAME.`);
    if (cname.length === 1) {
      if (norm('CNAME', cname[0].content) === want)
        return noop(cname[0].content);
      return {
        blocked: null,
        changes: [
          {
            op: 'update',
            type,
            name,
            recordId: cname[0].id,
            before: norm('CNAME', cname[0].content),
            after: value,
          },
        ],
      };
    }
    return {
      blocked: null,
      changes: [{ op: 'create', type, name, after: value }],
    };
  }
  if (here.some((r) => r.type === 'CNAME')) {
    return blocked(
      `${name} is a CNAME, which cannot coexist with a ${type} record. Remove it in Cloudflare yourself first.`,
    );
  }
  if (type === 'MX') {
    const dup = here.find(
      (r) =>
        r.type === 'MX' &&
        norm('MX', r.content) === want &&
        (r.priority ?? null) === (params.priority ?? null),
    );
    if (dup) return noop(dup.content);
    return {
      blocked: null,
      changes: [
        {
          op: 'create',
          type,
          name,
          after: value,
          priority: params.priority,
        },
      ],
    };
  }
  // TXT
  const txt = here.filter((r) => r.type === 'TXT');
  const dup = txt.find((r) => norm('TXT', r.content) === want);
  if (dup) return noop(dup.content);
  if (name !== domain && txt.length > 0) {
    return blocked(
      `${name} already has a TXT record. Edit or remove it in Cloudflare yourself; we only add new records here.`,
    );
  }
  return {
    blocked: null,
    changes: [{ op: 'create', type, name, after: value }],
  };
}

/** (type, name) pairs whose records a set of ops touches; used to snapshot. */
export function queriesForOps(changes: PlanOp[]): Array<[string, string]> {
  const seen = new Set<string>();
  const out: Array<[string, string]> = [];
  for (const c of changes) {
    const k = `${c.type} ${c.name}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([c.type, c.name]);
  }
  return out;
}

/**
 * Pure comparison used by the background re-check: is every intended end state
 * present in the records Cloudflare returned now? Unlike `verifyApplied` it has
 * no "before" snapshot, so it does not judge unrelated records.
 */
export function checkApplied(changes: PlanOp[], after: CfRecord[]): string[] {
  const problems: string[] = [];
  for (const c of changes) {
    if (c.op === 'noop') continue;
    if (c.op === 'delete') {
      if (after.some((r) => r.id === c.recordId)) {
        problems.push(`${c.type} ${c.name}: the record is still present.`);
      }
      continue;
    }
    const here = after.filter(
      (r) => r.type === c.type && r.name.toLowerCase() === c.name,
    );
    const want = norm(c.type, c.after);
    if (!here.some((r) => norm(c.type, r.content) === want)) {
      problems.push(`${c.type} ${c.name}: the expected value was not found.`);
    }
  }
  return problems;
}

export type RollbackPlan = { conflict: string | null; changes: PlanOp[] };

/**
 * Builds the inverse of an applied change. A rollback only proceeds when the
 * records are still exactly as that change left them; otherwise somebody else
 * edited them since and restoring the old value could destroy their work.
 */
export function planRollback(
  applied: PlanOp[],
  current: CfRecord[],
): RollbackPlan {
  const out: PlanOp[] = [];
  const changedSince = (c: PlanOp) =>
    `${c.type} ${c.name} was changed after this fix was applied, so it was not rolled back. Review it in Cloudflare.`;
  for (const c of applied) {
    if (c.op === 'noop' || c.op === 'delete') continue;
    if (c.op === 'create') {
      const id = (c as { recordId?: string | null }).recordId ?? null;
      const candidates = current.filter(
        (r) =>
          r.type === c.type &&
          r.name.toLowerCase() === c.name &&
          norm(c.type, r.content) === norm(c.type, c.after),
      );
      const rec = id ? current.find((r) => r.id === id) : candidates[0];
      if (
        !rec ||
        (!id && candidates.length !== 1) ||
        norm(c.type, rec.content) !== norm(c.type, c.after)
      ) {
        return { conflict: changedSince(c), changes: [] };
      }
      out.push({
        op: 'delete',
        type: c.type,
        name: c.name,
        recordId: rec.id,
        before: c.after,
      });
      continue;
    }
    const rec = current.find((r) => r.id === c.recordId);
    if (!rec || norm(c.type, rec.content) !== norm(c.type, c.after)) {
      return { conflict: changedSince(c), changes: [] };
    }
    out.push({
      op: 'update',
      type: c.type,
      name: c.name,
      recordId: c.recordId,
      before: c.after,
      after: c.before,
    });
  }
  return { conflict: null, changes: out };
}
