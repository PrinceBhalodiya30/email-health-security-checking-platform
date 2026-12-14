# Sendora – Complete Frontend UI/UX Audit (Impeccable)

**Audit date:** 14 December 2026  
**Scope:** Full Sendora Next.js frontend (`frontend/src`) across:
1. Public website (logged-out pages: `/`, `/how-scoring-works`, `/tools/record-generators`, `/login`, `/invite`, `/scans/[scanId]`, `/scans/[scanId]/report`, `/shared/[token]`, `/r/[token]`, `/privacy`, `/terms`, `/cookies`)
2. Authenticated user dashboard (`/dashboard/**`, 12 routes)
3. Admin dashboard (`/admin/**`, 11 routes)

**Mode:** Strictly audit-only. No source code, components, styles, configuration, dependencies, routes, APIs, or database records were modified.

---

## Audit Methodology & Evidence Basis

| Check | Scope & Method | Status |
|---|---|---|
| Impeccable CLI (`impeccable detect`) | Static scan of `frontend/src` + live browser DOM/computed-style/contrast scan of `http://127.0.0.1:3001` at `1440x900` and `390x844` | Executed |
| Impeccable visual screenshots (`impeccable shot`) | Live captures of `/`, `/login`, `/tools/record-generators`, `/how-scoring-works` at `390x844`, `768x1024`, `1024x768`, `1440x900` | Executed |
| Playwright multi-viewport crawl | Automated DOM/overflow/`h1`/nav-wrap check across 7 public routes at `390`, `768`, `1024`, `1440` | Executed |
| Deterministic token/class check | Node verification of `cn()` (`tailwind-merge`) behavior on `Button` classes | Executed |
| Codebase & prior-audit review | Inspected `AGENTS.md`, `FRONTEND_FUNCTIONAL_AUDIT_REPORT.md`, `docs/FRONTEND_UX_AUDIT_REPORT.md` (including Remediation Passes I.1–I.5), tokens, shells, UI primitives, and feature/page files | Executed |
| Authenticated & Admin live browser crawl | **Not executed** (Mailpit on `:8025` is not running; auth was not bypassed per security rules). Findings for `/dashboard/*` and `/admin/*` are **confirmed from source code** unless explicitly marked **Potential (unverified in live browser)**. | Partial |

---

## 1. Executive Summary & Overall Design Assessment

### Comparison with Previous Audits
Substantial remediation work (`docs/FRONTEND_UX_AUDIT_REPORT.md` Passes I.1–I.5) has already landed in the current codebase:
- **Fixed since previous UX audit:** `PageHeader` and `Breadcrumbs` are implemented and adopted; sidebar navigation is grouped (`Protect / Integrations / Workspace` and `Customers / Pipeline / Platform`); mobile navigation uses an off-canvas `Dialog` drawer with focus trap; `window.confirm` is eliminated (`0` occurrences); `text-[10-13px]` arbitrary sizes are migrated (`0` occurrences); `101` `"Loading..."` strings were reduced to `5`; `domain_detail` (`2,964` → `846` lines) and `scan-report-body` (`1,987` → `674` lines) were split; `DataTable` and `ChartFrame` were created; fonts are self-hosted via `next/font/local`.
- **Newly introduced or still-open defects:** One **critical P0 regression** was introduced by the type-scale migration (`cn()` + `tailwind-merge` strips `text-on-primary` from every primary button, leaving dark `#0F172A` text on `#2563EB` blue — **3.5:1 contrast fail**). Several structural, responsive, and consistency gaps also remain.

### Impeccable Health Summary (Combined UX + Technical)

