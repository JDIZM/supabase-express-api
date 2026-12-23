# Supabase Express API

A production-ready Node.js/Express API template with TypeScript, authentication, and multi-tenant workspace system.

## Overview

This template provides a robust foundation for building scalable APIs with:

- **Authentication** - JWT-based auth with Supabase integration
- **Multi-tenancy** - Workspace-based system with role-based permissions
- **Database** - PostgreSQL with Drizzle ORM and migrations
- **Security** - Helmet, CORS, input validation, and error handling
- **Developer Experience** - ESM support, hot reload, testing, and Docker

## Features

### Core Features

- 🔐 **Authentication & Authorization** - JWT bearer tokens with Supabase
- 🏢 **Workspace Management** - Multi-tenant workspace system
- 👥 **User Management** - Account creation, profiles, and memberships
- 🛡️ **Role-based Permissions** - SuperAdmin, Admin and User roles. Workspace ownership is checked in the handlers
- 📊 **Database Management** - Migrations, seeding, and Drizzle ORM
- ⚡ **Real-time Development** - Hot reload with tsx and pkgroll
- 📚 **API Documentation** - Interactive Swagger UI with OpenAPI 3.0 specification

### API Endpoints

#### Authentication

- `POST /login` - User authentication
- `POST /refresh` - Swap a refresh token for new tokens
- `POST /signup` - User registration

#### User Profile

- `GET /me` - Current user profile and workspaces

#### Workspace Management

- `GET /workspaces` - List user workspaces
- `POST /workspaces` - Create new workspace
- `GET /workspaces/:id` - Get workspace details with members
- `PATCH /workspaces/:id/profile` - Update your profile in workspace
- `DELETE /workspaces/:id` - Delete workspace (Admin only, and only the owner or a SuperAdmin who is an admin of the workspace; other admins get 403)
- `PUT /workspaces/:id/owner` - Make another admin the owner, at once (same callers as delete). Body `{ "accountId" }`: an active account with an admin membership in this workspace

#### Workspace Members

