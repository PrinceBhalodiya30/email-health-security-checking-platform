
import { isWarningStatus } from './check-status';

export interface LabelledEvidenceRow {
  label: string;
  value: string;
  monospace?: boolean;
  copyValue?: string;
  highlight?: "error" | "warn";
}

const SEVERITY_ORDER: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

function formatUkDate(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleDateString("en-GB");
}

function formatUkDateTime(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString("en-GB");
}

const KNOWN_DNS_PROVIDERS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /(?:^|\.)cscdns\.(?:net|uk)$/i, name: "CSC" },
  { pattern: /(?:^|\.)cloudflare\.com$/i, name: "Cloudflare" },
  { pattern: /(?:^|\.)awsdns-\d+\./i, name: "Amazon Route 53" },
  { pattern: /(?:^|\.)googledomains\.com$/i, name: "Google Cloud DNS" },
  {
    pattern: /(?:^|\.)ns-cloud-[a-z0-9]+\.googledomains\.com$/i,
    name: "Google Cloud DNS",
  },
  {
    pattern: /(?:^|\.)azure-dns\.(?:com|net|org|info)$/i,
    name: "Microsoft Azure DNS",
  },
  { pattern: /(?:^|\.)domaincontrol\.com$/i, name: "GoDaddy" },
  { pattern: /(?:^|\.)registrar-servers\.com$/i, name: "Namecheap" },
  { pattern: /(?:^|\.)ultradns\.(?:com|net|org|co\.uk)$/i, name: "UltraDNS" },
  { pattern: /(?:^|\.)akam\.net$/i, name: "Akamai" },
  { pattern: /(?:^|\.)nsone\.net$/i, name: "NS1" },
  { pattern: /(?:^|\.)digitalocean\.com$/i, name: "DigitalOcean" },
  { pattern: /(?:^|\.)123-reg\.co\.uk$/i, name: "123 Reg" },
  { pattern: /(?:^|\.)fasthosts\.(?:net\.uk|co\.uk)$/i, name: "Fasthosts" },
  { pattern: /(?:^|\.)livedns\.co\.uk$/i, name: "Fasthosts" },
  { pattern: /(?:^|\.)ui-dns\.(?:com|org|de|biz)$/i, name: "IONOS" },
  { pattern: /(?:^|\.)squarespacedns\.com$/i, name: "Squarespace" },
  { pattern: /(?:^|\.)wixdns\.net$/i, name: "Wix" },
  { pattern: /(?:^|\.)dns-parking\.com$/i, name: "Hostinger" },
  { pattern: /(?:^|\.)shopify\.com$/i, name: "Shopify" },
];

function trimTrailingDots(value: string): string {
  let result = value.trim().toLowerCase();
  while (result.endsWith(".")) {
    result = result.slice(0, -1);
  }
  return result;
}

function extractRegistrableDomain(hostname: string): string | null {
  const cleaned = trimTrailingDots(hostname);
  if (!cleaned) return null;
  const parts = cleaned.split(".").filter(Boolean);
  if (parts.length <= 2) return cleaned;
  const lastTwo = parts.slice(-2).join(".");
  if (
    /^(?:co|org|net|gov|ac|ltd|plc|me)\.(?:uk)$/i.test(lastTwo) ||
    /^(?:com|net|org)\.(?:au|nz|br)$/i.test(lastTwo)
  ) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

export function describeDnsProvider(nameservers: string[]): string | null {
  const cleaned = nameservers.map(trimTrailingDots).filter(Boolean);
  if (cleaned.length === 0) return null;

  for (const ns of cleaned) {
    for (const entry of KNOWN_DNS_PROVIDERS) {
      if (entry.pattern.test(ns)) {
        return `DNS appears to be managed by ${entry.name}`;
      }
    }
  }

  const hostDomain = extractRegistrableDomain(cleaned[0]);
  return hostDomain ? `Nameservers are hosted at ${hostDomain}` : null;
}

export function sortRecommendationsBySeverity<T extends { severity: string }>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    const rankA = SEVERITY_ORDER[a.severity.toUpperCase()] ?? 99;
    const rankB = SEVERITY_ORDER[b.severity.toUpperCase()] ?? 99;
    return rankA - rankB;
  });
}

export function sanitizeSpfServiceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.includes("%{")) {
    return "other service";
  }
  return trimmed;
}

function asString(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function asBoolText(val: unknown): string | null {
  if (typeof val === "boolean") {
    return val ? "Yes" : "No";
  }
  return null;
}

function asStringList(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
}

function formatMxRecordEntry(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as { exchange?: unknown; priority?: unknown };
  const host = asString(rec.exchange);
  if (!host) return null;
  return typeof rec.priority === "number"
    ? `${host} (priority ${rec.priority})`
    : host;
}

function buildMxResolutionRow(
  rawHostChecks: unknown,
  unresolvableHosts: unknown,
): LabelledEvidenceRow | null {
  if (!Array.isArray(rawHostChecks) || rawHostChecks.length === 0) return null;
  const checks = rawHostChecks.filter(
    (h): h is { exchange?: unknown; resolves?: unknown } =>
      Boolean(h) && typeof h === "object",
  );
  if (checks.length === 0) return null;

  const resolvedCount = checks.filter((h) => h.resolves === true).length;
  if (resolvedCount === checks.length)
    return { label: "Resolves", value: "Yes" };
  if (resolvedCount === 0) return { label: "Resolves", value: "No" };

  const unresolvableFromList = asStringList(unresolvableHosts);
  const unresolvableFromChecks = checks
    .filter((h) => h.resolves !== true)
    .map((h) => asString(h.exchange))
    .filter((v): v is string => v !== null);
  const badHosts =
    unresolvableFromList.length > 0
      ? unresolvableFromList
      : unresolvableFromChecks;
  return {
    label: "Resolves",
    value:
      badHosts.length > 0 ? `Some don't: ${badHosts.join(", ")}` : "Some don't",
  };
}

function mapMxEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  if (Array.isArray(ev.records) && ev.records.length > 0) {
    const formatted = ev.records
      .map(formatMxRecordEntry)
      .filter((v): v is string => v !== null);
    if (formatted.length > 0) {
      const joined = formatted.join(", ");
      rows.push({
        label: "Mail servers",
        value: joined,
        monospace: true,
        copyValue: joined,
      });
    }
  }

  const resRow = buildMxResolutionRow(ev.hostChecks, ev.unresolvableHosts);
  if (resRow) rows.push(resRow);

  const provider = asString(ev.detectedMailProvider);
  if (provider) rows.push({ label: "Mail provider", value: provider });
  const nullMx = asBoolText(ev.nullMx);
  if (nullMx) rows.push({ label: "Null MX", value: nullMx });
  const implicitMxCandidates = asStringList(ev.implicitMxCandidates);
  if (implicitMxCandidates.length > 0) {
    rows.push({
      label: "Implicit MX candidates",
      value: implicitMxCandidates.join(", "),
      monospace: true,
    });
  }
  const implicitMxNote = asString(ev.implicitMxNote);
  if (implicitMxNote) {
    rows.push({ label: "MX fallback note", value: implicitMxNote });
  }
  const cnameTargets = asStringList(ev.cnameTargets);
  if (cnameTargets.length > 0) {
    rows.push({
      label: "MX names pointing to CNAMEs",
      value: cnameTargets.join(", "),
      monospace: true,
      highlight: "warn",
    });
  }
  const privateMxTargets = asStringList(ev.privateMxTargets);
  if (privateMxTargets.length > 0) {
    rows.push({
      label: "MX names with private addresses",
      value: privateMxTargets.join(", "),
      monospace: true,
      highlight: "warn",
    });
  }
  return rows;
}