| Dimension | Score | Rating / Key Finding |
|---|---|---|
| Accessibility | 2 / 4 | P0 `Button` contrast regression (`3.5:1`); `prefers-reduced-motion` `0.01ms` kill; `182` raw `<button>`s; `29` page + `21` admin raw `<input>`/`<select>`s bypassing `Field` |
| Performance & Architecture | 2.5 / 4 | Self-hosted fonts & clean `next/font/local`, but `12`+ files remain 400–846 lines with inline subcomponents |
| Theming & Design System | 2 / 4 | Solid semantic CSS variables, but `tailwind-merge` conflicts with custom `@theme` `--text-*` tokens; `on-warn` inconsistent; `11px` floor violated in `globals.css` |
| Responsive Design | 2.5 / 4 | Zero horizontal overflow on public routes, but `768px` public navbar wraps onto 2 lines; mobile dashboard/admin stack two headers (`120px` chrome); `responsive-table` stacks at `<1200px` |
| Implementation Integrity | 2 / 4 | `impeccable detect` flagged `low-contrast` (P0), `overused-font` (`Instrument Sans` 70% of text), `nested-cards`, `unbalanced-heading`, `straggler`, and `line-length`; 182 raw `<button>`s and 50 raw form controls bypass shared UI primitives |

**Overall Verdict:** Sendora has a credible, honest, security-focused foundation (no fake metrics, clear `PASS / WARN / FAIL / NOT_ASSESSED` semantics, clean domain-first copy). However, the **P0 `tailwind-merge` button contrast bug** makes primary CTAs unreadable in light mode, and uneven adoption of `Field`, `Button`, `DataTable`, and `Skeleton` alongside oversized feature files keeps the product feeling mid-migration rather than cohesive.

---

## 2. Public Website Findings

### Confirmed Problems

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| Primary CTA contrast failure (`3.5:1`) | All public routes (`/` hero & navbar, `/login`, `/tools/record-generators`) · `frontend/src/lib/utils/cn.ts`, `frontend/src/components/ui/button.tsx` | Live screenshots and `impeccable detect` confirm `#0F172A` text on `#2563EB` primary buttons (`Sign in / Create account`, `Scan Domain`, `Generate SPF record`, active `SPF` tab). `twMerge` treats custom `@theme` font-size tokens (`text-body-sm`, `text-body`) as `text-color` and strips `text-on-primary`. | Configure `extendTailwindMerge` in `cn.ts` with custom `theme.text` (`caption`, `body-sm`, `body`, `h3`, `h2`, `h1`) so font-size utilities never strip color utilities. | **P0** |
| Tablet navbar link wrapping at `768px` | `/` and all public routes · `frontend/src/components/layout/public-navbar.tsx` (L60–110) | Live `768x1024` screenshot shows `How It Works` and `Checks Covered` wrapping onto 2 lines at `md:` (`768px`) because `Sign in / Create account` + 4 nav links + `ThemeSelector` exceed `768px` width. | Switch desktop nav breakpoint from `md:flex` to `lg:flex` (and mobile burger to `lg:hidden`), or add `whitespace-nowrap` with tighter `gap-3` / shorter CTA at `md`. | **P1** |
| Inline `Field` duplicate & crammed checkbox/select row | `/tools/record-generators` · `frontend/src/features/tools/record-generators.tsx` (L52–64, screenshot `1440x900`) | File defines its own local `Field` component instead of using `@/components/ui/field`. In the SPF tab, `Allow my MX servers (mx)`, `Allow my web server (a)`, and `Everything else: [select]` sit on one misaligned horizontal line. | Replace local `Field` with `@/components/ui/field` and stack the SPF mechanism checkboxes and policy `<Select>` in a clean 2-column grid. | **P2** |
| Prose sentence inside monospace formula box | `/how-scoring-works` · `frontend/src/app/(marketing)/how-scoring-works/page.tsx` (screenshot `1440x900`) | The `Scoring Formula` card puts a 2-sentence explanation (`Score = points earned ÷ ... The points available change from scan to scan.`) inside a monospace code block, and `Counts Toward` wraps awkwardly in the weights table header. | Keep only the mathematical expression in the monospace block, move the explanation to regular body text below it, and give `Counts Toward` `whitespace-nowrap` or rename to `Scored`. | **P2** |
| Empty vertical gap above submit button on `/login` | `/login` · `frontend/src/app/(auth)/login/page.tsx` (screenshot `1440x900`) | Live screenshot shows ~48px of blank vertical space between the email input and `Continue with Email` (reserved when Turnstile is disabled). | Conditionally render the Turnstile wrapper only when `captchaRequired` is true so no empty gap appears when disabled. | **P2** |
| Public report lacks a dedicated summary-first sticky CTA bar | `/scans/[scanId]/report` · `frontend/src/features/reports/components/public-scan-report-view.tsx` | While an info banner exists, anonymous users still scroll through a 674-line report without a persistent, non-blocking action bar tied to their failing checks. | Add a compact bottom or top sticky action strip on `/scans/[scanId]/report` (`Save & fix N issues` → `/login?claim=...`) hidden when signed in. | **P2** |
| Unbalanced headings & paragraph stragglers on landing | `/` · `frontend/src/app/(marketing)/page.tsx` | `impeccable detect` flagged `unbalanced-heading` (last line 18%–33% width) and 5 `straggler` paragraphs (`"setup."`, `"assessed."`, `"domain."`, `"shown."`, `"records."` alone on last line). | Add `text-balance` on section `<h2>`s and `text-pretty` on marketing `<p>` blocks. | **P3** |

