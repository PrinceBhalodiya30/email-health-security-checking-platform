import { registrableDomain } from '../../../common/domain/registrable-domain';

export type LookalikeKind =
  'TYPO' | 'HOMOGLYPH' | 'HYPHEN' | 'TLD_SWAP' | 'KEYWORD' | 'OTHER';

export interface LookalikeVariant {
  candidate: string;
  kind: LookalikeKind;
}

export const LOOKALIKE_TARGET = 100;

const ADJACENT_KEYS: Record<string, string> = {
  a: 'sq',
  b: 'vn',
  c: 'xv',
  d: 'sf',
  e: 'wr',
  f: 'dg',
  g: 'fh',
  h: 'gj',
  i: 'uo',
  j: 'hk',
  k: 'jl',
  l: 'k',
  m: 'n',
  n: 'bm',
  o: 'ip',
  p: 'o',
  q: 'w',
  r: 'et',
  s: 'ad',
  t: 'ry',
  u: 'yi',
  v: 'cb',
  w: 'qe',
  x: 'zc',
  y: 'tu',
  z: 'x',
};
const HOMOGLYPHS: Array<[string, string]> = [
  ['o', '0'],
  ['l', '1'],
  ['i', '1'],
  ['i', 'l'],
  ['l', 'i'],
  ['a', '4'],
  ['e', '3'],
  ['s', '5'],
  ['m', 'rn'],
  ['w', 'vv'],
  ['d', 'cl'],
  ['b', '6'],
];
const SWAP_TLDS = [
  'com',
  'net',
  'org',
  'co',
  'shop',
  'store',
  'online',
  'info',
  'io',
  'co.uk',
  'uk',
  'biz',
  'xyz',
  'app',
  'site',
];
const KEYWORDS = [
  'shop',
  'store',
  'online',
  'support',
  'secure',
  'login',
  'pay',
  'help',
  'official',
  'uk',
];

/**
 * Deterministic, bounded list of domain variations of the registrable domain,
 * interleaved across categories so a cap never drops a whole category.
 * Valid DNS labels only; never includes the domain itself.
 */
export function generateLookalikeVariants(
  domain: string,
  limit: number = LOOKALIKE_TARGET,
): LookalikeVariant[] {
  const base = registrableDomain(domain);
  if (!base) return [];
  const dot = base.indexOf('.');
  if (dot <= 0) return [];
  const sld = base.slice(0, dot);
  const tld = base.slice(dot + 1);
  const valid = (label: string) =>
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) && label.length <= 63;

  const pools: Record<LookalikeKind, LookalikeVariant[]> = {
    TYPO: [],
    HOMOGLYPH: [],
    HYPHEN: [],
    TLD_SWAP: [],
    KEYWORD: [],
    OTHER: [],
  };
  const add = (kind: LookalikeKind, label: string, tldPart = tld) => {
    if (valid(label))
      pools[kind].push({ candidate: `${label}.${tldPart}`, kind });
  };

  for (let i = 0; i < sld.length; i += 1) {
    add('TYPO', sld.slice(0, i) + sld.slice(i + 1)); // omission
    add('TYPO', sld.slice(0, i) + sld[i] + sld.slice(i)); // duplication
    if (i < sld.length - 1) {
      add('TYPO', sld.slice(0, i) + sld[i + 1] + sld[i] + sld.slice(i + 2)); // transposition
    }
    for (const k of ADJACENT_KEYS[sld[i]] ?? '') {
      add('TYPO', sld.slice(0, i) + k + sld.slice(i + 1)); // adjacent key
    }
  }
  for (const [from, to] of HOMOGLYPHS) {
    let idx = sld.indexOf(from);
    while (idx !== -1) {
      add('HOMOGLYPH', sld.slice(0, idx) + to + sld.slice(idx + from.length));
      idx = sld.indexOf(from, idx + 1);
    }
  }
  for (let i = 1; i < sld.length; i += 1)
    add('HYPHEN', `${sld.slice(0, i)}-${sld.slice(i)}`);
  for (const t of SWAP_TLDS) if (t !== tld) add('TLD_SWAP', sld, t);
  for (const w of KEYWORDS) {
    add('KEYWORD', `${sld}-${w}`);
    add('KEYWORD', `${w}-${sld}`);
    add('KEYWORD', `${sld}${w}`);
  }
  add('OTHER', `${sld}s`);
  add('OTHER', `my${sld}`);
  add('OTHER', `the${sld}`);

  const seen = new Set<string>([base]);
  const out: LookalikeVariant[] = [];
  const order: LookalikeKind[] = [
    'TYPO',
    'HOMOGLYPH',
    'TLD_SWAP',
    'HYPHEN',
    'KEYWORD',
    'OTHER',
  ];
  let progressed = true;
  for (let round = 0; out.length < limit && progressed; round += 1) {
    progressed = false;
    for (const kind of order) {
      const item = pools[kind][round];
      if (!item) continue;
      progressed = true;
      if (seen.has(item.candidate)) continue;
      seen.add(item.candidate);
      out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}
