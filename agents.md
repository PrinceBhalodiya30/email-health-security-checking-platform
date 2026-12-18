# AGENTS.md
# Email Health & Security Platform – Permanent Development Rules

These instructions apply to every development task performed by an AI coding agent in this project.

Always read and follow this file before making changes.

---

## 1. Project Overview

We are building an Email Health & Security Check platform for online sellers.

Main product journey:

SCAN → FIX → PROTECT

Core functionality:

- Domain and email security scanning
- SPF, DKIM and DMARC analysis
- Email delivery health checks
- Domain security checks
- Scan reports and scoring
- Fix recommendations and Fix Wizard
- Real email testing
- Continuous domain monitoring
- DMARC aggregate report analysis
- Security alerts and notifications
- Customer and admin dashboards

Payment integration is not part of the current development scope.

---

## 2. Technology Stack

Backend:
- NestJS
- TypeScript
- PostgreSQL
- Prisma ORM
- Redis
- BullMQ
- Swagger
- Jest
- Supertest

Frontend:
- Next.js
- TypeScript
- Tailwind CSS
- Custom accessible UI primitives in `frontend/src/components/ui/` (shadcn/ui-style patterns; no Radix/shadcn packages are installed — adding any requires approval)
- TanStack Query

Testing:
- Jest
- Supertest
- Playwright

---

## 3. Mandatory Architecture

Use:

**Modular Monolith + Feature-Based Modules + Layered/Clean Architecture + Separate BullMQ Worker Process.**

Rules:

1. Do not create microservices.
2. Organise backend code by business feature.
3. Separate business logic from infrastructure and presentation.
4. Apply Domain, Application, Infrastructure and Presentation layers where useful.
5. Keep controllers thin.
6. Keep application use cases responsible for coordinating business operations.
7. Keep domain rules independent of NestJS and Prisma where practical.
8. Keep database access in infrastructure/repository implementations.
9. Avoid unnecessary abstractions and overengineering.
10. Modules must have clear responsibilities and controlled dependencies.

### API and Worker Separation

There must be two independently executable processes:

- API process: handles HTTP requests.
- Worker process: executes BullMQ background jobs.

Both processes must share the same codebase and business logic.

Rules:

- API process must not execute background processors.
- Worker process must not expose unnecessary HTTP endpoints.
- API creates jobs and returns promptly.
- Worker executes DNS scans, monitoring, DMARC processing and notifications.
- Both processes can access PostgreSQL and Redis as required.
- Store permanent business data and job outcomes in PostgreSQL.
- Use Redis for queue coordination, not as the permanent business database.

---

## 4. Database Rules – Extremely Important

Existing database:

`email_health_platform`

The PostgreSQL database has already been created and the SQL script has already been executed.

Rules:

1. Inspect the actual live database before implementing Prisma models.
2. Use Prisma introspection to understand the existing schema.
3. Never assume the SQL file and live database are identical.
4. Do not use `prisma db push`.
5. Do not use `prisma migrate reset`.
6. Never drop, recreate or truncate existing tables without explicit approval.
7. Never rerun the original SQL script against the populated database.
8. Preserve existing tables, columns, relationships, enums, indexes and constraints.
9. Preserve PostgreSQL-specific features such as extensions, triggers, functions, partial indexes and custom types.
10. Use reviewed SQL migrations when Prisma cannot represent a database feature.
11. Do not change database structure just to make Prisma easier.
12. Explain every proposed schema change and wait for approval.
13. Never expose database credentials in logs or documentation.

Prisma migrations must be introduced carefully because the database already exists.

---

## 5. Backend Coding Standards

- Use TypeScript strict mode.
- Avoid `any`.
- Use DTOs for incoming API requests.
- Validate requests using class-validator and class-transformer.
- Configure global ValidationPipe with whitelist, forbidNonWhitelisted and transform.
- Keep controllers thin.
- Put business logic in application/domain services.
- Use repositories where they provide a meaningful separation.
- Use transactions for operations requiring atomicity.
- Use consistent API response and error conventions.
- Use structured logging.
- Validate environment variables at startup.
- Document important business decisions.
- Do not duplicate business logic between API and worker.
- Use `class-transformer` (`plainToInstance` with `excludeExtraneousValues: true` and `@Expose()`) for Response DTOs/views and compile-time typed Prisma-to-Domain mapper functions for persistence models.

---

## 6. Authentication and Authorisation

Use passwordless magic-link authentication.

Requirements:

- Cryptographically secure random tokens.
- Store only token hashes.
- One-time token use.
- Short token expiry.
- Secure HTTP-only cookies.
- Secure session and refresh-token handling.
- Logout and session revocation.
- Rate limiting.
- Avoid account enumeration.
- Enforce user and organisation ownership.
- Enforce role-based permissions.

Never log raw magic links, tokens or session credentials.

---

## 7. BullMQ and Background Job Rules

Use BullMQ for long-running and scheduled work.

Background jobs include:

- DNS scans
- Domain monitoring
- DMARC report processing
- Email testing
- Report generation
- Notifications

Every job must:

1. Have a clear payload type.
2. Validate its input.
3. Have a timeout.
4. Have an appropriate retry policy.
5. Be idempotent.
6. Handle permanent and temporary failures.
7. Log useful operational information without secrets.
8. Avoid duplicate results and alerts.
9. Use appropriate concurrency limits.
10. Persist relevant business outcomes in PostgreSQL.

Do not perform long-running DNS or report processing inside HTTP requests.

---

## 8. Security Rules

- Validate and normalise domains.
- Protect DNS scanning against SSRF and unsafe DNS resolution.
- Apply API rate limits.
- Validate all incoming data.
- Enforce organisation-level data isolation.
- Protect sensitive email data.
- Apply retention policies.
- Keep secrets in environment variables.
- Use least-privilege access.
- Do not expose internal errors or stack traces to customers.
- Never claim a security check passed unless it was actually performed.
- Distinguish FAIL, WARNING, PASS and NOT_ASSESSED results.

---

## 9. Current Product Scope

Build core functionality first.

Development order:

1. Project setup and environment configuration.
2. PostgreSQL and Prisma connection.
3. Shared architecture and infrastructure.
4. Authentication, users and organisations.
5. Domain management and verification.
6. DNS scanner and scoring engine.
7. Scan history and reports.
8. Fix recommendations and Fix Wizard.
9. Real email testing.
10. Monitoring and scheduled jobs.
11. DMARC processing.
12. Notifications and alerts.
13. Admin functionality.
14. Security review and complete testing.

### Billing, Stripe & Done For You (In Scope)

Stripe subscriptions (`Protect`), one-time Done For You (`DFY`) orders, billing history/invoices, pricing, and admin billing/service-job views are part of the approved product scope:

- `BillingModule`, `BillingApiModule`, `DoneForYouModule`, and `AdminBillingController` are actively mounted in the API process (`BillingModule` and `DoneForYouJobsModule` are shared with the worker process).
- When Stripe credentials (`STRIPE_TEST_*` / `STRIPE_LIVE_*`) are not configured, `UnconfiguredPaymentProvider` must fail closed with HTTP `503 PAYMENT_PROVIDER_NOT_CONFIGURED`.
- `StripeWebhookController` (`POST /api/webhooks/stripe`) must verify Stripe webhook signatures before processing events.
- Workspace billing and DFY routes must enforce workspace membership, role permissions, and `EntitlementsService` checks.

---

## 10. Mandatory Development Workflow

For every task:

### Step 1 – Inspect
Inspect relevant source files, modules, database structure and existing implementation.

### Step 2 – Plan
Explain the proposed implementation before making substantial changes.

### Step 3 – Implement
Implement only the approved task or phase.

### Step 4 – Test
Run relevant tests, linting and builds.

### Step 5 – Fix
Resolve errors before reporting completion.

### Step 6 – Report
Provide:

- What was implemented.
- Files created.
- Files modified.
- Dependencies installed.
- Commands executed.
- Tests actually executed.
- Test results.
- Remaining issues.
- Any database changes proposed or performed.

### Step 7 – Wait
Do not start the next development phase without approval.

---

## 11. Phase Control

Development must follow the phase-wise prompts stored in:

`docs/backend-phases/`

Before implementing a phase:

1. Read this AGENTS.md file.
2. Read the corresponding phase prompt.
3. Inspect the current implementation.
4. Confirm previous phase acceptance criteria.
5. Explain the plan.
6. Implement only the requested phase.

Never implement all phases in one operation.

Never silently skip phases.

Never invent completed features.

---

## 12. Final Quality Requirements

Before considering a feature complete:

- Verify implementation against requirements.
- Verify database compatibility.
- Verify authorisation and data ownership.
- Verify error handling.
- Verify important edge cases.
- Run relevant automated tests.
- Run a production build where applicable.
- Update documentation.

Never claim something works without verification.

**These instructions are permanent project rules and must be followed throughout development.**

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

# graphify
- **graphify** (`.claude/skills/graphify/SKILL.md`) - any input to knowledge graph. Trigger: `/graphify`
When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.