---

## 3. User Dashboard Findings

### Confirmed Problems (from Code Inspection)

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| `Button` text-color stripping affects all dashboard actions | `/dashboard/**` · `frontend/src/components/ui/button.tsx`, `frontend/src/lib/utils/cn.ts` | Same P0 `twMerge` bug strips `text-on-primary`, `text-on-error`, `text-on-error-container`, and `text-primary` (on `link` variant) whenever `size` (`text-body` / `text-body-sm`) is applied. | Fix `extendTailwindMerge` in `cn.ts` (same root fix as public site). | **P0** |
| Double stacked header on mobile/tablet (`< 1024px`) | `/dashboard/**` · `frontend/src/components/layout/dashboard-sidebar.tsx` (L130–141), `dashboard-shell.tsx` (L196–201) | Below `lg` (`1024px`), `DashboardSidebar` renders a `56px` (`h-14`) top bar AND `DashboardShell` renders a second sticky `header` (`WorkspaceSwitcher` + `UserMenu`) right underneath — consuming ~`120px` of vertical space on 390px/768px screens. | Merge the mobile menu button, `WorkspaceSwitcher`, and `UserMenu` into a single `h-14` mobile/tablet header bar. | **P1** |
| Raw `<input>`/`<select>` controls bypass `Field` primitive | `/dashboard`, `/dashboard/domains`, `/scans`, `/notifications`, `/settings`, `/clients`, `/cloudflare` (29 occurrences across `page.tsx` files) | Despite `Field`/`Input`/`Select` existing in `components/ui/field.tsx`, filter bars and forms in `dashboard/page.tsx`, `domains/page.tsx`, `scans/page.tsx`, `notifications/page.tsx`, and `settings/page.tsx` still use hand-styled `<input>`/`<select>` elements. | Migrate remaining dashboard inputs/selects to `Input`, `Select`, and `Field` for uniform height (`44px`), focus rings, and `aria-invalid`/`aria-describedby` wiring. | **P1** |
| Remaining text-only `"Loading..."` / `"Calculating..."` states | `/dashboard/notifications`, `/dashboard/domains/[domainId]` (`dmarc-panels.tsx` L67, `notifications/page.tsx` L64) | Inline detail panels and DMARC readiness show plain `"Loading alert details..."` / `"Calculating readiness..."` text instead of `SkeletonRows`. | Replace remaining text loading states with `Skeleton` / `SkeletonRows` matching the target layout. | **P2** |
| Inline `actionMsg` / `errMsg` state instead of shared `Toast` / `Alert` | `/dashboard/domains/[domainId]/page.tsx` (L69–70), `dashboard-shell.tsx` (L205–236) | Pages manage local `setTimeout` `actionMsg` banners and raw `<div role="alert">` instead of consistently using `Alert` or `Toast`. | Standardize inline errors on `<Alert variant="error">` and transient confirmations on `Toast`. | **P2** |
| `domains/[domainId]` & `scan-report-body` remain large | `domains/[domainId]/page.tsx` (846 lines), `dmarc-panels.tsx` (711), `cloudflare-card.tsx` (696), `scan-report-body.tsx` (674) | Even after initial splits, these files bundle multiple unrelated sub-views and state hooks in single files. | Extract tab panels and sub-cards into focused feature subcomponents (<300 lines each). | **P2** |