- `GET /workspaces/:id/members` - List workspace members
- `POST /workspaces/:id/members` - Invite a person by email (Admin only). See [Invitations](#invitations)
- `PUT /workspaces/:id/members/:memberId/role` - Update member role (Admin only; the owner cannot be demoted, by anyone)
- `DELETE /workspaces/:id/members/:memberId` - Remove member (Admin only; the owner cannot be removed, by anyone)
- `GET /workspaces/:id/invitations` - List pending invitations (Admin only)
- `DELETE /workspaces/:id/invitations/:invitationId` - Cancel a pending invitation (Admin only)
- `POST /invitations/accept` - Accept an invitation (any signed-in user with the invited email)

#### Admin Routes (SuperAdmin only)

- `GET /admin/accounts` - List all accounts with pagination
- `POST /admin/accounts` - Invite a person. Needs `SUPABASE_SECRET_KEY`. Supabase creates their user and emails an invitation; the account takes that user's id. The link signs them in and opens the Site URL set in Supabase. That must be a page of your app that lets them choose a password (`supabase.auth.updateUser({ password })`); this API has no route for it. The email is stored in lower case; 409 when Supabase or an account already has it, in any case
- `PUT /admin/accounts/:id/role` - Update SuperAdmin status
- `PUT /admin/accounts/:id/status` - Update account status
- `GET /admin/workspaces` - List all workspaces with pagination
- `GET /admin/memberships` - List all memberships with filtering
- `GET /admin/audit-logs` - List audit logs with filtering
- `GET /admin/audit-logs/stats` - Get audit log statistics

### Tech Stack

- **Runtime**: Node.js 22+ with ESM modules
- **Framework**: Express.js with TypeScript
- **Database**: PostgreSQL with [Drizzle ORM](https://orm.drizzle.team/)
- **Authentication**: [Supabase](https://supabase.io/) with JWT
- **Validation**: [Zod](https://zod.dev/) schemas
- **Testing**: [Vitest](https://vitest.dev/) with coverage
- **Tooling**: ESLint, Prettier, tsx, pkgroll
- **Monitoring**: Sentry integration
- **Security**: Helmet, CORS, input sanitization

## Quick Start

### Prerequisites

- **Node.js 22+** - This project uses [Volta](https://volta.sh/) for Node version management
- **PostgreSQL** - Either local, cloud, or Supabase
- **Supabase Account** - For authentication (free tier available)

### Installation

1. **Install Node.js with Volta**:

   ```bash
   curl https://get.volta.sh | bash
   ```

2. **Install pnpm**:

   ```bash
   npm install --global corepack@latest
   corepack enable pnpm
   ```

3. **Clone and setup**:

   ```bash
   git clone <repository-url>
   cd supabase-express-api
   cp .env.example .env
   pnpm install
   ```

4. **Configure environment** (edit `.env`):

   ```bash
   # Database. The API and `pnpm migrate` use DATABASE_URL instead when it is set.
   # DATABASE_URL=postgresql://postgres:your-password@localhost:5432/your-database
   POSTGRES_HOST=localhost
   POSTGRES_USER=postgres
   POSTGRES_PASSWORD=your-password
   POSTGRES_DB=your-database

   # Supabase
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_PUBLISHABLE_KEY=your-publishable-key
   ```

5. **Initialize database** (start Postgres first, see [Local Development Options](#local-development-options)):

   ```bash
   pnpm run migrate
   pnpm run seed
   ```

6. **Start development server**:

   ```bash
   pnpm dev
   ```

7. **View API Documentation**:

   Once the server is running, visit:

   - **Swagger UI**: <http://localhost:4000/docs>
   - **OpenAPI JSON**: <http://localhost:4000/openapi.json>

   The interactive documentation allows you to explore and test all API endpoints.

## Architecture

### ESM Support

This project uses **ESM (ECMAScript Modules)** for modern JavaScript imports:

- Development: [tsx](https://github.com/esbuild-kit/tsx) for hot reloading
- Production: [pkgroll](https://github.com/privatenumber/pkgroll) for bundling
- Import aliases: `@/` maps to `src/` directory

### Database Schema

Multi-tenant workspace system with:

- **accounts** - User accounts with super admin support
- **workspaces** - Tenant containers owned by accounts
- **profiles** - User presence within workspaces
- **workspace_memberships** - Role-based access control
- **workspace_invitations** - Pending, accepted, cancelled and expired invitations

## Development

### Available Scripts

- `pnpm dev` - Start development server with hot reload
- `pnpm build` - Build for production
- `pnpm test` - Run tests with coverage
- `pnpm lint` - Lint code with ESLint
- `pnpm format` - Format code with Prettier
- `pnpm tsc:check` - Type check without compilation

### Testing

Uses [Vitest](https://vitest.dev/) for unit testing. Install the [Vitest VS Code extension](https://marketplace.visualstudio.com/items?itemName=ZixuanChen.vitest-explorer) for the best experience.

The API tests need a Postgres server. Each test file creates its own empty database on it, applies
the migrations in `drizzle/`, and drops the database at the end. Only the Supabase client is
stubbed: a token check accepts the bearer token as the account id, and sign-in, sign-up and the
admin client fail. Without a server, these tests fail with a message that says how to start one.

```bash
docker run -d --rm --name api-test-pg -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
pnpm test
```

The tests connect with `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER` and `POSTGRES_PASSWORD`
(defaults: `localhost`, `5432`, `postgres`, `postgres`). Use a server you can throw away.

### Logging SQL

Set `LOG_SQL=true` in `.env` to log the SQL and parameters of each query at `debug` level. It is
off by default. Parameters hold personal data, so startup fails unless `NODE_ENV` is `development`
or `test`.

To read the SQL of one query without running it, call `.toSQL()` on the query.

### Startup settings

- `NODE_ENV` must be `development`, `production` or `test`, in the shell or in `.env`. Startup
  fails when it is not set. A value in the shell wins over `.env`. `NODE_ENV=production` set only
  in `.env` still turns on the production checks.
- `LOG_LEVEL` is one of pino's levels. The default is `info` in production and `debug` otherwise.
- `TRUST_PROXY` is the number of proxies in front of the app, for example `1` behind one load
  balancer. The default `0` trusts none. Without it, the rate limiter counts every client behind
  the proxy as one address.
- `SENTRY_SAMPLE_RATE` is the share of requests that Sentry traces, from `0` to `1`. The profiler
  runs only while a traced request is open.
  The default is `0.1`. A value outside that range stops startup.
- `CORS_ORIGINS` is a comma-separated list of the browser origins that may call the API, for
  example `http://localhost:3000,http://localhost:4000,https://app.example.com`. Each entry is a
  scheme, a host and an optional port, with no path or trailing slash. A bad entry stops startup.
  A set list replaces the default, so also list the API's own address if you use Swagger's
  "Try it out", and any web app served from it. The default in
  development and test is `http://localhost:3000,http://localhost:4000`. In production no browser
  origin is allowed until you set it. Requests with no `Origin` header are always allowed.
- `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MINUTES` set the standard rate limit per client address.
  The defaults are `100` requests in `15` minutes. The maximums are `100000` requests and `1440`
  minutes. The sign-in, sign-up and admin limits are fixed. `GET /health` has no limit.

### Audit log

Each of these actions writes a row to `audit_logs`, in the same transaction as the change. If the
change fails, the row is not written. Read the rows with `GET /admin/audit-logs`.

- Super admin: account created, account status changed, account role changed.
- Workspace: created, deleted, owner changed.
- Members: role changed, removed.
- Invitations: created, cancelled by an admin, accepted (`member_added`). When a member is
  demoted or removed, the invitations this cancels as a side effect get no row of their own.

A row names who did it, who it affected and which workspace. An invitation row holds the email and
role, never the token.

### Debugging

This project includes VS Code debugging configurations for TypeScript development.

#### Quick Start Debugging

1. **Set breakpoints** in your TypeScript files
2. **Open Debug panel** (Cmd+Shift+D)
3. **Select "Debug API with tsx"** from the dropdown
4. **Press F5** to start debugging

#### Debugging Methods

##### Method 1: Direct TypeScript Debugging (Recommended)

Uses tsx to run TypeScript directly without building:

```bash
# VS Code will run this automatically when you press F5
pnpm tsx src/server.ts
```

##### Method 2: Attach to Running Process

For debugging an already running server:

```bash
# Terminal 1: Start server with inspect flag
pnpm tsx --inspect src/server.ts

# Terminal 2: Or use the provided task
# Cmd+Shift+P -> "Tasks: Run Task" -> "pnpm: dev with debugging"
```

Then in VS Code:

1. Select **"Attach to Running Server"** from debug dropdown
2. Press F5 to attach
3. Debugger connects to port 9229

##### Method 3: Command Line Debugging

For debugging without VS Code:

```bash
# Start with Node.js inspector
node --inspect-brk ./node_modules/.bin/tsx src/server.ts

# Chrome DevTools debugging
# 1. Open chrome://inspect
# 2. Click "Open dedicated DevTools for Node"
# 3. Server will pause at first line
```

#### Debugging Features

- **Breakpoints**: Click left of line numbers in VS Code
- **Conditional Breakpoints**: Right-click breakpoint -> "Edit Breakpoint"
- **Logpoints**: Right-click line -> "Add Logpoint" (logs without stopping)
- **Debug Console**: Evaluate expressions while paused
- **Call Stack**: See function call hierarchy
- **Variables**: Inspect local and closure variables

#### Debugging Tips

1. **Profile Name Issue**: Set breakpoints at:

   - `createWorkspace` in `workspaces.handlers.ts` - Check if `profileName` is read from the body
   - The `createDbProfile` call in the same function - See profile creation

2. **Request Debugging**:

   ```typescript
   // Add logpoint or breakpoint here
   console.log('Request body:', req.body)
   console.log('Headers:', req.headers)
   ```

3. **Database Queries**:

   ```typescript
   // Print the SQL of a query without running it
   console.log('SQL:', db.select().from(accounts).toSQL())
   ```

4. **Hot Reload**: Keep debugger attached while making changes - tsx will restart automatically

#### VS Code Debug Configurations

Located in `.vscode/launch.json`:

- **Debug API with tsx**: Direct TypeScript debugging
- **Attach to Running Server**: Attach to existing process on port 9229

Tasks in `.vscode/tasks.json`:

- **pnpm: dev with debugging**: Start server with inspect flag
- **pnpm: build/test/lint**: Other development tasks

## Database Setup

### Database Management

- **View Database**: `pnpm run studio` - Opens Drizzle Kit studio
- **Migrations**: `pnpm run migrate` - Apply pending migrations
- **Seeding**: `pnpm run seed` - Populate with sample data

### Local Development Options

#### Option 1: Supabase CLI (Recommended)

```bash
# Install Supabase CLI
pnpm add -D supabase

# Start local Supabase
supabase start

# Use connection string in .env
# postgresql://postgres:postgres@localhost:54322/postgres
```

Access dashboard at http://localhost:54323

#### Option 2: Docker PostgreSQL

```bash
# Simple setup (only the database; the app runs with pnpm dev)
docker compose up -d db

# Or with custom network
docker network create mynetwork
docker run --network mynetwork --name postgres \
  -e POSTGRES_PASSWORD=example \
  -p 5432:5432 -d postgres:17
```

### Migrations

#### Initial Setup

When running migrations for the first time on a new database:

```bash
pnpm run migrate
```

The foreign-key migration (`0008`) stops with an error, and deletes nothing, if a workspace has no
owner account or two accounts share an email when case is ignored. Fix those rows, then run it
again. It does delete memberships, profiles and invitations that point at a deleted workspace or account.

It also changes every stored account email to lower case.

When the migration stops, `pnpm migrate` only shows exit code 1. drizzle-kit does not print the
reason. To find the rows, run these two checks by hand:

```sql
select uuid from workspaces w where not exists (select 1 from accounts a where a.uuid = w.account_id);
select lower(email) from accounts group by 1 having count(*) > 1;
```

The first lists workspaces with no owner account. The second lists emails shared by more than one
account when case is ignored.

#### Schema Changes

When you modify the schema/models in `src/schema.ts`:

**1. Generate a new migration:**

```bash
pnpm run migrate:create
```

**2. Apply the migration:**

```bash
pnpm run migrate
```

#### Development Workflow

For rapid development, you can push schema changes directly (skips migration files):

```bash
pnpm run migrate:push
```

**⚠️ Warning:** `migrate:push` is for development only - it can cause data loss in production.

### Seeds

The seed script creates a comprehensive multi-tenant test environment with realistic business scenarios.

#### Seed Options

```bash
# Create local accounts only (recommended for development)
pnpm run seed

# Create both local accounts AND Supabase auth users
pnpm run seed --supabase=true
```

#### Test Data Created

**8 Test Accounts:**

- `admin@example.com` - Super Admin (can access admin endpoints)
- `alice@acmecorp.com` - ACME Corp owner with 2 workspaces
- `bob@techstartup.com` - TechStartup owner with 2 workspaces
- `carol@designstudio.com` - Design Studio owner
- `david@acmecorp.com` - ACME employee (user role)
- `emma@techstartup.com` - TechStartup employee (admin/user roles)
- `frank@suspended.com` - Suspended account (testing)
- `grace@inactive.com` - Inactive account (testing)

**5 Realistic Workspaces:**

- "ACME Corp - Main" - Primary business workspace
- "ACME Corp - R&D" - Research & development
- "TechStartup - Development" - Software development
- "TechStartup - Marketing" - Marketing campaigns
- "Design Studio Pro" - Creative workspace

**Multi-tenant Scenarios:**

- Cross-workspace memberships (Alice, Bob, Emma in multiple workspaces)
- Different roles within organizations (admin/user)
- Cross-company collaboration (Emma consulting for ACME)
- Account status variations (active/suspended/inactive)

#### Supabase Integration

For **database/API testing**: Use default `pnpm run seed` (local accounts only)

For **authentication testing**: Use `pnpm run seed --supabase=true` and either:

- Disable email confirmation in Supabase Auth settings (local testing only; see [Invitations](#invitations)), OR
- Manually confirm users in Supabase dashboard after seeding
- Replace test emails with working emails in `src/services/db/seeds/accounts.ts`

#### Development Workspace Setup

After seeding the database, you can create development workspaces for testing:

```bash
# Create a single workspace
pnpm dev:workspace --email=alice@acmecorp.com --name="Test Workspace"

# Create a workspace with a specific profile name
pnpm dev:workspace --email=david@acmecorp.com --name="Client Project" --profile="David Chen"

# Create multiple test workspaces (leave out --name)
pnpm dev:workspace --email=bob@techstartup.com
```

The account owns the new workspace and is its admin.

**Note**: The account email must exist in the database (created during seeding) before creating workspaces.

#### JWT Token Testing

Verify and decode JWT tokens for API development and debugging:

```bash
# Verify a token with full payload information
pnpm token-test --token=<jwt-token> --show-payload --check-expiry

# Decode token without verification (debugging)
pnpm token-test --token=<jwt-token> --decode-only
```

Be sure to update the seeds as new migrations are added.

## Security

### Row Level Security (RLS)

Row-level security (RLS) is a Postgres feature. It hides table rows from a database role unless a
policy allows them. This project turns RLS on for every table and adds no policies, so the
default is "deny".

**What RLS protects here: the Supabase Data API only.** The Data API is the REST interface that
Supabase puts in front of your database. A caller who has your publishable key can reach it
directly. RLS stops that caller from reading or writing rows.

**What RLS does not protect: this API.** The API connects to Postgres as the user in
`DATABASE_URL`, or as `POSTGRES_USER`. That role must own the tables or have `BYPASSRLS`, or RLS
hides every row from it. (Give `pnpm migrate` the same settings, so the role that creates the
tables is the role the API uses.) The API enforces tenancy in application code instead:
`src/middleware/isAuthorized.ts`, `src/helpers/permissions.ts` and the `WHERE` clauses in
`src/handlers/`. A missing check there has no second layer below it.

- `pnpm migrate` applies RLS. Each table in `src/schema.ts` ends with `.enableRLS()`, and CI
  fails if a table does not have it.
- A role sees no rows unless it owns the table or has `BYPASSRLS`. On Supabase, `service_role`
  has `BYPASSRLS`, and `SUPABASE_SECRET_KEY` acts as that role. It reads and writes every row.
  Keep that key on the server and never ship it to a browser or app.
- Auth endpoints (`/auth/v1/*`) are not affected by RLS.

**If your project does not use the Data API, turn it off.** This API never uses it, so for most
projects that is the safer setting. Locally, set `enabled = false` in the `[api]` section of
`supabase/config.toml`. (Removing `public` from `schemas` there does not work: `public` is always
included.) For a hosted project, turn the Data API off in the Supabase dashboard, or stop
exposing the `public` schema to it.

### Rate limits

Each running copy of the app counts requests in its own memory. With more than one instance, every
limit is looser (three instances allow about three times as many requests), and a deploy resets the
counters. A shared store, such as Redis, is the next step once you run more than one instance.

### Supabase Keys

| Variable                       | Purpose                                                                                                                                                  | Used By |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `DATABASE_URL` or `POSTGRES_*` | Drizzle ORM data queries and `pnpm migrate`. `DATABASE_URL` wins when set                                                                                | API     |
| `SUPABASE_PUBLISHABLE_KEY`     | Auth operations (getClaims, signIn)                                                                                                                      | API     |
| `SUPABASE_SECRET_KEY`          | Admin operations (optional). `POST /admin/accounts` needs it to invite the person. Signup needs it to remove the auth user when the account insert fails | API     |

**Key formats (2025+):**

- `sb_publishable_*` - Publishable/anon key for client operations
- `sb_secret_*` - Secret/service role key for admin operations

### Token Verification

This project uses `supabase.auth.getClaims()` for JWT verification instead of the legacy `jwt.verify()` approach.

**Why getClaims()?**

| Old Approach                                | New Approach                     |
| ------------------------------------------- | -------------------------------- |
| `jwt.verify(token, JWT_SECRET)`             | `supabase.auth.getClaims(token)` |
| Required `SUPABASE_AUTH_JWT_SECRET` env var | No secret needed                 |
| Manual dependency on `jsonwebtoken`         | Built into Supabase SDK          |

**How getClaims() works:**

```
┌─────────────────────────────────────────────────────────────┐
│ getClaims(token)                                            │
│                                                             │
│ 1. Decode JWT header → check algorithm                      │
│                                                             │
│ 2. If asymmetric (RS256, new sb_publishable_* keys):        │
│    → Fetch JWKS (public keys) from Supabase                 │
│    → Verify signature locally with Web Crypto API           │
│    → Fast, no network call for verification                 │
│                                                             │
│ 3. If symmetric (HS256, old eyJhbG... keys):                │
│    → Falls back to getUser() server call                    │
│    → Supabase server verifies the token                     │
│    → Still works, just slower                               │
└─────────────────────────────────────────────────────────────┘
```

**Benefits:**

- ✅ No `JWT_SECRET` environment variable needed
- ✅ Local verification with asymmetric keys (faster, no network call)
- ✅ Uses new `SUPABASE_PUBLISHABLE_KEY` format (`sb_publishable_*`)

## Build with docker

```bash
# build the app
pnpm build

# build with docker
docker build . --tag node-express

# or to build with a specific platform
docker build . --tag node-express --platform linux/amd64

# start the docker container with the settings in .env. -e wins over --env-file, so the prod image
# runs in production even when .env says development.
docker run -d -p 4000:4000 --env-file .env -e NODE_ENV=production node-express

# view it running on localhost
curl localhost:4000/health
```

## Import aliases

Aliases can be configured in the import map, defined in package.json#imports.

see: https://github.com/privatenumber/pkgroll#aliases

## Authentication & Authorization

This project uses JWT bearer token for authentication. The claims, id and sub must be set on the token and the token can be verified and decoded using the configured auth provider.

### Sessions

`POST /login` returns an access token, a refresh token and `expiresIn` (seconds). Send the access
token as `Authorization: Bearer <token>`. Before it expires, send the refresh token to
`POST /refresh` as `{ "refreshToken": "..." }`. The reply has the same shape as login. Supabase
rotates refresh tokens, so keep the new one. A 401 with no detail means the refresh token was not
accepted: sign in again. A 503 means Supabase could not be reached: try again later.

Refresh does not check the account status. Every route that needs sign-in does, so a suspended
account's new token is refused there.

Login, signup and refresh each have their own limit of 5 requests per 15 minutes per address.
Login and refresh count only failed requests. Logins and refreshes together, successful or not,
also share a limit of 60 per 15 minutes per address: each one is a Supabase call from the
server's address.

## Permissions

How permissions work.

A resource will have a permission level for each route method based on users role within the workspace. Workspace permissions can be defined in `./src/helpers/permissions.ts`.

Workspace level permissions:
Admin: Highest level of access to all resources within the workspace, except that only the workspace owner, or a SuperAdmin who is an admin of the workspace, can delete the workspace or transfer its ownership. Nobody can demote or remove the owner's membership: the owner stays an admin member until they hand ownership to another admin.
User: Regular user with limited permissions.

Workspace owner: The owner of a workspace is the account in `workspaces.account_id`: the account that created it, or the admin it was last transferred to. The permission map has no owner level. The handlers enforce ownership: `assertActsAsOwner` guards deleting the workspace and transferring it, and the owner's membership cannot be demoted or removed. `PUT /workspaces/:id/owner` moves ownership at once, with no accept step, to an active admin of the workspace. Any other account id gets the same 400. After the transfer the old owner is a normal admin, who can be demoted or removed.

Account level permissions:
SuperAdmin: Has access to all super only resources.

### Adding a route

Register every route directly on `app` (in `src/routes/`) with `isAuthorized`, and add its path and
methods to the map in `src/helpers/permissions.ts`. Startup fails if a route skips `isAuthorized`
or has no entry. Only `GET /health`, `GET /docs` and `GET /openapi.json` may skip it.

Put `validateRequest(...)` after `isAuthorized`, so a caller who may not use a route learns nothing
about its input from a 400. Startup fails for a route that puts it first.

A route that needs sign-in takes `isAuthenticated, checkAccountStatus, isAuthorized`, in that order.
`checkAccountStatus` refuses a suspended or inactive account. Startup fails for a signed-in route
without it.

A public route still goes through `isAuthorized`. Give it an entry that needs no sign-in, as
`/login` and `/signup` have: `{ permissions: {}, authenticated: false }`.

Startup also fails for an `express.Router()` or a sub-app mounted with `app.use`, and for
`app.route(path).all(...)`, because the check cannot see which methods they serve. The check does not cover a handler mounted with `app.use` that
answers requests itself, or a route added after startup.

### Workspace Authorization Pattern

This API authorizes workspace operations against the workspace id in the URL path.

#### The workspace id

A workspace route reads the workspace id from the URL path. The `x-workspace-id` header is
optional. When you send it, it must equal the path id, or the request fails with 400.

```bash
curl -X GET http://localhost:4000/workspaces/123e4567-e89b-12d3-a456-426614174000/members \
  -H "Authorization: Bearer your-jwt-token"
```

The authorization middleware will:

1. Verify the user is authenticated (via JWT)
2. Check the user is a member of the workspace in the path
3. Validate the user has the required role (User/Admin) for the operation

A role/claim is defined when the account is added to the workspace as a member.

1. User - Can access all resources with user permissions.
2. Admin - Can access all resources within the workspace.

### Profile Data Access

Profile data is read and written through workspace context only, so the workspace permissions apply:

- **`GET /me`** - Returns the current user's account and all their profiles across workspaces
- **`GET /workspaces/:id`** - Returns workspace details including all members with their profiles
- **`GET /workspaces/:id/members`** - Returns all workspace members with profile information

This ensures profile data is always accessed with proper workspace authorization.

## Supabase Auth

see the [documentation for more information](https://supabase.com/docs/reference/javascript/auth-api) on how to use Supabase Auth with this project.

## Invitations

A person joins a workspace only when they accept an invitation, signed in with the email it was
sent to. An admin cannot add a person directly.

1. An admin calls `POST /workspaces/:id/members` with `{ "email", "role" }`. This stores a pending
   invitation and returns `{ invitation, token }`. The answer is the same whether or not the email
   has an account.
2. **Your project sends the token to the person.** This API sends no email. Add your email step
   where you call the create endpoint, for example a link such as
   `https://your-app.example/invitations/accept?token=<token>`. The token is returned only once.
3. The person signs in and calls `POST /invitations/accept` with `{ "token" }`. The API compares
   the email in their verified Supabase token with the invitation, in lower case. On a match it
   creates the membership and the profile in one transaction.

An invitation expires after 14 days. A workspace has at most one pending invitation for an email,
and the email of a current member cannot be invited (409). The database stores only the SHA-256
hash of the token.

Removing or demoting an admin cancels the pending invitations they sent. Removing a member also
cancels the pending invitations to that member's email. And an invitation cannot be accepted while
its inviter is not an active admin of the workspace, for example while their account is suspended.
So removing a person, or the admin who invited them, also takes back the way in.

> **Turn on email confirmation in Supabase** (Authentication → Sign In / Providers → Email →
> Confirm email) in every environment where invitations are used. Without it, anybody can sign
> up with an email they do not own, and the email match then proves nothing.

Breaking change: `POST /workspaces/:id/members` used to add an existing account at once. It now
creates an invitation, and the response shape changed.

## CI/CD Database Migrations

Two different jobs, often confused:

**Verification (active).** `verify-migrations` runs on every pull request,
on pushes to `main` and on the `released` release event (a pre-release does not run it). It applies the full migration chain to a throwaway
`postgres:17-alpine` service container — a fresh database per run, starting
from empty. It needs no secrets, so it also runs on forks. This is what
catches a broken or conflicting migration _before_ it reaches anything real.

**Deployment (none).** No workflow applies migrations to a real database or
deploys the app. This template has no environment to deploy to. When you add
one, run `pnpm migrate` against it as a step in your own deploy workflow.

### Using Supabase Branching (Recommended)

For better schema management, use [Supabase branching](https://supabase.com/docs/guides/platform/branching):

- Each branch gets its own DATABASE_URL
- Test migrations safely on preview branches
- Production database remains isolated

## Deployment with DigitalOcean

A docker image can be built and deployed to a [container registry](https://docs.digitalocean.com/products/container-registry/getting-started/quickstart/). We can configure DigitalOcean to deploy the image once the registry updates using their [App Platform](https://docs.digitalocean.com/products/app-platform/)

No workflow in this repository deploys to DigitalOcean. Build the image from the `Dockerfile` and push it with your own pipeline.

### App level environment variables

For information on confguring the app level environment variables see [How to use environment variables in DigitalOcean App Platform](https://docs.digitalocean.com/products/app-platform/how-to/use-environment-variables/)

- `NODE_ENV`: `production`
- `APP_URL`: `https://api.example.com`
- `SUPABASE_URL`: `https://<supabase-id>.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY`: `sb_publishable_abcdefghijklm`
- `CORS_ORIGINS`: `https://app.example.com` (without it, browsers cannot call the API)

Set `DATABASE_URL`, or the settings below. In production the API fails at startup without one
of `DATABASE_URL` or `POSTGRES_PASSWORD`.

TLS: with the settings below and `NODE_ENV=production`, the API uses TLS and checks the server's
certificate against Node's trusted CAs. With `DATABASE_URL`, the URL's `sslmode` decides, and in
production the API and `pnpm migrate` refuse a URL without one (`?sslmode=verify-full`, or
`?sslmode=disable` to turn TLS off on purpose). If your provider signs its certificate with its own
CA (Supabase does), download that CA and set the `NODE_EXTRA_CA_CERTS` environment variable to the
file's path. Do not turn the check off.

- `POSTGRES_HOST`: `<region>.pooler.supabase.com`
- `POSTGRES_USER`: `postgres.<supabase-id>`
- `POSTGRES_PASSWORD`: `example`
- `POSTGRES_DB`: `postgres`
