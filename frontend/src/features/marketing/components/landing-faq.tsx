"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: "faq-1",
    question: "Will scanning change my DNS or affect live email?",
    answer:
      "No. A scan is read-only. We read your public DNS records and registry (RDAP) data, ask public blocklists about your mail servers, request your website home page once over HTTP and once over HTTPS, and briefly connect to your mail servers to see whether they offer encryption. We never send an email, never change your DNS and never read your messages. If your network blocks that mail-server connection, the result is shown as Skipped, not as a failure.",
  },
  {
    id: "faq-2",
    question: "Do I need an account to run a check?",
    answer:
      "No. Public scans work instantly without signing in. You only need a free workspace account to save scan history, save domains, use the Fix Wizard, email fixes to a developer and create shareable report links.",
  },
  {
    id: "faq-3",
    question: "Why does DKIM sometimes say it couldn't check automatically?",
    answer:
      "Public DNS cannot list every DKIM selector on a domain, and each email platform picks its own selector name. If we do not find one of the common names, we say so instead of guessing. Enter your selector (your email platform shows it in its domain authentication settings) in the DKIM selector box on the report to test it directly.",
  },
  {
    id: "faq-4",
    question: "How do I fix issues if I'm not technical?",
    answer:
      "Every finding includes the exact DNS record to add or change, with its type, host, current value and new value, plus step-by-step instructions for your detected DNS host such as Cloudflare, GoDaddy, 123 Reg or Namecheap. You can also email all the fixes to your developer from the Fix Wizard.",
  },
  {
    id: "faq-5",
    question: "What are SPF, DKIM and DMARC?",
    answer:
      "They are three DNS-based checks that prove email really comes from you. SPF lists the servers allowed to send for your domain. DKIM adds a signature to each message that receivers verify with a public key in your DNS. DMARC tells receivers what to do when SPF and DKIM do not match your From address (nothing, quarantine or reject) and where to send reports. Gmail, Yahoo and Microsoft expect all three from senders.",
  },
  {
    id: "faq-6",
    question: "How is my score calculated?",
    answer:
      "Each check that we could actually assess earns points according to its weight, and checks marked Not assessed or Skipped are left out rather than counted as a pass or a fail. Serious problems, such as no DMARC policy or an expired certificate, cap the grade so they cannot be hidden by other passes. The full weights and caps are on the How scoring works page.",
  },
  {
    id: "faq-7",
    question: 'What does "Skipped" or "Not assessed" mean?',
    answer:
      "It means we could not run that check from our network, for example because port 25 to your mail server is blocked, a website does not exist, or a registry did not answer. We never mark such a check as passed, and we do not count it against you. Run the scan again later or use Check again on the item.",
  },
  {
    id: "faq-8",
    question: "What does the blocklist check tell me?",
    answer:
      'We ask well-known IP and domain blocklists whether your mail servers or domain are listed. "Not listed" means the list answered and you are not on it. If a list refused the query, rate-limited us or did not answer, it is shown as Unknown, never as clean, and it is excluded from your score. If you are listed, fix the cause (for example a compromised account) before requesting removal.',
  },
  {
    id: "faq-9",
    question: "I changed my DNS. How long until it shows up?",
    answer:
      "Most changes are visible within minutes, but a record can be cached for as long as its TTL (often one hour) and some providers take up to 24 to 48 hours. Use Check again next to a fix: it re-tests only that item and tells you Fixed or Not yet, together with how your score changed compared with the previous scan.",
  },
  {
    id: "faq-10",
    question: "Can I share a report with someone?",
    answer:
      "Yes. Signed-in users can create a read-only link to a saved report that works for up to 30 days. Anyone with the link can view that one report without an account, so share it only with people you trust. You can revoke all links for a report at any time, and reports saved to your workspace stay available to you without a link.",
  },
  {
    id: "faq-11",
    question: "How long do you keep my scan results?",
    answer:
      "Anonymous public scan results are deleted automatically after 72 hours. Scans you save to your workspace are kept until you delete them. We store check results, not the content of your email.",
  },
  {
    id: "faq-12",
    question:
      "Can Sendora check one-click unsubscribe and spam complaint rate?",
    answer:
      'No, and we say so in the report. Both live in your email platform rather than in public DNS, so they are marked "Check in your email platform". Confirm that your marketing emails include one-click unsubscribe headers, and watch your complaint rate in Google Postmaster Tools and Yahoo Sender Hub (keep it under 0.3%, ideally under 0.1%).',
  },
  {
    id: "faq-13",
    question:
      "Can you generate SPF, DMARC, MTA-STS and TLS-RPT records for me?",
    answer:
      "Yes. The free record generators build a ready-to-copy value for each of them, count the DNS lookups in your SPF record including nested includes against the limit of 10, and explain where to publish each record. Generators only produce text; you publish it with your DNS host.",
  },
];

/** Buyer-critical questions come first; the rest are behind "Show more". */
const INITIAL_FAQ_COUNT = 7;

export function LandingFaq() {
  const [openId, setOpenId] = useState<string | null>("faq-1");
  const [showAll, setShowAll] = useState(false);
  const items = showAll ? FAQ_ITEMS : FAQ_ITEMS.slice(0, INITIAL_FAQ_COUNT);

  return (
    <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
      {items.map((item) => {
        const isOpen = openId === item.id;
        return (
          <div key={item.id}>
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={item.id}
              onClick={() => setOpenId(isOpen ? null : item.id)}
              className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-subtle"
            >
              <span className="text-body font-semibold text-on-surface">
                {item.question}
              </span>
              {isOpen ? (
                <ChevronUp
                  className="h-5 w-5 shrink-0 text-on-surface-muted"
                  aria-hidden="true"
                />
              ) : (
                <ChevronDown
                  className="h-5 w-5 shrink-0 text-on-surface-muted"
                  aria-hidden="true"
                />
              )}
            </button>
            {isOpen && (
              <div
                id={item.id}
                className="px-6 pb-5 text-body leading-[22px] text-on-surface-subtle"
              >
                {item.answer}
              </div>
            )}
          </div>
        );
      })}
      {FAQ_ITEMS.length > INITIAL_FAQ_COUNT && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="flex min-h-[44px] w-full cursor-pointer items-center justify-center px-6 py-3 text-body-sm font-semibold text-primary hover:bg-surface-subtle"
        >
          {showAll
            ? "Show fewer questions"
            : `Show ${FAQ_ITEMS.length - INITIAL_FAQ_COUNT} more questions`}
        </button>
      )}
    </div>
  );
}