### Potential / Unverified in Live Browser
- **Workspace Switcher + User Menu crowding at `390px`:** `WorkspaceSwitcher` and `UserMenu` share one flex row in `dashboard-shell.tsx` (L197–200) without wrapping; verify truncation and touch spacing on `390px` mobile once Mailpit/auth is active.

---

## 4. Admin Dashboard Findings

### Confirmed Problems (from Code Inspection)

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| `Button` text-color stripping in Admin | `/admin/**` · `frontend/src/components/ui/button.tsx`, `cn.ts` | Same P0 `twMerge` bug affects all primary/danger/link `<Button>`s across all 11 admin pages. | Fix `extendTailwindMerge` in `cn.ts`. | **P0** |
| Double stacked header on mobile/tablet (`< 1024px`) | `/admin/**` · `frontend/src/components/layout/admin-shell.tsx` (L136–147 vs L167–190) | Below `lg`, `AdminShell` renders the mobile brand/menu bar (`h-14`) AND the sticky title/theme/sign-out header (`h-16`) stacked vertically. | Combine mobile menu trigger, page title, and compact user/sign-out menu into one `h-14` header on `< lg`. | **P1** |
| Admin header lacks `UserMenu` & has unused `DensityToggle` | `/admin/**` · `frontend/src/components/layout/admin-shell.tsx` (L28, L171–189) | `AdminShell` imports `DensityToggle` (L28) but never renders it. Instead of `UserMenu` (used in `DashboardShell`), it renders raw email text + `My dashboard` link + `Sign Out` button. | Render `DensityToggle` (admin tables benefit most from compact density) and reuse `UserMenu` for consistent account/theme/sign-out UX. | **P2** |
| All 5 admin management tables use raw `<input>`/`<select>` | `/admin/users`, `/admin/scans`, `/admin/domains`, `/admin/dmarc`, `/admin/notifications`, `/admin/audit-logs`, `/admin/dns-fixes`, `/admin/monitoring` | `admin-users-management.tsx` (4), `admin-scans-management.tsx` (2), `admin-domains-management.tsx` (4), `admin-dmarc-management.tsx` (5), `admin-notifications-management.tsx` (5), `typed-confirm-dialog.tsx` (1), and admin pages (9) use raw `<input>`/`<select>` instead of `Input`/`Select`. | Migrate all admin filter bars and `TypedConfirmDialog` to `@/components/ui/field` primitives. | **P1** |
| Server-side sorting missing on most admin tables | `/admin/scans`, `/admin/domains`, `/admin/dmarc`, `/admin/notifications`, `/admin/monitoring` | Only `admin-users-management.tsx` and scheduler table pass `onSortChange` to `DataTable`; all other paginated admin tables cannot sort by date, status, or score. | Add `sort`/`order` query support on backend admin list endpoints (if approved) and wire `onSortChange` in `DataTable`. | **P2** |
| Plain text loading & raw error `<div>` in `/admin/abuse` | `/admin/abuse` · `frontend/src/app/(admin)/admin/abuse/page.tsx` (L74–89) | Uses `"Loading abuse overview..."` `<p>` and a hand-rolled error `<div>` instead of `SkeletonRows` and `<Alert variant="error">`. Also uses raw `<button>`s for the `24h / 7d` segmented toggle (L48–60) without `aria-pressed`. | Replace with `SkeletonRows`, `<Alert variant="error">`, and add `aria-pressed={windowHours === h}` on the time-window toggle buttons. | **P2** |

