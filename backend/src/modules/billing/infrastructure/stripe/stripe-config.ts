/**
 * Stripe configuration resolver (Stripe is the ONLY payment provider).
 *
 * Two credential sets exist side by side: STRIPE_TEST_* and STRIPE_LIVE_*. STRIPE_MODE selects one
 * (default "test"). The unselected set is never read, and a selected set is never completed from
 * the other one: there is no silent fallback between modes. Live mode additionally requires an
 * explicit STRIPE_LIVE_ENABLED=true, which must only be set after the owner's separate approval.
 *
 * Pure and framework-free so env validation (fail at startup) and the Nest module share one rule set.
 */
export type StripeMode = 'test' | 'live';

export const STRIPE_CONFIG = Symbol('STRIPE_CONFIG');

export interface StripeConfig {
  mode: StripeMode;
  secretKey: string;
  publishableKey: string | null;
  webhookSecret: string | null;
  protectPriceId: string | null;
  doneForYouPriceId: string | null;
}

type Env = Record<string, unknown>;

/** Variables from the previous single-mode setup. Ignoring them silently would hide a misconfiguration. */
const LEGACY_VARS = [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PROTECT_PRICE_ID',
];

/** Every variable the resolver reads, so a Nest module can gather them from ConfigService. */
export const STRIPE_ENV_VARS: readonly string[] = [
  'STRIPE_MODE',
  'STRIPE_LIVE_ENABLED',
  ...LEGACY_VARS,
  ...['TEST', 'LIVE'].flatMap((m) =>
    [
      'SECRET_KEY',
      'PUBLISHABLE_KEY',
      'WEBHOOK_SECRET',
      'PROTECT_PRICE_ID',
      'DONE_FOR_YOU_PRICE_ID',
    ].map((n) => `STRIPE_${m}_${n}`),
  ),
];

const PATTERNS = {
  secret: (mode: StripeMode) => new RegExp(`^(sk|rk)_${mode}_[A-Za-z0-9_]+$`),
  publishable: (mode: StripeMode) => new RegExp(`^pk_${mode}_[A-Za-z0-9_]+$`),
  webhook: /^whsec_[A-Za-z0-9_]+$/,
  price: /^price_[A-Za-z0-9_]+$/,
};

function read(env: Env, name: string): string | null {
  const v = env[name];
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed === '' ? null : trimmed;
}

export function resolveStripeMode(env: Env): StripeMode {
  const raw = read(env, 'STRIPE_MODE');
  if (raw === null) return 'test';
  const mode = raw.toLowerCase();
  if (mode !== 'test' && mode !== 'live') {
    throw new Error('STRIPE_MODE must be "test" or "live".');
  }
  return mode;
}

/**
 * Returns the active configuration, or null when Stripe is not configured (payments stay
 * unavailable and fail closed). Throws a descriptive error for any inconsistent configuration.
 */
export function resolveStripeConfig(env: Env): StripeConfig | null {
  const legacy = LEGACY_VARS.filter((name) => read(env, name) !== null);
  if (legacy.length > 0) {
    throw new Error(
      `${legacy.join(', ')} are no longer used. Rename them to the STRIPE_TEST_* / STRIPE_LIVE_* variables (see .env.example).`,
    );
  }

  const mode = resolveStripeMode(env);
  const prefix = mode === 'live' ? 'STRIPE_LIVE_' : 'STRIPE_TEST_';
  const liveEnabled = read(env, 'STRIPE_LIVE_ENABLED') === 'true';

  const secretKey = read(env, `${prefix}SECRET_KEY`);
  const publishableKey = read(env, `${prefix}PUBLISHABLE_KEY`);
  const webhookSecret = read(env, `${prefix}WEBHOOK_SECRET`);
  const protectPriceId = read(env, `${prefix}PROTECT_PRICE_ID`);
  const doneForYouPriceId = read(env, `${prefix}DONE_FOR_YOU_PRICE_ID`);

  if (mode === 'live' && !liveEnabled) {
    throw new Error(
      'STRIPE_MODE=live requires STRIPE_LIVE_ENABLED=true. Live mode must only be enabled after explicit owner approval.',
    );
  }

  const checks: Array<[string, string | null, RegExp, string]> = [
    [
      `${prefix}SECRET_KEY`,
      secretKey,
      PATTERNS.secret(mode),
      `a Stripe ${mode.toUpperCase()} key (sk_${mode}_… or rk_${mode}_…)`,
    ],
    [
      `${prefix}PUBLISHABLE_KEY`,
      publishableKey,
      PATTERNS.publishable(mode),
      `a Stripe ${mode.toUpperCase()} publishable key (pk_${mode}_…)`,
    ],
    [`${prefix}WEBHOOK_SECRET`, webhookSecret, PATTERNS.webhook, 'whsec_…'],
    [`${prefix}PROTECT_PRICE_ID`, protectPriceId, PATTERNS.price, 'price_…'],
    [
      `${prefix}DONE_FOR_YOU_PRICE_ID`,
      doneForYouPriceId,
      PATTERNS.price,
      'price_…',
    ],
  ];
  for (const [name, value, pattern, hint] of checks) {
    if (value !== null && !pattern.test(value)) {
      throw new Error(`${name} must be ${hint}`);
    }
  }

  // The unselected mode's credentials must not be half-used: a key of the wrong mode in the
  // selected variables is already rejected above by the prefix pattern.
  if (secretKey === null) {
    const dependents = [
      publishableKey,
      webhookSecret,
      protectPriceId,
      doneForYouPriceId,
    ].some((v) => v !== null);
    if (dependents) {
      throw new Error(
        `${prefix}SECRET_KEY is required when other ${prefix}* values are set (STRIPE_MODE=${mode}).`,
      );
    }
    return null;
  }

  return {
    mode,
    secretKey,
    publishableKey,
    webhookSecret,
    protectPriceId,
    doneForYouPriceId,
  };
}
