import type { ReactNode } from 'react';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';

/** Last substantive change to the legal copy. Update when the text changes. */
export const LEGAL_LAST_UPDATED = '12 December 2026';

/**
 * Operator identity is deployment-specific, so it comes from the environment
 * instead of being hardcoded. Nothing is rendered when it is not configured.
 */
function getOperator() {
  const name = process.env.NEXT_PUBLIC_LEGAL_ENTITY_NAME?.trim();
  const email = process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim();
  return { name: name || null, email: email || null };
}

export function LegalSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-h2 font-semibold leading-[28px] text-on-surface">
        {title}
      </h2>
      <div className="flex flex-col gap-3 text-body leading-[24px] text-on-surface-subtle">
        {children}
      </div>
    </section>
  );
}

export function LegalPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: ReactNode;
}) {
  const operator = getOperator();
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-on-surface">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 py-10 sm:py-14">
        <article className="mx-auto flex max-w-3xl flex-col gap-8 px-4 sm:px-6">
          <header className="flex flex-col gap-3">
            <h1 className="text-balance font-display text-[32px] font-bold leading-[40px] tracking-[-0.25px] sm:text-[40px] sm:leading-[48px]">
              {title}
            </h1>
            <p className="text-h3 leading-[26px] text-on-surface-subtle">
              {intro}
            </p>
            <p className="text-body-sm text-on-surface-muted">
              Last updated {LEGAL_LAST_UPDATED}
            </p>
          </header>

          {children}

          {operator.name || operator.email ? (
            <LegalSection title="Who to contact">
              <p>
                {operator.name ? <strong>{operator.name}</strong> : null}
                {operator.name && operator.email ? ' — ' : null}
                {operator.email ? (
                  <a
                    className="text-primary underline"
                    href={`mailto:${operator.email}`}
                  >
                    {operator.email}
                  </a>
                ) : null}
              </p>
            </LegalSection>
          ) : null}
        </article>
      </main>
      <PublicFooter />
    </div>
  );
}