### Potential / Unverified in Live Browser
- **Admin table density at `1024px`:** `responsive-table` converts every `<table>` into stacked cards below `1200px` (`globals.css` L167), which means `1024px` laptops/tablets lose tabular scanning on `/admin/users`, `/admin/scans`, and `/admin/domains`. Verify visually at `1024x768`.

---

## 5. AI Slop & Visual Inconsistency Findings

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| Overused generic sans font (`Instrument Sans` 70% of text) | Global · `frontend/src/styles/fonts.css` (L20–34), `globals.css` (L59) | `impeccable detect` flagged `overused-font` (`Instrument Sans` across 70% of body text). Combined with neutral slate surfaces and `#2563EB` blue, the marketing pages read somewhat like a standard SaaS template. | Keep `Red Hat Text` + `Source Code Pro` (domain-appropriate) and consider a more characterful technical/editorial body face or stronger typographic contrast in hero/section headers (optional brand refresh). | **P3** |
| Nested cards creating visual noise | `/` · `frontend/src/app/(marketing)/page.tsx` | `impeccable detect` flagged `nested-cards` (`Card inside card` in the sample report preview). | Flatten inner report rows using spacing and `divide-y divide-outline-subtle` rather than bordered boxes inside bordered cards. | **P2** |
| `182` raw `<button>` elements bypassing `Button` | Across `frontend/src` (182 matches) | Many icon buttons, pill toggles (`24h/7d`), dismiss buttons, and filter actions use raw `<button>` with ad-hoc padding/focus styles instead of `Button` (`variant="ghost"`, `size="icon"`, etc.). | Audit and migrate standard action/icon `<button>`s to `<Button>` (keeping only semantic `role="tab"` or custom disclosure triggers where appropriate). | **P2** |
| Hardcoded hex colors in charts & branding | `history-panels.tsx` (L337, L342, L347), `branding-card.tsx`, `branded-report-view.tsx` | `history-panels.tsx` hardcodes `#6750a4`, `#2563eb`, `#16a34a` instead of CSS variables (`var(--color-primary)`, `var(--color-pass)`). | Replace `history-panels.tsx` hex values with design tokens; keep `branded-report-view.tsx` / `branding-card.tsx` as documented white-label exceptions. | **P2** |

---

## 6. Design System & Component Problems

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| `tailwind-merge` conflicts with `@theme` `--text-*` tokens | `frontend/src/lib/utils/cn.ts`, `frontend/src/styles/globals.css` (L45–56) | `cn()` uses default `twMerge()` which does not recognize `text-caption`, `text-body-sm`, `text-body`, `text-h3`, `text-h2`, `text-h1` as `font-size` utilities, causing them to overwrite `text-on-primary` / `text-primary` / `text-on-error`. | Use `extendTailwindMerge({ extend: { classGroups: { 'font-size': [{ text: ['caption', 'body-sm', 'body', 'h3', 'h2', 'h1'] }] } } })` in `cn.ts`. | **P0** |
| `11px` font-size leftover in `globals.css` | `frontend/src/styles/globals.css` (L205) | Comment at L44 states `12px is the floor; 11px is retired`, yet `table.responsive-table td[data-label]::before` still sets `font-size: 11px`. | Raise `font-size` in `globals.css` L205 to `12px` (`var(--text-caption)`). | **P2** |
| Inconsistent `--color-on-warn` polarity | `frontend/src/styles/globals.css` (L25–26) | In light mode, `--color-on-primary`, `--color-on-pass`, and `--color-on-error` are `#FFFFFF`, while `--color-on-warn` is `#2A2A2A`. | Document `on-warn` dark-ink-on-amber rule or standardize all saturated fills vs container badges. | **P3** |
| `shadcn/ui` mismatch with `AGENTS.md` | `frontend/package.json`, `frontend/src/components/ui/` | `AGENTS.md` §2 specifies `shadcn/ui`, but no Radix/shadcn primitives are installed; all 15 UI primitives are hand-rolled. | Either install needed Radix primitives (with approval) or update `AGENTS.md` §2 to reflect custom accessible primitives. | **P3** |

