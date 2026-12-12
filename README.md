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
- 🛡️ **Role-based Permissions** - SuperAdmin, Admin, User, and Owner roles
- 📊 **Database Management** - Migrations, seeding, and Drizzle ORM
- ⚡ **Real-time Development** - Hot reload with tsx and pkgroll
- 📚 **API Documentation** - Interactive Swagger UI with OpenAPI 3.0 specification

### API Endpoints

#### Authentication

- `POST /login` - User authentication
- `POST /signup` - User registration

#### User Profile

- `GET /me` - Current user profile and workspaces

#### Account Management (SuperAdmin only)

- `GET /accounts` - List all accounts
- `POST /accounts` - Create new account
- `GET /accounts/:id` - Get account details
- `PATCH /accounts/:id` - Update account

#### Workspace Management

- `GET /workspaces` - List user workspaces
- `POST /workspaces` - Create new workspace
- `GET /workspaces/:id` - Get workspace details with members
- `PATCH /workspaces/:id` - Update workspace (Admin only)
- `PATCH /workspaces/:id/profile` - Update your profile in workspace
- `DELETE /workspaces/:id` - Delete workspace (Admin only, and only the owner or a SuperAdmin who is an admin of the workspace; other admins get 403)

#### Workspace Members

- `GET /workspaces/:id/members` - List workspace members
- `POST /workspaces/:id/members` - Invite a person by email (Admin only). See [Invitations](#invitations)
- `PUT /workspaces/:id/members/:memberId/role` - Update member role (Admin only; demoting the owner needs the owner or a SuperAdmin who is an admin of the workspace)
- `DELETE /workspaces/:id/members/:memberId` - Remove member (Admin only; removing the owner needs the owner or a SuperAdmin who is an admin of the workspace)
- `GET /workspaces/:id/invitations` - List pending invitations (Admin only)
- `DELETE /workspaces/:id/invitations/:invitationId` - Cancel a pending invitation (Admin only)
- `POST /invitations/accept` - Accept an invitation (any signed-in user with the invited email)

#### Admin Routes (SuperAdmin only)

- `GET /admin/accounts` - List all accounts with pagination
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
   # Database. The API reads these. `pnpm migrate` also accepts a single
   # DATABASE_URL=postgresql://postgres:your-password@localhost:5432/your-database
   POSTGRES_HOST=localhost
   POSTGRES_USER=postgres
   POSTGRES_PASSWORD=your-password
   POSTGRES_DB=your-database

   # Supabase
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_PK=your-public-key
   ```

5. **Initialize database**:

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

   - `workspaces.handlers.ts:17` - Check if profileName is extracted
   - `workspaces.handlers.ts:39` - See profile creation

2. **Request Debugging**:

   ```typescript
   // Add logpoint or breakpoint here
   console.log("Request body:", req.body);
   console.log("Headers:", req.headers);
   ```

3. **Database Queries**:

   ```typescript
   // Enable query logging
   const result = await db.select().from(accounts);
   console.log("SQL:", result.toSQL()); // If using query builder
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
# Simple setup
docker compose up -d

# Or with custom network
docker network create mynetwork
docker run --network mynetwork --name postgres \
  -e POSTGRES_PASSWORD=example \
  -p 5432:5432 -d postgres:15
```

### Migrations

#### Initial Setup

When running migrations for the first time on a new database:

```bash
pnpm run migrate
```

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

# Create a workspace with specific profile name and role
pnpm dev:workspace --email=david@acmecorp.com --name="Client Project" --profile="David Chen" --role=user

# Create multiple test workspaces
pnpm dev:workspaces --email=bob@techstartup.com
```

**Note**: The account email must exist in the database (created during seeding) before creating workspaces.

#### JWT Token Testing

Test and generate JWT tokens for API development and debugging:

```bash
# Generate a test token for development (use actual account ID from seeded data)
pnpm token-test --generate --account-id=<account-uuid> --email=alice@acmecorp.com

# Verify a token with full payload information
pnpm token-test --token=<jwt-token> --show-payload --check-expiry

# Test if your JWT secret works with a token
pnpm token-test --token=<jwt-token> --test-secret

# Decode token without verification (debugging)
pnpm token-test --token=<jwt-token> --decode-only
```

**Note**: Use actual account IDs from your seeded database when generating tokens.

Be sure to update the seeds as new migrations are added.

## Security

### Row Level Security (RLS)

Row-level security (RLS) is a Postgres feature. It hides table rows from a database role unless a
policy allows them. This project turns RLS on for every table and adds no policies, so the
default is "deny".

**What RLS protects here: the Supabase Data API only.** The Data API is the REST interface that
Supabase puts in front of your database. A caller who has your publishable key can reach it
directly. RLS stops that caller from reading or writing rows.

**What RLS does not protect: this API.** The API connects to Postgres as `POSTGRES_USER`. That
role must own the tables or have `BYPASSRLS`, or RLS hides every row from it. (`pnpm migrate`
prefers `DATABASE_URL`, so the role that creates the tables can differ from `POSTGRES_USER`.
Check that they match.) The API enforces tenancy in application code instead:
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

### Supabase Keys

| Variable | Purpose | Used By |
|----------|---------|---------|
| `POSTGRES_*` | Drizzle ORM data queries (`pnpm migrate` prefers `DATABASE_URL`) | API |
| `SUPABASE_PUBLISHABLE_KEY` | Auth operations (getClaims, signIn) | API |
| `SUPABASE_SECRET_KEY` | Admin operations (optional). Signup needs it to remove the auth user when the account insert fails | API |

**Key formats (2025+):**

- `sb_publishable_*` - Publishable/anon key for client operations
- `sb_secret_*` - Secret/service role key for admin operations

Legacy key names (`SUPABASE_PK`, `SUPABASE_ANON_KEY`) are still supported for backward compatibility.

### Token Verification

This project uses `supabase.auth.getClaims()` for JWT verification instead of the legacy `jwt.verify()` approach.

**Why getClaims()?**

| Old Approach | New Approach |
|--------------|--------------|
| `jwt.verify(token, JWT_SECRET)` | `supabase.auth.getClaims(token)` |
| Required `SUPABASE_AUTH_JWT_SECRET` env var | No secret needed |
| Manual dependency on `jsonwebtoken` | Built into Supabase SDK |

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

# or build a specific stage eg dev
docker build . --target dev --tag node-express

# start the docker container with the settings in .env. -e wins over --env-file, so the prod image
# runs in production even when .env says development.
docker run -d -p 4000:4000 --env-file .env -e NODE_ENV=production node-express

# view it running on localhost
curl localhost:4000
```

## Import aliases

Aliases can be configured in the import map, defined in package.json#imports.

see: https://github.com/privatenumber/pkgroll#aliases

## Authentication & Authorization

This project uses JWT bearer token for authentication. The claims, id and sub must be set on the token and the token can be verified and decoded using the configured auth provider.

## Permissions

How permissions work.

A resource will have a permission level for each route method based on users role within the workspace. Workspace permissions can be defined in `./src/helpers/permissions.ts`.

Workspace level permissions:
Admin: Highest level of access to all resources within the workspace, except that only the workspace owner, or a SuperAdmin who is an admin of the workspace, can delete the workspace or demote or remove the owner. Any admin can promote the owner back to admin. A SuperAdmin who is not a member gets 403 on these routes. An owner can demote or remove themself when another admin exists. After that no other admin can delete the workspace until the owner is added back as an admin.
User: Regular user with limited permissions.

Resource level permissions:
Owner: Has access to their own resources. The owner of a workspace is the account in `workspaces.account_id`, the account that created it. Ownership cannot be transferred.

Account level permissions:
SuperAdmin: Has access to all super only resources.

### Adding a route

Register every route directly on `app` (in `src/routes/`) with `isAuthorized`, and add its path and
methods to the map in `src/helpers/permissions.ts`. Startup fails if a route skips `isAuthorized`
or has no entry. Only `GET /health`, `GET /docs` and `GET /openapi.json` may skip it.

A public route still goes through `isAuthorized`. Give it an entry that needs no sign-in, as
`/login` and `/signup` have: `{ permissions: {}, authenticated: false }`.

Startup also fails for an `express.Router()` or a sub-app mounted with `app.use`, because the check
cannot see the routes inside it. The check does not cover a handler mounted with `app.use` that
answers requests itself, or a route added after startup.

### Workspace Authorization Pattern

This API uses a consistent header-based authorization pattern for all workspace-scoped operations.

#### The `x-workspace-id` Header

All requests that operate within a workspace context **must** include the `x-workspace-id` header, even if the workspace ID is already present in the URL path.

**Why use headers instead of just URL parameters?**

- **Consistency**: Single authorization pattern across all endpoints
- **Flexibility**: Supports future endpoints that don't naturally include workspace ID in the URL
- **Security**: Explicit workspace context prevents accidental cross-workspace access
- **Scalability**: Easy to add additional context headers in the future (e.g., `x-project-id`)

**Example:**

```bash
# Even though the workspace ID is in the URL, the header is still required
curl -X GET http://localhost:4000/workspaces/123e4567-e89b-12d3-a456-426614174000/members \
  -H "Authorization: Bearer your-jwt-token" \
  -H "x-workspace-id: 123e4567-e89b-12d3-a456-426614174000"
```

The authorization middleware will:

1. Verify the user is authenticated (via JWT)
2. Check the user is a member of the specified workspace (via header)
3. Validate the user has the required role (User/Admin) for the operation

A role/claim is defined when the account is added to the workspace as a member.

1. User - Can access all resources with user permissions.
2. Admin - Can access all resources within the workspace.

### Profile Data Access

Profile endpoints (`/profiles` and `/profiles/:id`) have been removed to enforce proper workspace-scoped security. Profile data is now accessible only through workspace context:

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

**Verification (active).** `verify-migrations` runs on every pull request
and on pushes to `main`. It applies the full migration chain to a throwaway
`postgres:17-alpine` service container — a fresh database per run, starting
from empty. It needs no secrets, so it also runs on forks. This is what
catches a broken or conflicting migration *before* it reaches anything real.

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
- `SUPABASE_PK`: `abcdefghijklm`

The API reads the database settings below, not `DATABASE_URL`. Without `POSTGRES_PASSWORD` it
fails at startup in production. `DATABASE_URL` is only for `pnpm migrate`.

- `POSTGRES_HOST`: `<region>.pooler.supabase.com`
- `POSTGRES_USER`: `postgres.<supabase-id>`
- `POSTGRES_PASSWORD`: `example`
- `POSTGRES_DB`: `postgres`
