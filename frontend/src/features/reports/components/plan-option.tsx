import type { ReactNode } from 'react';

/** One plan card, shared by the signed-in panel and the signed-out summary. */
export function PlanOption({
  icon,
  name,
  price,
  priceNote,
  points,
  footer,
  tone,
  badge,
}: Readonly<{
  icon: ReactNode;
  name: string;
  price: string;
  priceNote: string;
  points: readonly string[];
  footer?: ReactNode;
  tone: 'free' | 'paid' | 'recommended';
  badge?: string;
}>) {
  const toneClass = {
    free: 'border-pass/30 bg-pass-container/30',
    paid: 'border-outline-subtle bg-surface',
    recommended: 'border-primary/50 bg-surface ring-1 ring-primary/30',
  }[tone];
  return (
    <section aria-label={name} className={`flex flex-col rounded-lg border p-4 ${toneClass}`}>
      <div className="flex items-center justify-between gap-2 text-primary">
        {icon}
        {badge && (
          <span className="rounded-full bg-primary-container px-2 py-0.5 text-caption font-semibold text-on-primary-container">
            {badge}
          </span>
        )}
      </div>
      <h3 className="mt-2 text-body font-semibold text-on-surface">{name}</h3>
      <p className="mt-0.5 text-body-sm text-on-surface">
        <span className="font-bold">{price}</span> <span className="text-on-surface-muted">{priceNote}</span>
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
        {points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      {footer && <div className="mt-auto pt-4">{footer}</div>}
    </section>
  );
}