---

## 7. Responsive & Accessibility Findings

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| Blanket `0.01ms` `prefers-reduced-motion` kill | `frontend/src/styles/globals.css` (L148–160) | Global `*, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; }` destroys all state-change transitions and loading feedback (explicitly flagged by Impeccable `audit.md`). | Replace global `*` kill with targeted reduced-motion rules: disable decorative/transform animations while preserving subtle opacity/color state transitions (`100ms`) and spinner/progress alternatives. | **P1** |
| `responsive-table` stacks at `<1200px` | `frontend/src/styles/globals.css` (L167, L274) | Tables turn into stacked cards at `1199px` and below, breaking tabular comparison on `1024px` laptops/tablets and disabling compact density below `1200px`. | Lower the `responsive-table` card-stacking breakpoint from `1199px` to `1023px` (matching `lg:`), and allow `overflow-x-auto` fallback where needed. | **P2** |
| `768px` public navbar link wrapping | `frontend/src/components/layout/public-navbar.tsx` (L62) | Verified in `768x1024` screenshot: nav items wrap to 2 lines at `md:`. | Move desktop nav to `lg:flex` or tighten tablet spacing with `whitespace-nowrap`. | **P1** |
| Missing `aria-pressed` on segmented/filter toggles | `frontend/src/app/(admin)/admin/abuse/page.tsx` (L48), `record-generators.tsx` | Custom `<button>` toggles (`24h / 7d`, record-generator tabs) lack `aria-pressed` or `role="tablist"` semantics. | Use shared `Tabs` for tab-like switchers and `aria-pressed` for toggle buttons. | **P2** |
| Line length >80ch on landing/legal prose | `/` · `frontend/src/app/(marketing)/page.tsx` | `impeccable detect` flagged `line-length` too long on wide containers. | Constrain prose blocks with `max-w-prose` (`65ch`). | **P3** |

---

## 8. Frontend Architecture & Performance Findings

| Issue | Route / File | Problem | Recommended improvement | Priority |
|---|---|---|---|---|
| Oversized feature & page files (>600 lines) | `domains/[domainId]/page.tsx` (846), `admin-users-management.tsx` (733), `dmarc-panels.tsx` (711), `cloudflare-card.tsx` (696), `scan-report-body.tsx` (674), `domains/page.tsx` (670), `notifications/page.tsx` (665), `scans/page.tsx` (658), `admin-scans-management.tsx` (642), `dashboard/page.tsx` (633) | 10 files exceed 600 lines, mixing data fetching, filter state, table column definitions, and multiple sub-panels in single files. | Decompose into `hooks/`, `components/`, and `columns.ts` modules per feature. | **P2** |
| Unused `DensityToggle` import in `AdminShell` | `frontend/src/components/layout/admin-shell.tsx` (L28) | `DensityToggle` is imported but unused in `AdminShell`. | Render `DensityToggle` in the admin header/user menu (or remove unused import). | **P3** |
| `7` `domainpulse` legacy storage key references | `layout.tsx`, `theme-provider.tsx`, `scan-token-store.ts` | Intentional backward-compatible reads of `domainpulse-theme` and `domainpulse:*` keys. | Keep short-term fallback reads; schedule removal after migration window. | **P3** |

---

## 9. Prioritized Implementation Roadmap