function appendSpfSendersRows(
  ev: Record<string, unknown>,
  rows: LabelledEvidenceRow[],
): void {
  const senders = asStringList(ev.detectedSenders).map(sanitizeSpfServiceName);
  if (senders.length === 0) return;

  const uniqueSenders = Array.from(new Set(senders));
  rows.push({
    label: "Services your SPF allows",
    value: uniqueSenders.join(", "),
  });
  if (!uniqueSenders.includes("other service")) return;

  const includes = asStringList(ev.includes);
  if (includes.length > 0) {
    rows.push({
      label: "Included sender domains",
      value: includes.join(", "),
      monospace: true,
    });
  }
}

function formatSpfLookupsValue(
  totalLookupCount: number,
  truncatedAtLimit: unknown,
): string {
  if (truncatedAtLimit !== true) {
    return `Uses ${totalLookupCount} of 10 allowed lookups`;
  }
  return totalLookupCount < 10
    ? `We counted at least ${totalLookupCount} of 10 lookups; we stopped checking early.`
    : `Uses ${totalLookupCount} of 10 allowed lookups (limit reached)`;
}

function mapSpfEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const spfRecords = asStringList(ev.spfRecords);
  if (spfRecords.length > 0) {
    rows.push({
      label: "Record",
      value: spfRecords.join(" | "),
      monospace: true,
      copyValue: spfRecords[0],
    });
  }
  appendSpfSendersRows(ev, rows);
  const managedSenders = Array.from(new Set(asStringList(ev.managedSenders)));
  if (managedSenders.length > 0) {
    rows.push({
      label: "SPF management",
      value: `Managed by ${managedSenders.join(", ")} (the individual senders aren't visible here)`,
    });
  }
  const qualifier = asString(ev.allQualifier);
  if (qualifier) {
    rows.push({
      label: "Ends with",
      value: qualifier.endsWith("all") ? qualifier : `${qualifier}all`,
      monospace: true,
    });
  }
  if (typeof ev.totalLookupCount === "number") {
    rows.push({
      label: "Lookups used",
      value: formatSpfLookupsValue(ev.totalLookupCount, ev.truncatedAtLimit),
    });
  }
  const redirect = asString(ev.redirectTarget);
  if (redirect) {
    rows.push({ label: "Redirect", value: redirect, monospace: true });
  }
  return rows;
}

interface DkimSelectorEvidence {
  selector: string;
  validKey: boolean;
  keyType: string | null;
  keyBits: number | null;
  flags: string | null;
  revoked: boolean;
  keyNote: string | null;
}

function parseDkimSelectors(foundList: unknown[]): DkimSelectorEvidence[] {
  const selectors: DkimSelectorEvidence[] = [];
  for (const item of foundList) {
    if (!item || typeof item !== "object") continue;
    const obj = item as {
      selector?: unknown;
      validKey?: unknown;
      keyType?: unknown;
      keyBits?: unknown;
      flags?: unknown;
      revoked?: unknown;
      keyNote?: unknown;
    };
    selectors.push({
      selector: asString(obj.selector) ?? "",
      validKey: obj.validKey === true,
      keyType: asString(obj.keyType),
      keyBits: typeof obj.keyBits === "number" ? obj.keyBits : null,
      flags: asString(obj.flags),
      revoked: obj.revoked === true,
      keyNote: asString(obj.keyNote),
    });
  }
  return selectors;
}

function appendDkimKeyDetails(
  rows: LabelledEvidenceRow[],
  validSelectors: DkimSelectorEvidence[],
): void {
  for (const item of validSelectors) {
    if (item.keyType) {
      rows.push({ label: "Key type", value: item.keyType, monospace: true });
    }
    if (item.keyBits !== null) {
      rows.push({ label: "Key size", value: `${item.keyBits} bits` });
    }
    if (item.flags) {
      rows.push({ label: "Key flags", value: item.flags, monospace: true });
    }
  }
}

function appendDkimKeyNotes(
  rows: LabelledEvidenceRow[],
  selectors: DkimSelectorEvidence[],
): void {
  for (const item of selectors) {
    if (item.revoked || !item.keyNote || item.keyBits === 1024) continue;
    rows.push({
      label: "Key note",
      value: item.selector ? `${item.selector}: ${item.keyNote}` : item.keyNote,
      highlight: "warn",
    });
  }
}

function appendDkimSelectorSummary(
  rows: LabelledEvidenceRow[],
  selectors: DkimSelectorEvidence[],
  validSelectors: DkimSelectorEvidence[],
): void {
  const revokedSelectors = selectors.filter((item) => item.revoked);
  const foundNames = validSelectors.map((item) =>
    item.keyBits === null
      ? item.selector
      : `${item.selector} - ${item.keyBits}-bit`,
  );
  if (foundNames.length > 0) {
    rows.push({
      label: "Selectors found",
      value: foundNames.join(", "),
      monospace: true,
    });
  }
  if (revokedSelectors.length > 0) {
    rows.push({
      label: "Revoked (empty key)",
      value: revokedSelectors
        .map((item) => item.selector)
        .filter(Boolean)
        .join(", "),
      highlight: "warn",
    });
  }
  if (selectors.length > 0) {
    rows.push({
      label: "Key valid",
      value: validSelectors.length > 0 ? "Yes" : "No",
    });
  }
  if (selectors.some((item) => item.keyBits === 1024)) {
    rows.push({
      label: "Key advisory",
      value: "2048-bit keys are recommended",
      highlight: "warn",
    });
  }
}

function mapDkimEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const foundList = Array.isArray(ev.foundSelectors) ? ev.foundSelectors : [];
  const selectors = parseDkimSelectors(foundList);
  const validSelectors = selectors.filter(
    (item) => item.validKey && !item.revoked,
  );
  const revokedSelectors = selectors.filter((item) => item.revoked);

  if (
    ev.intentionalNoEmailDomain === true &&
    foundList.length > 0 &&
    selectors.length === foundList.length &&
    revokedSelectors.length === selectors.length
  ) {
    return [
      {
        label: "",
        value:
          "This domain publishes empty DKIM keys, which is correct for a domain that sends no email.",
      },
    ];
  }

  const rows: LabelledEvidenceRow[] = [];
  appendDkimKeyDetails(rows, validSelectors);
  appendDkimKeyNotes(rows, selectors);
  appendDkimSelectorSummary(rows, selectors, validSelectors);

  const tried = asStringList(ev.checkedSelectors);
  if (tried.length > 0) {
    rows.push({
      label: "Selectors tried",
      value: tried.join(", "),
      monospace: true,
    });
  }
  return rows;
}

function appendDmarcReportingAuthorisationRows(
  ev: Record<string, unknown>,
  rows: LabelledEvidenceRow[],
): void {
  if (!Array.isArray(ev.reportingAuthorisation)) return;
  for (const item of ev.reportingAuthorisation) {
    if (!item || typeof item !== "object") continue;
    const auth = item as {
      externalDomain?: unknown;
      authorised?: unknown;
      lookupError?: unknown;
      note?: unknown;
    };
    const externalDomain = asString(auth.externalDomain);
    if (!externalDomain) continue;

    let value = asString(auth.note);
    if (value === null) {
      if (auth.authorised === true) {
        value = "Authorised";
      } else if (auth.lookupError === true) {
        value = "Could not be checked";
      } else {
        value = "Not authorised";
      }
    }
    rows.push({
      label: `Report authorisation: ${externalDomain}`,
      value,
      monospace: false,
      highlight: auth.lookupError === true ? "warn" : undefined,
    });
  }
}

function mapDmarcEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const raw = asString(ev.raw);
  if (raw) {
    rows.push({
      label: "Record",
      value: raw,
      monospace: true,
      copyValue: raw,
    });
  }
  const policy = asString(ev.policy);
  if (policy) {
    rows.push({ label: "Policy (p)", value: policy, monospace: true });
  }
  const enforced = asBoolText(ev.enforced);
  if (enforced) {
    rows.push({ label: "Enforced", value: enforced });
  }
  // Item 1: when the policy was found at the registrable (main) domain while
  // scanning a subdomain, say so plainly (RFC 7489 §6.6.3 policy discovery).
  const queriedName = asString(ev.queriedName);
  if (ev.fallbackUsed === true && queriedName) {
    rows.push({
      label: "Policy found at",
      value: queriedName,
      monospace: true,
    });
    if (asString(ev.policySource) === "sp") {
      rows.push({
        label: "Policy used",
        value: "the subdomain policy (sp) from the main domain",
      });
    }
  }
  if (typeof ev.pct === "number") {
    rows.push({
      label: "Percentage of mail (pct)",
      value:
        ev.pct < 100
          ? `${ev.pct}% - the policy is only applied to part of your mail; raise pct to 100`
          : "100% (all failing mail)",
    });
  }
  appendDmarcReportingAuthorisationRows(ev, rows);
  return rows;
}

function appendMtaStsPolicyRows(
  rawPolicy: unknown,
  rows: LabelledEvidenceRow[],
): void {
  if (!rawPolicy || typeof rawPolicy !== "object" || Array.isArray(rawPolicy)) {
    return;
  }
  const policy = rawPolicy as {
    mode?: unknown;
    max_age?: unknown;
    mx?: unknown;
  };
  const mode = asString(policy.mode);
  if (mode) {
    const modeText =
      mode.toLowerCase() === "testing"
        ? "testing (only reports problems and does not block)"
        : mode;
    rows.push({ label: "Policy mode", value: modeText });
  }
  if (typeof policy.max_age === "number") {
    const days = Math.round(policy.max_age / 86_400);
    rows.push({
      label: "Policy lifetime",
      value: `${days} ${days === 1 ? "day" : "days"}`,
    });
  }
  const policyMx = asStringList(policy.mx);
  if (policyMx.length > 0) {
    rows.push({
      label: "Mail servers listed in the policy",
      value: policyMx.join(", "),
      monospace: true,
    });
  }
}

function mapMtaStsEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const dnsTxt = asString(ev.dnsTxt);
  if (dnsTxt !== null || ev.dnsTxt === null) {
    rows.push({
      label: "TXT record found",
      value: dnsTxt ?? "No",
      monospace: Boolean(dnsTxt),
    });
  }
  const fetched = asBoolText(ev.policyFetched);
  if (fetched) rows.push({ label: "Policy fetched", value: fetched });
  appendMtaStsPolicyRows(ev.policy, rows);
  const mismatched = asStringList(ev.mismatchedMxHosts);
  if (mismatched.length > 0) {
    rows.push({
      label: "MX mismatch",
      value: "Your policy lists different mail servers from your real ones.",
      highlight: "warn",
    });
  }
  const contentType = asString(ev.contentType);
  if (contentType) {
    rows.push({ label: "Policy content type", value: contentType });
  }
  return rows;
}

function mapTlsRptEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const record = asString(ev.record);
  if (record) {
    rows.push({
      label: "Reporting record found",
      value: record,
      monospace: true,
    });
  } else if (Array.isArray(ev.records)) {
    rows.push({
      label: "Reporting record found",
      value: ev.records.length > 0 ? "Yes" : "No",
    });
  }
  return rows;
}

function mapDnssecEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const status = asString(ev.status);
  if (status) {
    let labelValue = status;
    if (status === "SECURE") labelValue = "Signed and valid";
    else if (status === "INSECURE") labelValue = "Not signed";
    else if (status === "BOGUS") labelValue = "Signed but broken";
    rows.push({ label: "DNSSEC status", value: labelValue });
  }
  return rows;
}

function mapCaaEvidence(ev: Record<string, unknown>): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  if (Array.isArray(ev.records)) {
    rows.push({
      label: "Records found",
      value: String(ev.records.length),
    });
  }
  const issuers = asStringList(ev.issuers);
  if (issuers.length > 0) {
    const joined = issuers.join(", ");
    rows.push({
      label: "Allowed issuers",
      value: joined,
      monospace: true,
      copyValue: joined,
    });
  }
  if (ev.noIssuance === true) {
    rows.push({
      label: "Certificate issuance",
      value: "No certificate authority is allowed to issue certificates",
    });
  }
  if (ev.iodefOnly === true) {
    rows.push({
      label: "CAA scope",
      value: "iodef reporting only; no certificate issuance restriction",
    });
  }
  const issueWildValues = asStringList(ev.issueWildValues);
  if (issueWildValues.length > 0) {
    rows.push({
      label: "Wildcard issuance",
      value: issueWildValues.join(", "),
      monospace: true,
    });
  }
  const criticalUnknownTags = asStringList(ev.criticalUnknownTags);
  if (criticalUnknownTags.length > 0) {
    rows.push({
      label: "Critical unknown CAA tags",
      value: criticalUnknownTags.join(", "),
      highlight: "warn",
    });
  }
  return rows;
}

function formatBlocklistStatus(status: unknown): {
  text: string;
  highlight?: "error" | "warn";
} {
  if (status === "ABUSE_LISTED") {
    return { text: "Abuse listing", highlight: "error" };
  }
  if (status === "POLICY_LISTED") {
    return { text: "Policy listing (PBL)", highlight: "warn" };
  }
  if (status === "LISTED") {
    return { text: "LISTED", highlight: "error" };
  }
  if (status === "NOT_LISTED") {
    return { text: "Not listed" };
  }
  if (status === "UNAVAILABLE") {
    return {
      text: "Couldn't check (provider unavailable)",
      highlight: "warn",
    };
  }
  return { text: asString(status) ?? "Unknown" };
}

function formatBlocklistTargetSource(source: unknown): string | null {
  if (source === "MX") return "mail server";
  if (source === "SPF") return "sending address in SPF";
  return null;
}

function formatBlocklistTargetDisplay(
  target: string | null,
  source: unknown,
): string | null {
  if (!target) return null;
  const targetSource = formatBlocklistTargetSource(source);
  return targetSource ? `${target} (${targetSource})` : target;
}

function mapBlocklistsEvidence(
  ev: Record<string, unknown>,
): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const providers = asStringList(ev.configuredProviders);
  if (providers.length > 0) {
    rows.push({
      label: "Blocklists checked",
      value: `${providers.length} (${providers.join(", ")})`,
    });
  }

  let firstObservedAt: string | null = null;
  const results = Array.isArray(ev.results) ? ev.results : [];
  for (const r of results) {
    if (!r || typeof r !== "object") continue;
    const obj = r as {
      provider?: unknown;
      target?: unknown;
      source?: unknown;
      status?: unknown;
      observedAt?: unknown;
    };
    firstObservedAt = firstObservedAt ?? asString(obj.observedAt);
    const provider = asString(obj.provider);
    if (!provider) continue;
    const statusInfo = formatBlocklistStatus(obj.status);
    const targetDisplay = formatBlocklistTargetDisplay(
      asString(obj.target),
      obj.source,
    );
    rows.push({
      label: provider,
      value: targetDisplay
        ? `${targetDisplay} — ${statusInfo.text}`
        : statusInfo.text,
      highlight: statusInfo.highlight,
    });
  }

  if (firstObservedAt) {
    rows.push({
      label: "Checked at",
      value: formatUkDateTime(firstObservedAt),
    });
  }

  if (typeof ev.unavailableCount === "number" && ev.unavailableCount > 0) {
    rows.push({
      label: "Lists that were unavailable",
      value: String(ev.unavailableCount),
    });
  }
  const policyNote = asString(ev.policyNote);
  if (policyNote) {
    rows.push({
      label: "Address policy",
      value: policyNote,
      highlight: "warn",
    });
  }

  return rows;
}

const LOOKALIKE_KIND_LABELS: Record<string, string> = {
  TYPO: "typo",
  HOMOGLYPH: "similar-looking character",
  TLD_SWAP: "different ending",
  HYPHEN: "hyphen added",
  KEYWORD: "brand keyword",
};

function mapLookalikeSignalRow(signal: unknown): LabelledEvidenceRow | null {
  if (!signal || typeof signal !== "object") return null;
  const s = signal as {
    candidate?: unknown;
    kind?: unknown;
    hasA?: unknown;
    hasMx?: unknown;
    sharedDnsInfrastructure?: unknown;
    registeredAt?: unknown;
    registrar?: unknown;
  };
  const candidate = asString(s.candidate);
  if (!candidate) return null;

  const rawKind = asString(s.kind);
  const kindDesc = rawKind
    ? (LOOKALIKE_KIND_LABELS[rawKind.toUpperCase()] ?? rawKind)
    : null;
  const facts: string[] = [];
  if (s.hasA === true) facts.push("has a website address");
  if (s.hasMx === true) facts.push("can receive email");
  if (s.sharedDnsInfrastructure === true) {
    facts.push("shares hosting with your domain");
  }
  const registeredAt = asString(s.registeredAt);
  if (registeredAt && !Number.isNaN(Date.parse(registeredAt))) {
    facts.push(
      `registered ${new Date(registeredAt).toISOString().slice(0, 10)}`,
    );
  }
  const registrar = asString(s.registrar);
  if (registrar) {
    facts.push(`registrar: ${registrar}`);
  }

  const details = [kindDesc, ...facts].filter((v): v is string => Boolean(v));
  return {
    label: candidate,
    value: details.length > 0 ? details.join(", ") : "Active in DNS",
    monospace: true,
  };
}

