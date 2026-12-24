# AGENTS.md

Project-specific instructions for AI coding assistants (Claude Code, Cursor, GitHub Copilot, etc.).
`CLAUDE.md` is a symlink to this file — update this file, both stay in sync.

## Overview

Node.js/Express multi-tenant API with TypeScript. Supabase for auth, PostgreSQL via Drizzle ORM,
Zod for schema validation, Pino for structured logging. Workspace-scoped RBAC with audit logging.

## Tooling Baselines

- **Versions** (pnpm, Node, ESLint, TypeScript, Prettier) live in `package.json`. Enable pnpm with
  `corepack enable`.
- **ESLint flat config** at `eslint.config.js`
- **Prettier** at `.prettierrc.json` — no semi, single quotes, 100-col, `trailingComma: "es5"`
- **Vitest** for unit tests with coverage
- **TypeScript strict** with ESM + `.ts` import extensions (`@/` → `src/`)
- **pnpm supply-chain guardrails**: `minimumReleaseAge: 1440` blocks sub-24h releases;
  the `allowBuilds` list gates install-script execution, and pnpm stops on a package that is not
  in it. Extend the list rather than disabling it.

## Common Commands

```bash
pnpm dev           # tsx watch + pino-pretty
pnpm build         # pkgroll ESM bundle
pnpm tsc:check     # strict typecheck, no emit
pnpm lint          # eslint --fix --max-warnings 0
pnpm format        # prettier --write
pnpm format:check  # prettier --check
pnpm test          # vitest --run --coverage
```

`pnpm test` needs a Postgres server. Each test file creates and drops its own database on it
(`src/test-support/real-app.ts`). The defaults are `localhost:5432`, user and password `postgres`;
set `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER` or `POSTGRES_PASSWORD` to change them.

```bash
docker run -d --rm -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
```

### Database

```bash
pnpm migrate:create   # drizzle-kit generate
pnpm migrate          # drizzle-kit migrate
pnpm migrate:push     # drizzle-kit push (dev only)
pnpm seed             # dev seed data
pnpm dev:workspace --email=<seeded email>   # more workspaces for one account
pnpm studio           # drizzle-kit studio
```

## Architecture

### Multi-tenant model (`src/schema.ts`)

- **accounts** — user accounts; optional super-admin flag
- **workspaces** — belong to accounts; house profiles
- **profiles** — per-workspace user presence, linked back to an account
- **workspace_memberships** — role-based (`admin`/`user`) membership per workspace
- **workspace_invitations** — the only way in: a person joins by accepting, signed in with the invited email
- **audit_logs** — event trail. The API only inserts; nothing stops the API's own database role from updating or deleting a row

UUID PKs, `created_at` timestamps on every table except `workspace_memberships`.

Foreign keys: deleting an account or workspace cascades to its memberships, profiles and
invitations, but an account that owns a workspace cannot be deleted (RESTRICT). `audit_logs` has
none on purpose. Account emails are stored in lower case and are unique regardless of case (index
`accounts_email_lower_unique`); compare with `lower(accounts.email)`.

### Auth & authorization