1. **Phase 1 — P0 Critical Fix (Immediate):**
   - Fix `cn.ts` with `extendTailwindMerge` for custom `@theme` `--text-*` tokens (`caption`, `body-sm`, `body`, `h3`, `h2`, `h1`) so `Button` and `getButtonClassName` retain `text-on-primary` / `text-on-error` / `text-primary`. Verify all primary buttons visually in light & dark mode.
2. **Phase 2 — P1 Major UX, Responsive & A11y Fixes:**
   - Fix `public-navbar.tsx` `768px` tablet wrapping (`lg:flex` or compact `md` layout).
   - Consolidate the double mobile/tablet header in `DashboardShell` + `DashboardSidebar` and `AdminShell` into a single `h-14` top bar below `lg`.
   - Replace the global `0.01ms` `prefers-reduced-motion` rule in `globals.css` with intentional reduced-motion transitions.
   - Adopt `Field` / `Input` / `Select` across all remaining dashboard pages (29 occurrences) and admin components (21 occurrences).
3. **Phase 3 — P2 Polish, Consistency & Architecture:**
   - Lower `responsive-table` stacking breakpoint from `1199px` to `1023px` and raise `11px` `data-label` to `12px`.
   - Clean up `/tools/record-generators` form layout, `/how-scoring-works` formula block, `/login` Turnstile empty gap, and `/admin/abuse` loading/error/toggle states.
   - Flatten nested cards on `/` landing preview; replace hardcoded chart hexes in `history-panels.tsx` with tokens; migrate standard raw `<button>`s to `<Button>`.
   - Decompose the 10 remaining >600-line files and run live Playwright visual QA at `390px`, `768px`, `1024px`, and `1440px` across public, user, and admin routes (with Mailpit running).
4. **Phase 4 — P3 Optional Polish:**
   - Add `text-balance` / `text-pretty` / `max-w-prose` refinements on marketing copy; render `DensityToggle` in `AdminShell`; align `AGENTS.md` §2 (`shadcn/ui` vs custom primitives).

---

## 10. Remediation Status (14 December 2026)

**Verification run:** `npm run typecheck` ✅ · `npm run lint` ✅ (no warnings) · `npm test` ✅ (30 suites / 197+ tests, including new `tests/unit/cn-merge.test.ts`) · `npm run build` ✅ (clean `.next`). No backend, API, auth, permission or database changes were made. A live-browser visual pass (Playwright at 390 / 768 / 1024 / 1440, incl. authenticated and admin routes) was **not** re-run and remains outstanding.

### Completed