function mapLookalikeEvidence(
  ev: Record<string, unknown>,
): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  if (typeof ev.sampledCount === "number") {
    rows.push({
      label: "Variations we tested",
      value: String(ev.sampledCount),
    });
  }

  if (Array.isArray(ev.activeSignals)) {
    rows.push({
      label: "Similar domains found",
      value: String(ev.activeSignals.length),
    });
    for (const signal of ev.activeSignals.slice(0, 6)) {
      const row = mapLookalikeSignalRow(signal);
      if (row) rows.push(row);
    }
  }

  return rows;
}

function mapSuspectedDanglingRow(item: unknown): LabelledEvidenceRow | null {
  if (!item || typeof item !== "object") return null;
  const d = item as {
    subdomain?: unknown;
    cnameTarget?: unknown;
    serviceHint?: unknown;
  };
  const sub = asString(d.subdomain);
  const target = asString(d.cnameTarget);
  if (!sub || !target) return null;
  const hint = asString(d.serviceHint);
  return {
    label: sub,
    value: hint ? `${target} (${hint})` : target,
    monospace: true,
  };
}

function mapForgottenServicesEvidence(
  ev: Record<string, unknown>,
): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const discovered = asStringList(ev.discoveredSubdomains);
  const checkedCount =
    typeof ev.checkedCount === "number" ? ev.checkedCount : null;
  const subs = asStringList(ev.checkedSubdomains);

  if (checkedCount !== null || Array.isArray(ev.discoveredSubdomains)) {
    if (checkedCount !== null) {
      rows.push({
        label: "Subdomains checked",
        value: `${checkedCount} subdomains`,
      });
    }
    rows.push({
      label: "Real subdomains found",
      value: discovered.length > 0 ? discovered.join(", ") : "None found",
      monospace: discovered.length > 0,
    });
  } else if (subs.length > 0) {
    rows.push({
      label: "Subdomains checked",
      value: subs.join(", "),
      monospace: true,
    });
  }

  if (Array.isArray(ev.suspectedDangling)) {
    rows.push({
      label: "Suspected problems",
      value:
        ev.suspectedDangling.length === 0
          ? "None"
          : String(ev.suspectedDangling.length),
    });
    for (const item of ev.suspectedDangling.slice(0, 6)) {
      const row = mapSuspectedDanglingRow(item);
      if (row) rows.push(row);
    }
  }
  return rows;
}

function mapDomainExpiryEvidence(
  ev: Record<string, unknown>,
): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const source = asString(ev.source);
  if (source) {
    rows.push({
      label: "Expiry source",
      value:
        source === "rdap.org fallback"
          ? "rdap.org fallback (used because the registry lookup was unavailable)"
          : "Registry RDAP",
    });
  }
  const expiresOn = asString(ev.expiresAt ?? ev.expiryDate);
  if (expiresOn) {
    rows.push({
      label: "Expires on",
      value: formatUkDate(expiresOn),
    });
  }
  if (typeof ev.daysRemaining === "number") {
    rows.push({ label: "Days remaining", value: String(ev.daysRemaining) });
  }
  const registrar = asString(ev.registrar);
  if (registrar) rows.push({ label: "Registrar", value: registrar });
  const observedAt = asString(ev.observedAt);
  if (observedAt) {
    rows.push({ label: "Checked at", value: formatUkDateTime(observedAt) });
  }
  return rows;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function describeProbeStatus(status: unknown): string {
  switch (status) {
    case "PASS":
      return "Pass";
    case "WARNING":
      return "Needs attention";
    case "FAIL":
      return "Fail";
    case "SKIPPED":
      return "Skipped (not a failure)";
    case "NOT_ASSESSED":
      return "Not assessed";
    default:
      return "Unknown";
  }
}

function mapTlsCertificateEvidence(
  ev: Record<string, unknown>,
): LabelledEvidenceRow[] {
  const rows: LabelledEvidenceRow[] = [];
  const website = asRecord(ev.website);
  const cert = asRecord(website?.certificate);
  const redirect = asRecord(website?.httpToHttpsRedirect);
  const hsts = asRecord(website?.hsts);
  const mail = asRecord(ev.mailServers);

  const host = asString(website?.host);
  if (host) rows.push({ label: "Website host checked", value: host });
  if (cert) {
    rows.push({
      label: "Website certificate",
      value: `${describeProbeStatus(cert.status)} - ${asString(cert.detail) ?? ""}`.trim(),
      highlight:
        cert.status === "FAIL" ? "error" : cert.status === "WARNING" ? "warn" : undefined,
    });
    const issuer = asString(cert.issuer);
    if (issuer) rows.push({ label: "Issued by", value: issuer });
    const validTo = asString(cert.validTo);
    if (validTo) rows.push({ label: "Certificate expires", value: formatUkDate(validTo) });
    if (typeof cert.daysRemaining === "number") {
      rows.push({ label: "Days remaining", value: String(cert.daysRemaining) });
    }
    const protocol = asString(cert.tlsVersion);
    if (protocol) rows.push({ label: "Website TLS version", value: protocol });
  }
  if (redirect) {
    rows.push({
      label: "HTTP to HTTPS redirect",
      value: `${describeProbeStatus(redirect.status)} - ${asString(redirect.detail) ?? ""}`.trim(),
      highlight: redirect.status === "WARNING" ? "warn" : undefined,
    });
  }
  if (hsts) {
    rows.push({
      label: "HSTS (Strict-Transport-Security)",
      value: `${describeProbeStatus(hsts.status)} - ${asString(hsts.detail) ?? ""}`.trim(),
      highlight: hsts.status === "WARNING" ? "warn" : undefined,
    });
    const header = asString(hsts.header);
    if (header) rows.push({ label: "HSTS header", value: header, monospace: true });
  }
  if (mail) {
    const mailHostList = Array.isArray(mail.hosts) ? mail.hosts : [];
    const mailSkipped = mailHostList.filter(
      (item) => asRecord(item)?.status === "SKIPPED",
    ).length;
    const mailLabel =
      mail.overall === "PASS" && mailSkipped > 0
        ? `Pass (partial: ${mailHostList.length - mailSkipped} of ${mailHostList.length} assessed)`
        : describeProbeStatus(mail.overall);
    rows.push({
      label: "Mail-server TLS (port 25)",
      value: `${mailLabel} - ${asString(mail.note) ?? ""}`.trim(),
      highlight:
        mail.overall === "FAIL" ? "error" : mail.overall === "WARNING" ? "warn" : undefined,
    });
    const hosts = Array.isArray(mail.hosts) ? mail.hosts : [];
    for (const item of hosts) {
      const h = asRecord(item);
      const name = asString(h?.host);
      if (!h || !name) continue;
      const parts = [describeProbeStatus(h.status)];
      if (h.status === "SKIPPED") {
        const reason = asString(h.skippedReason);
        if (reason) parts.push(reason);
      } else {
        if (h.startTlsOffered === true) parts.push("STARTTLS offered");
        if (h.startTlsOffered === false) parts.push("STARTTLS not offered");
        const version = asString(h.tlsVersion);
        if (version) parts.push(`negotiated ${version}`);
        const c = asRecord(h.certificate);
        if (c?.trusted === true) parts.push("certificate trusted");
        if (c?.trusted === false) parts.push("certificate not publicly trusted");
        if (typeof c?.daysRemaining === "number") {
          parts.push(`certificate valid ${c.daysRemaining} more day(s)`);
        }
      }
      rows.push({
        label: `Mail server ${name}`,
        value: parts.join("; "),
        highlight:
          h.status === "FAIL" ? "error" : h.status === "WARNING" ? "warn" : undefined,
      });
    }
  }
  const skippedParts = Array.isArray(ev.skippedParts)
    ? ev.skippedParts.filter((p): p is string => typeof p === "string")
    : [];
  if (skippedParts.length > 0) {
    rows.push({
      label: "Not assessed",
      value: skippedParts.join("; "),
      highlight: "warn",
    });
  }
  return rows;
}