- `src/middleware/isAuthenticated.ts` verifies the Supabase JWT (`getClaims()`, in `src/handlers/auth/auth.methods.ts`)
- `src/middleware/checkAccountStatus.ts` refuses an account that is not active
- `src/middleware/isAuthorized.ts` layers permission checks using the map in `src/helpers/permissions.ts`
- Levels: account (SuperAdmin) → workspace (Admin/User). Workspace ownership is not in the permission map: the handlers enforce it (`assertActsAsOwner` for delete and for `PUT /workspaces/:id/owner`; the owner's membership cannot be demoted or removed)
- Workspace context comes from the id in the path (`/workspaces/:id`). The `x-workspace-id` header is optional and must match the path id

### Request flow

1. Rate-limit (`src/middleware/rateLimiter.ts`) — `standardRateLimit` on every route except `GET /health` (size set by `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MINUTES`; the other limits are fixed), `adminRateLimit` on `/admin/*`, and on the auth routes `loginRateLimit`, `refreshRateLimit` and `signupRateLimit` (5 per 15 minutes; login and refresh count only failures) plus `sessionRateLimit` (60 logins and refreshes per 15 minutes)
2. `isAuthenticated` — validates the JWT and sets `req.accountId` (public routes pass through)
3. `checkAccountStatus` — on every signed-in route: 403 unless the account is active, 401 if it has
   no `accounts` row
4. `isAuthorized` — checks route permissions for the user's roles
5. `validateRequest({ body?, params?, query? })` (`src/middleware/validateRequest.ts`) — after
   `isAuthorized` on purpose: a caller who may not use a route must not learn from a 400 what it
   takes. Zod validates and replaces `req.body`, `req.params` and `req.query` with the parsed value.
   A failure is a 400 with a fixed message
6. Handler in `src/handlers/<resource>/…`
7. `errorHandler` turns a thrown `HttpError` into the error envelope. A Supabase error that means
   "unreachable" or "too many requests" (`isSupabaseUnavailable`) becomes a 503: throw it, do not
   turn it into a 401. An error it does not know becomes a generic 500

### Handlers and methods (`src/handlers/<resource>/`)

- `*.handlers.ts` holds HTTP: it reads the request, runs the transaction and sends the reply. A
  query that only one handler uses stays there.
- `*.methods.ts` holds database access that is shared between handlers, middleware and scripts
  (`auth.methods.ts` holds token verification instead).

### Config (`src/config.ts`)

Zod schema validates env vars at startup. Missing/invalid values throw with per-field messages.
The app reads its settings from `config`: add a new var to the schema, not a `process.env` read
elsewhere in `src/`. (`drizzle.config.ts` and `scripts/token-test.ts` run outside the app and read
their own.)

### Logging (`src/helpers/logger.ts`)

Pino with redaction for `password`, `token`, `accessToken`, `refreshToken`, `authorization`,
`req.headers.authorization`, `req.headers.cookie`, and `res.headers['set-cookie']`.
Request IDs come from `x-request-id` (or generated via `randomUUID()`) in `pinoHttp`.

## Patterns to Follow

### Adding a validated route

1. Define the body, params and query schemas in `src/request-schemas.ts`. The routes, handlers and
   OpenAPI spec import them from there. Reply schemas go in `src/docs/openapi-schemas.ts`.
   `.openapi("Name")` on a schema is all it takes to list it in the spec's `components`; do not call
   `registry.register`. `src/docs/openapi.test.ts` fails when the spec and the routes differ. It
   checks only the replies listed in its `cases`, so add a case when you add or change a reply.
2. Use `validateRequest({ body, params, query })` instead of inline `safeParse` in the handler.
3. Throw `HttpErrors.<Kind>(...)` for expected failures — `errorHandler` formats the response.
4. Use `apiResponse.success(...)` for the success envelope. `errorHandler` builds the error one.
5. Register the route directly on `app` with `isAuthorized` and add a permissions entry. A signed-in
   route takes `isAuthenticated, checkAccountStatus, isAuthorized`, in that order.
   A public route also goes through `isAuthorized`, with `{ permissions: {}, authenticated: false }`.
   Startup fails for a route without `isAuthorized` (only `GET /health`, `GET /docs` and
   `GET /openapi.json` may skip it), for a route with `validateRequest` before `isAuthorized`, for a
   signed-in route without `checkAccountStatus` before `isAuthorized`, for `app.route(path).all(...)`,
   and for an `express.Router()` or sub-app mounted with `app.use`.

### Secrets & environment

- Commit only `.env.example` with placeholder values.
- Never commit `.env`, `.env.docker`, or anything containing real keys — `.gitignore` enforces
  this but double-check `git status` before committing.
- Sentry starts only when `FEATURE_FLAG_SENTRY_DEVELOPMENT` (in development) or
  `FEATURE_FLAG_SENTRY_PRODUCTION` (in production) is `true`.

### Adding a dependency that ships install scripts

Add it to `allowBuilds` in `pnpm-workspace.yaml` (`name: true` to run its script, `false` to skip
it). Do not disable the list globally.

## Conventions & Gotchas

- ESM-only — imports must include the `.ts` extension (e.g. `import { foo } from "./bar.ts"`)
- Drizzle + `drizzle-zod` — row schemas stay with the tables in `src/schema.ts`; request schemas
  live in `src/request-schemas.ts`, which must not import a handler or the database
- Use the `HttpErrors` helpers over `throw new Error(...)` so responses stay structured
- Run `pnpm tsc:check && pnpm lint && pnpm format:check` before every commit

## Commit Process

```bash
pnpm tsc:check && pnpm lint && pnpm format:check
git add <specific-files>
git commit -m "type: description"
```

Conventional types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`.

## Environment Setup

```bash
cp .env.example .env
npm install --global corepack@latest   # the corepack in older Node 22/24 releases cannot start pnpm 12
corepack enable
pnpm install
pnpm dev
```

Env vars (see `src/config.ts` for the full schema):

- Always required: `NODE_ENV`, `SUPABASE_PUBLISHABLE_KEY` (`SUPABASE_SECRET_KEY` is optional; admin account create and signup clean-up need it)
- Required in production: `SUPABASE_URL`, and `DATABASE_URL` or `POSTGRES_PASSWORD`
- `DATABASE_URL` is used in place of `POSTGRES_*` when set, and needs `sslmode` in production
- `APP_URL`, `PORT` and the other `POSTGRES_*` vars have defaults
