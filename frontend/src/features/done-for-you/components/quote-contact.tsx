/**
 * Manual quotation contact for Done for You orders with more than two sending
 * platforms. Quotes are handled by a person, so this is only a mailto link.
 * It reuses the existing configured business contact address and renders no
 * link when none is configured, so an address is never invented.
 */
export function getQuoteContactEmail(): string | null {
  return process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim() || null;
}

export function QuoteContactLink({ className }: { className?: string }) {
  const email = getQuoteContactEmail();
  if (!email) {
    return (
      <span className={className}>
        Contact our team through the support channel in your account.
      </span>
    );
  }
  const subject = encodeURIComponent(
    "Done for You quote: more than 2 sending platforms",
  );
  return (
    <a
      href={`mailto:${email}?subject=${subject}`}
      className={
        className ??
        "font-medium text-primary underline underline-offset-2 hover:no-underline"
      }
    >
      Email {email} for a quote
    </a>
  );
}