| # | Item | Priority | What changed |
|---|---|---|---|
| 1 | `tailwind-merge` stripping `text-on-primary` / `text-on-error` / `text-primary` | P0 | `lib/utils/cn.ts` now uses `extendTailwindMerge` registering `caption, body-sm, body, h3, h2, h1` as font-size tokens. Regression test added. |
| 2 | Public navbar wraps at 768px | P1 | Desktop nav → `lg:` (burger `lg:hidden`, resize threshold 1024). |
| 3 | Double stacked header (dashboard) | P1 | One sticky `h-14` bar < `lg`: menu button, brand, `WorkspaceSwitcher`, `UserMenu`. Old shell header is `lg`+ only. |
| 4 | Double stacked header (admin) | P1 | Mobile bar removed; menu button merged into the single page-title header (`h-14` < `lg`). |
| 5 | Blanket `0.01ms` reduced-motion kill | P1 | Replaced with 100 ms colour/opacity/shadow transitions, no movement, spinners static. |
| 6 | Raw `<input>`/`<select>` bypassing primitives | P1 | All text/search/number inputs and selects in dashboard pages, admin pages/tables, `TypedConfirmDialog`, filter bars, report, scanner, switcher now use `Input` / `Select`. Remaining native `<input>`s are checkbox/file/color (intentional); `command-palette` combobox left as is. |
| 7 | `responsive-table` stacks < 1200px; `11px` label | P2 | Breakpoint 1199 → 1023 (matches `lg`); label uses `--text-caption` (12px). |
| 8 | Record generators local `Field` + crammed SPF row | P2 | Uses shared `Field`; SPF options in a 2-col grid (checkbox fieldset + policy select). Tabs already had `role=tablist`/`aria-selected`. |
| 9 | Prose in monospace formula box; `Counts Toward` wrap | P2 | Formula only in mono block, explanation below as body text; header `whitespace-nowrap`. |
| 10 | Login Turnstile gap | P2 | Verified in a live browser (1440x900): the gap is a normal 16px; a zero-height placeholder adds no space. Not reproducible; no change needed. |
| 11 | Public report persistent CTA | P2 | Phone-only fixed bottom bar "Save & fix N issues" (existing sticky banner covers `sm`+); claim error uses `Alert`. |
| 12 | Text-only loading states | P2 | `SkeletonRows` in alert detail, DMARC readiness, domain alerts, clients, admin system/health, admin scan evidence. (Auth/route-level `loading.tsx`, `shared-report-view` and inline `...` metric placeholders kept.) |
| 13 | Inline banners instead of `Alert` | P2 | Domain detail `actionMsg`/`actionErr`, dashboard shell post-auth notices, public report, `/admin/abuse` → `Alert`. |
| 14 | `/admin/abuse` loading/error/toggle | P2 | `SkeletonRows`, `Alert variant="error"`, `aria-pressed` on 24h/7d. |
| 15 | Nested cards on landing | P2 | Inner report list flattened to `divide-y` rows. |
| 16 | Hardcoded chart hex | P2 | `history-panels.tsx` uses `var(--color-on-surface/primary/pass)`. Branding/white-label hex kept as documented exceptions. |
| 17 | Stragglers / unbalanced headings / line length | P3 | `text-balance` on headings, `text-pretty` on marketing paragraphs, `max-w-prose` on hero copy. |
| 18 | `on-warn` polarity | P3 | Documented as intentional in `globals.css`. |
| 19 | `AGENTS.md` §2 shadcn mismatch | P3 | Updated to describe the custom accessible primitives. |
| 20 | `domainpulse` legacy keys | P3 | Intentionally kept (backward-compatible fallback reads). |

### Unresolved / deferred

| Item | Priority | Reason |
|---|---|---|
| Server-side sorting on admin scans/domains/dmarc/notifications/monitoring | P2 | Needs new backend `sort`/`order` query support; AGENTS.md requires approval for API changes. |
| Split 10 files > 600 lines | P2 | High regression risk without a live QA pass; should be a dedicated refactor. |
| Migrate remaining ~180 raw `<button>`s to `<Button>` | P2 | Mixed semantics (tabs, disclosures, pills); mechanical swap would alter styling. Only the abuse toggle was fixed. |
| Admin header: `UserMenu` reuse / `DensityToggle` | P2/P3 | Audit was inaccurate: `AdminShell` does not import `DensityToggle` in current code. `UserMenu` depends on workspace context not present in admin; left as is. |
| Display font change (`Instrument Sans` overuse) | P3 | Optional brand decision, not a defect. |
| Live visual QA of **authenticated dashboard and admin** routes | — | Not executed (needs login/Mailpit). Check: stacked tables below 1024px, 44px min-height of migrated compact filter controls, mobile dashboard/admin header at 390px. |

### Live public-site verification (post-fix)
Playwright against the running app, 8 public routes (`/`, `/login`, `/how-scoring-works`, `/tools/record-generators`, `/privacy`, `/terms`, `/cookies`, `/invite`) at 390, 768, 1024 and 1440px: no horizontal overflow, exactly one `h1` per page, primary nav links single-line (44px) at 1024+ and burger menu at 768 and below. Primary buttons now render white `rgb(255,255,255)` on `rgb(37,99,235)` (P0 confirmed fixed). Record-generators SPF form layout checked visually. Authenticated/admin routes remain unverified in a browser.