const CHECK_EVIDENCE_MAPPERS: Record<
  string,
  (ev: Record<string, unknown>) => LabelledEvidenceRow[]
> = {
  MX: mapMxEvidence,
  SPF: mapSpfEvidence,
  DKIM: mapDkimEvidence,
  DMARC: mapDmarcEvidence,
  MTA_STS: mapMtaStsEvidence,
  TLS_RPT: mapTlsRptEvidence,
  DNSSEC: mapDnssecEvidence,
  CAA: mapCaaEvidence,
  BLOCKLISTS: mapBlocklistsEvidence,
  LOOKALIKE_DOMAINS: mapLookalikeEvidence,
  FORGOTTEN_SERVICES: mapForgottenServicesEvidence,
  DOMAIN_EXPIRY: mapDomainExpiryEvidence,
  TLS_CERTIFICATE: mapTlsCertificateEvidence,
};

export function mapCheckEvidence(
  checkType: string,
  evidence: Record<string, unknown> | null,
): LabelledEvidenceRow[] | null {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    return null;
  }
  const mapper = CHECK_EVIDENCE_MAPPERS[checkType];
  if (!mapper) {
    return null;
  }
  try {
    const rows = mapper(evidence);
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

export interface PlainEnglishSummary {
  tone: "pass" | "warn" | "error" | "info";
  headline: string;
  detail: string;
}

export function buildPlainEnglishSummary(input: {
  domain: string;
  isIntentionalNoEmailDomain: boolean;
  dkimUnassessed: boolean;
  mainRecommendations: Array<{ severity: string }>;
}): PlainEnglishSummary {
  if (input.isIntentionalNoEmailDomain) {
    return {
      tone: "info",
      headline: "This domain is set up not to send or receive email.",
      detail:
        "A Null MX record tells mail servers not to accept email for this domain.",
    };
  }

  const urgentCount = input.mainRecommendations.filter(
    (r) => r.severity === "CRITICAL" || r.severity === "HIGH",
  ).length;
  const totalCount = input.mainRecommendations.length;

  if (totalCount === 0) {
    return {
      tone: "pass",
      headline: `Email for ${input.domain} is well protected. Nothing urgent to fix.`,
      detail: input.dkimUnassessed
        ? `Core email protections for ${input.domain} look strong. DKIM could not be checked automatically without a selector or test email.`
        : `Email delivery and anti-spoofing checks for ${input.domain} are in good shape.`,
    };
  }

  if (urgentCount > 0) {
    return {
      tone: "error",
      headline:
        urgentCount === 1
          ? "1 urgent thing to fix first"
          : `${urgentCount} urgent things to fix first`,
      detail: `Fixing high-priority issues helps stop scammers impersonating ${input.domain} and keeps customer emails out of spam.`,
    };
  }

  const improvementText =
    totalCount === 1 ? "1 improvement" : `${totalCount} improvements`;
  return {
    tone: "warn",
    headline:
      totalCount === 1
        ? "1 thing worth tightening up"
        : `${totalCount} things worth tightening up`,
    detail: `Email sending and receiving for ${input.domain} works, with ${improvementText} listed in Top fixes below.`,
  };
}

export interface SpoofRiskExample {
  fromAddress: string;
  subject: string;
  body: string;
  reason: string;
}

export function getSpoofRiskExample(
  domain: string,
  checks: Array<{
    checkType: string;
    status: string;
    evidenceSummary: Record<string, unknown> | null;
  }>,
  isIntentionalNoEmailDomain: boolean,
): SpoofRiskExample | null {
  if (isIntentionalNoEmailDomain) return null;

  const dmarc = checks.find((c) => c.checkType === "DMARC");
  const spf = checks.find((c) => c.checkType === "SPF");

  const dmarcTags =
    dmarc?.evidenceSummary?.tags &&
    typeof dmarc.evidenceSummary.tags === "object"
      ? (dmarc.evidenceSummary.tags as Record<string, unknown>)
      : null;
  const dmarcPolicy =
    typeof dmarcTags?.p === "string" ? dmarcTags.p.toLowerCase() : null;

  let reason: string | null = null;
  if (dmarc?.status === "FAIL") {
    reason = `Because ${domain} has no active DMARC policy, receiving inboxes don't know to block fake emails using your domain name.`;
  } else if (isWarningStatus(dmarc?.status) && dmarcPolicy === "none") {
    reason = `Because ${domain}'s DMARC policy is set to monitoring only (p=none), fake emails using your domain can still land in customer inboxes.`;
  } else if (spf?.status === "FAIL") {
    reason = `Because ${domain}'s SPF check failed, attackers can more easily forge emails pretending to come from your domain.`;
  }

  if (!reason) return null;

  return {
    fromAddress: `orders@${domain}`,
    subject: "Urgent: Updated bank details for your order",
    body: "Hi, our payment account has changed. Please transfer £420.00 to our new sort code before 5pm today so we can dispatch your order.",
    reason,
  };
}

export const DNS_HOST_STEPS: Record<string, string> = {
  GoDaddy:
    "Log in to GoDaddy → My Products → Domain → Manage DNS → DNS Records → click Add New Record. Set Type, Name/Host, Value, and TTL (1 Hour / 3600s), then Save.",
  Cloudflare:
    "Log in to Cloudflare → select your domain → DNS → Records → click Add record. Choose Type, enter Name and Content/Value, set TTL to Auto, and click Save (keep DNS-only / grey cloud for TXT/MX).",
  "123 Reg":
    "Log in to 123 Reg → Control Panel → Manage Domain → Manage DNS → Advanced DNS → Add New Entry. Enter Hostname, Type, Destination/Value, and TTL, then Update DNS.",
  Namecheap:
    "Log in to Namecheap → Domain List → Manage → Advanced DNS → Host Records → Add New Record. Choose Type, enter Host and Value, set TTL to Automatic, and click the green checkmark.",
  "Amazon Route 53":
    "Open AWS Route 53 → Hosted zones → select your domain → click Create record. Enter Record name, select Record type, paste Value (wrap TXT values in quotes if needed), set TTL (300s), and click Create records.",
  Squarespace:
    "Log in to Squarespace → Domains → select your domain → DNS → Custom Records → click Add record. Enter Host, Type, Priority (if MX), Data/Value, and Save.",
  Wix:
    "Log in to Wix → Account Settings → Domains → click the three-dot menu next to your domain → Manage DNS Records → click + Add Record under the matching record type, fill Host Name, Value, and TTL, then Save.",
  Hostinger:
    "Log in to Hostinger hPanel → Domains → select your domain → DNS / Nameservers → Manage DNS records. Select Type, enter Name, TXT/Target Value, and TTL (3600), then click Add Record.",
  Fasthosts:
    "Log in to Fasthosts → Domains → select your domain → Configure Advanced DNS → Add Record. Enter Hostname, Type, Value/Target, and TTL, then Save.",
  Shopify:
    "Log in to Shopify Admin → Settings → Domains → select your Shopify-managed domain → Domain settings → Edit DNS settings → Add custom record. Choose Type, enter Name and Value, and Confirm.",
  IONOS:
    "Log in to IONOS → Domains & SSL → select your domain → DNS → click Add Record. Select the record Type, enter Host Name and Value, set TTL (1 Hour), and click Save.",
  CSC: "Log in to your CSC DomainManager portal → open DNS Zone for this domain → Add Record (or request the update through your CSC administrator).",
  "Google Cloud DNS":
    "Open Google Cloud Console → Network Services → Cloud DNS → select your zone → click Add standard. Set DNS name, Resource record type, TTL, and Data, then Create.",
  "Microsoft Azure DNS":
    "Open Azure Portal → DNS zones → select your domain → click + Record set. Enter Name, Type, TTL, and Value, then click OK.",
};

export const SELECTABLE_DNS_PROVIDERS = [
  "GoDaddy",
  "Cloudflare",
  "123 Reg",
  "Namecheap",
  "Amazon Route 53",
  "Squarespace",
  "Wix",
  "Hostinger",
  "Fasthosts",
  "Shopify",
  "IONOS",
  "CSC",
  "Google Cloud DNS",
  "Microsoft Azure DNS",
  "UltraDNS",
  "Akamai",
  "NS1",
  "DigitalOcean",
] as const;

export function getDnsHostInstructionsForProvider(provider: string): {
  provider: string;
  steps: string;
} {
  return {
    provider,
    steps:
      DNS_HOST_STEPS[provider] ??
      `Log in to ${provider} → open DNS records for this domain → add the record below (Type, Host/Name, Value, TTL).`,
  };
}

export function getDnsHostInstructions(nameservers: string[]): {
  provider: string | null;
  steps: string;
} {
  const cleaned = nameservers.map(trimTrailingDots).filter(Boolean);

  for (const ns of cleaned) {
    for (const entry of KNOWN_DNS_PROVIDERS) {
      if (entry.pattern.test(ns)) {
        return {
          provider: entry.name,
          steps:
            DNS_HOST_STEPS[entry.name] ??
            `Log in to ${entry.name} → open DNS records for this domain → add the record below.`,
        };
      }
    }
  }

  const hostDomain = cleaned[0] ? extractRegistrableDomain(cleaned[0]) : null;
  return {
    provider: hostDomain,
    steps: hostDomain
      ? `Log in to your DNS host (${hostDomain}) → open DNS settings for this domain → add the record below.`
      : "Log in to your domain registrar or DNS host → open DNS settings → add the record below.",
  };
}

export interface SuggestedDnsRecord {
  recordType: string;
  host: string;
  currentValue?: string | null;
  value: string;
  ttl?: string;
}

function suggestDmarcRecord(
  check: {
    status: string;
    observedValue?: string | null;
    evidenceSummary: Record<string, unknown> | null;
  },
): SuggestedDnsRecord | null {
  const tags =
    check.evidenceSummary?.tags &&
    typeof check.evidenceSummary.tags === "object"
      ? (check.evidenceSummary.tags as Record<string, unknown>)
      : null;
  const dmarcRecords = asStringList(check.evidenceSummary?.dmarcRecords);
  const currentRaw =
    dmarcRecords[0] ??
    (typeof check.observedValue === "string" && check.observedValue.trim()
      ? check.observedValue.trim()
      : null);
  const policy = typeof tags?.p === "string" ? tags.p.toLowerCase() : null;
  if (check.status === "FAIL" || !policy) {
    // Keep any reporting/alignment settings that are already valid.
    const kept = ["rua", "ruf", "sp", "pct", "adkim", "aspf", "fo"]
      .filter((key) => typeof tags?.[key] === "string" && String(tags[key]).trim())
      .map((key) => `${key}=${String(tags?.[key]).trim()}`);
    return {
      recordType: "TXT",
      host: "_dmarc",
      currentValue: currentRaw,
      value: ["v=DMARC1", "p=none", ...kept].join("; "),
      ttl: "3600 (1 hour)",
    };
  }
  const pct = typeof tags?.pct === "string" ? Number(tags.pct.trim()) : null;
  if ((policy === "quarantine" || policy === "reject") && pct !== null && pct < 100) {
    // Enforcing policy that only applies to part of the mail: raise to 100.
    const raised = currentRaw
      ? currentRaw.replace(/\bpct\s*=\s*\d+/i, "pct=100")
      : `v=DMARC1; p=${policy}; pct=100`;
    return {
      recordType: "TXT",
      host: "_dmarc",
      currentValue: currentRaw,
      value: raised,
      ttl: "3600 (1 hour)",
    };
  }
  if (policy === "none") {
    const upgraded = currentRaw
      ? currentRaw.replace(/\bp\s*=\s*none\b/i, "p=quarantine")
      : "v=DMARC1; p=quarantine";
    return {
      recordType: "TXT",
      host: "_dmarc",
      currentValue: currentRaw,
      value: upgraded,
      ttl: "3600 (1 hour)",
    };
  }
  return null;
}

/**
 * Merges several v=spf1 records into one without dropping any authorised
 * sender. Mechanisms are kept in their original order, duplicates removed.
 * The final qualifier is -all only if every source record used -all;
 * +all/?all/missing are never carried over.
 */
export function mergeSpfRecords(records: string[]): string {
  const mechanisms: string[] = [];
  let allStrict = true;
  for (const record of records) {
    const tokens = record.trim().split(/\s+/).slice(1);
    let sawAll = false;
    for (const token of tokens) {
      if (/^[+\-~?]?all$/i.test(token)) {
        sawAll = true;
        if (token.toLowerCase() !== "-all") allStrict = false;
        continue;
      }
      if (!mechanisms.includes(token)) mechanisms.push(token);
    }
    if (!sawAll) allStrict = false;
  }
  return ["v=spf1", ...mechanisms, allStrict ? "-all" : "~all"].join(" ");
}

function suggestSpfRecord(
  evidenceSummary: Record<string, unknown> | null,
): SuggestedDnsRecord | null {
  const spfRecords = asStringList(evidenceSummary?.spfRecords);
  if (spfRecords.length === 0) {
    return null;
  }
  const currentValue = spfRecords.join("  |  ");
  let proposed: string;
  if (spfRecords.length > 1) {
    // A domain may publish only one SPF record: merge, never delete one.
    proposed = mergeSpfRecords(spfRecords);
  } else if (/\s[+?~-]?all\s*$/i.test(spfRecords[0])) {
    proposed = spfRecords[0].replace(/\s(?:[+?]?all)\s*$/i, " ~all");
  } else {
    proposed = `${spfRecords[0].trim()} ~all`;
  }
  if (proposed === spfRecords[0]) {
    return null;
  }
  return {
    recordType: "TXT",
    host: "@",
    currentValue,
    value: proposed,
    ttl: "3600 (1 hour)",
  };
}

const CA_IDENTIFIERS: ReadonlyArray<{ match: RegExp; identifier: string }> = [
  { match: /let'?s\s*encrypt|letsencrypt/i, identifier: "letsencrypt.org" },
  { match: /digicert/i, identifier: "digicert.com" },
  { match: /sectigo|comodo|zerossl/i, identifier: "sectigo.com" },
  { match: /globalsign/i, identifier: "globalsign.com" },
  { match: /google\s*trust/i, identifier: "pki.goog" },
  { match: /amazon/i, identifier: "amazon.com" },
  { match: /go\s*daddy/i, identifier: "godaddy.com" },
];

/**
 * CAA is only suggested when the site's own certificate names a CA we can
 * identify; guessing an issuer could block the owner's real issuance.
 */
function suggestCaaRecord(
  checks: Array<{ checkType: string; evidenceSummary: Record<string, unknown> | null }>,
  domain: string,
): SuggestedDnsRecord | null {
  const website = checks.find((c) => c.checkType === "TLS_CERTIFICATE")?.evidenceSummary
    ?.website as { certificate?: { issuer?: unknown } } | undefined;
  const issuer = website?.certificate?.issuer;
  if (typeof issuer !== "string") return null;
  const identifier = CA_IDENTIFIERS.find((ca) => ca.match.test(issuer))?.identifier;
  if (!identifier) return null;
  return {
    recordType: "CAA",
    host: domain,
    currentValue: null,
    value: `0 issue "${identifier}"`,
    ttl: "3600 (1 hour)",
  };
}

/** MX is only suggested when SPF shows exactly one hosted-mail provider with a domain-derivable target. */
function suggestMxRecord(
  checks: Array<{ checkType: string; evidenceSummary: Record<string, unknown> | null }>,
  domain: string,
): SuggestedDnsRecord | null {
  const raw = checks.find((c) => c.checkType === "SPF")?.evidenceSummary?.detectedSenders;
  const senders = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  const options: string[] = [];
  if (senders.includes("Google Workspace")) options.push("1 smtp.google.com.");
  if (senders.includes("Microsoft 365")) {
    options.push(`0 ${domain.replaceAll(".", "-")}.mail.protection.outlook.com.`);
  }
  if (options.length !== 1) return null;
  return {
    recordType: "MX",
    host: "@",
    currentValue: null,
    value: options[0],
    ttl: "3600 (1 hour)",
  };
}

export function getSuggestedDnsRecord(
  affectedCheck: string,
  checks: Array<{
    checkType: string;
    status: string;
    observedValue?: string | null;
    evidenceSummary: Record<string, unknown> | null;
  }>,
  domain?: string | null,
): SuggestedDnsRecord | null {
  const check = checks.find((c) => c.checkType === affectedCheck);
  if (!check) return null;

  if (affectedCheck === "DMARC") return suggestDmarcRecord(check);
  if (affectedCheck === "SPF") return suggestSpfRecord(check.evidenceSummary);
  if (check.status === "PASS") return null;
  if (affectedCheck === "TLS_RPT" && domain) {
    return {
      recordType: "TXT",
      host: "_smtp._tls",
      currentValue: check.observedValue ?? null,
      value: `v=TLSRPTv1; rua=mailto:tls-reports@${domain}`,
      ttl: "3600 (1 hour)",
    };
  }
  if (affectedCheck === "CAA" && domain) return suggestCaaRecord(checks, domain);
  if (affectedCheck === "MX" && domain) return suggestMxRecord(checks, domain);
  if (affectedCheck === "MTA_STS") {
    // The id must change whenever the policy file changes: use the UTC time.
    const id = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    return {
      recordType: "TXT",
      host: "_mta-sts",
      currentValue: check.observedValue ?? null,
      value: `v=STSv1; id=${id}`,
      ttl: "3600 (1 hour)",
    };
  }

  return null;
}
