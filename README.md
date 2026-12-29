<p align="center"><img src="docs/assets/logo.svg" alt="supabase-express-api" width="480"></p>

# Supabase Express API

A template for a multi-tenant API: one app that serves many separate workspaces. It uses Node.js, Express and TypeScript. Supabase signs people in, and the data is in Postgres through [Drizzle ORM](https://orm.drizzle.team/).

It is for developers who start a product with teams or customer accounts, and who do not want to write sign-in, roles and invitations again.

**Status:** public and maintained. The [releases](https://github.com/JDIZM/supabase-express-api/releases) list each version, and [Upgrading](docs/upgrading.md) lists the breaking changes.

This template began as the workspace API for a CRM. You can use it without the CRM.

This project is independent. It is not affiliated with Supabase.

For a short tour, see the slide deck: [PDF](docs/deck/supabase-express-api.pdf), or [HTML](docs/deck/supabase-express-api.html) to open on your machine.

What you get:

- Sign-up, login and token refresh with Supabase
- Workspaces with `admin` and `user` roles, and a SuperAdmin level above them
- Invitations: a person joins a workspace only when they accept one
- An audit log of admin, workspace and member changes
- Rate limits for each client address
- OpenAPI docs in the browser at `/docs` (not in production)
- Tests that run the real app on a real Postgres

## Hosting costs

You can [run Supabase locally](docs/database.md#local-supabase) without paying for hosting.

For a small hosted demo, budget **US$5 a month** at December 2026 list prices. This assumes one [DigitalOcean App Platform](https://docs.digitalocean.com/products/app-platform/details/pricing/) shared 512 MiB container and [Supabase Free](https://supabase.com/pricing) for both Postgres and sign-in. The free static site plan cannot run Express.

Free Supabase projects pause after a week of inactivity. For an always-on service, budget for a paid database plan. Check your traffic, container memory and email needs separately. The estimate excludes extra bandwidth, a larger container and paid SMTP.

See [Deployment](docs/deployment.md) for the Docker image, production settings and migration order.

## Quick start

You need:

- Node 24. Node 22.13 or newer also works.
- Docker, to run Postgres
- A [Supabase](https://supabase.com/) project, for sign-in

1. Turn on pnpm with corepack, the tool that installs pnpm. The corepack in older Node releases cannot start pnpm 12, so update it first.

   ```bash
   npm install --global corepack@latest
   corepack enable
   ```

2. Get the code and install the packages.

   ```bash
   git clone https://github.com/JDIZM/supabase-express-api.git
   cd supabase-express-api
   cp .env.example .env
   pnpm install
   ```

3. Edit `.env`:
   - Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` to the values of your Supabase project.

4. Start Postgres.

   ```bash
   docker compose up -d db
   ```

5. Wait about 10 seconds, because a new Postgres is not ready at once. Then create the tables.

   ```bash
   pnpm migrate
   ```

   If `pnpm migrate` fails with exit code 1, Postgres is probably not ready. Wait and run it again. If it fails again, look at the database values in `.env`.

6. Add the sample data.

   ```bash
   pnpm seed
   ```

7. Start the API.

   ```bash
   pnpm dev
   ```

Open <http://localhost:4000/docs> to read and try the routes. The OpenAPI file is at <http://localhost:4000/openapi.json>.

The sample accounts are only in your database, so they cannot sign in. To sign in, create an account with `POST /signup`, or [seed Supabase too](docs/database.md#sample-data). The second way needs an empty database. If email confirmation is on in Supabase, confirm the email before you log in.

To get a SuperAdmin who can sign in, first create an account with `POST /signup`. Then set the flag on that account, with the email in lower case. For the database from the quick start:

```bash
docker compose exec db psql -U postgres -d postgres -c "update accounts set is_super_admin = true where email = 'you@example.com';"
```

## Configuration

The app reads its configuration from environment variables and from `.env`. If both set a variable, the environment wins. A missing or invalid value stops startup with an error message. The message can name the configuration key, not the variable. For example, a bad `POSTGRES_PORT` shows as `db_port`.

These are the variables you are most likely to set:

| Variable | What to set |
| --- | --- |
| `NODE_ENV` | `development`, `production` or `test`. Always required. |
| `SUPABASE_URL` | The URL of your Supabase project. Required in production. |
| `SUPABASE_PUBLISHABLE_KEY` | The publishable key of the project. Always required. |
| `SUPABASE_SECRET_KEY` | The secret key of the project. `POST /admin/accounts` needs it. Sign-up needs it to remove the Supabase user when the account cannot be saved. Keep it on the server. |
| `DATABASE_URL` or `POSTGRES_*` | The database connection. `DATABASE_URL` wins when it is set. Production needs `DATABASE_URL` or `POSTGRES_PASSWORD`. |
| `CORS_ORIGINS` | The browser origins that can call the API, separated by commas. Each one is exact, for example `https://app.example.com`, with no wildcard. In production the default is none, so browsers cannot call the API until you set it. |
| `TRUST_PROXY` | The number of proxies in front of the app, for example `1` behind one load balancer. Without it, the rate limits count all clients behind the proxy as one. |

[`.env.example`](.env.example) shows the other variables, and [`src/config.ts`](src/config.ts) has every rule and default. For production values, see [Deployment](docs/deployment.md#production-configuration).

## How a request is checked

![The path of a request: rate limit, token check, account status check, permission check and input check run before the handler, which uses Drizzle ORM and Postgres. Supabase Auth handles sign-in, errors answer as JSON, and startup fails for a route that skips the permission or account status check.](docs/assets/architecture.svg)

Each request to a signed-in route goes through these steps, in this order:

1. The rate limit counts the request.
2. `isAuthenticated` makes sure that the token is valid.
3. `checkAccountStatus` refuses an account that is suspended or inactive.
4. `isAuthorized` makes sure that the person has the role that the route needs.
5. `validateRequest` makes sure that the input is correct.
6. The handler does the work and sends the reply.

If a step throws an error, `errorHandler` sends the error reply. [AGENTS.md](AGENTS.md#request-flow) has the full rules.

## Routes

The docs page at `/docs` has the input and the replies of each route.

### Public

| Route | What it does |
| --- | --- |
| `POST /signup` | Create an account |
| `POST /login` | Get an access token and a refresh token |
| `POST /refresh` | Swap a refresh token for new tokens |
| `GET /health` | Show that the app is running |

### Your account and workspaces

"Admin" means an admin of that workspace. "Owner" means the workspace owner, or a SuperAdmin who is an admin of that workspace.

| Route | What it does | Who can use it |
| --- | --- | --- |
| `GET /me` | Your account, your workspaces, and your profile and role in each | Signed in |
| `GET /workspaces` | The workspaces you are a member of | Signed in |
| `POST /workspaces` | Create a workspace. Answers 201 | Signed in |
| `GET /workspaces/:id` | One workspace and its members | Member |
| `DELETE /workspaces/:id` | Delete the workspace | Owner |
| `PUT /workspaces/:id/owner` | Make another active admin the owner, at once | Owner |
| `PATCH /workspaces/:id/profile` | Change your profile in the workspace | Member |

### Members and invitations

| Route | What it does | Who can use it |
| --- | --- | --- |
| `GET /workspaces/:id/members` | List the members | Member |
| `POST /workspaces/:id/members` | Invite a person by email. Answers 201 | Admin |
| `PUT /workspaces/:id/members/:memberId/role` | Change a role, but not the owner's | Admin |
| `DELETE /workspaces/:id/members/:memberId` | Remove a member, but not the owner | Admin |
| `GET /workspaces/:id/invitations` | List the pending invitations | Admin |
| `DELETE /workspaces/:id/invitations/:invitationId` | Cancel a pending invitation | Admin |
| `POST /invitations/accept` | Accept an invitation | Signed in with the invited email |

The API does not email workspace invitations. Your project sends the token to the person. See [Invitations](docs/security.md#invitations).

### SuperAdmin

| Route | What it does |
| --- | --- |
| `GET /admin/accounts` | List all accounts |
| `POST /admin/accounts` | Create an account and invite the person by email. Answers 201 |
| `PUT /admin/accounts/:id/role` | Give or remove the SuperAdmin level |
| `PUT /admin/accounts/:id/status` | Set an account to `active`, `inactive` or `suspended` |
| `GET /admin/workspaces` | List all workspaces |
| `GET /admin/memberships` | List all memberships |
| `GET /admin/audit-logs` | List the audit log |
| `GET /admin/audit-logs/stats` | Count the audit log entries |

For `POST /admin/accounts`, Supabase creates the user and emails them an invitation. Before you use this route:

- Set `SUPABASE_SECRET_KEY`.
- Set the Site URL in Supabase to a page of your app. The link in the email signs the person in and opens that page.
- On that page, let the person choose a password with `supabase.auth.updateUser({ password })`. This API has no route for it.
- Turn on email confirmation in Supabase. Without it, anyone who knows the email can take the account before the person accepts.
- Set up your own SMTP server in Supabase to invite people outside your Supabase team. The built-in email service sends only to team members, and only 2 emails an hour.

If the link expires, the person can use a Supabase password reset for that email. A second `POST /admin/accounts` for the same email answers 409.

## Adding a route

1. Define the input schemas in [`src/request-schemas.ts`](src/request-schemas.ts).
2. Add the path and its methods to the map in [`src/helpers/permissions.ts`](src/helpers/permissions.ts).
3. Register the route directly on `app`, in [`src/routes/`](src/routes/). A signed-in route takes `isAuthenticated, checkAccountStatus, isAuthorized`, in that order.
4. Put `validateRequest(...)` after `isAuthorized`. Then a caller who cannot use the route learns nothing about its input.

A public route also goes through `isAuthorized`. Its entry in the map is `{ permissions: {}, authenticated: false }`.

The app looks at every route when it starts. Startup fails for:

- A route without `isAuthorized`, or with no entry in the map. Only `GET /health`, `GET /docs` and `GET /openapi.json` can skip it.
- A signed-in route without `checkAccountStatus` before `isAuthorized`
- A route with `validateRequest` before `isAuthorized`
- An `express.Router()` or a sub-app mounted with `app.use`
- `app.route(path).all(...)`

This does not cover a handler mounted with `app.use` that sends replies itself, or a route added after startup.

## Testing

The tests need a real Postgres. Most tests run the real app on it, with a stand-in for Supabase. Each of those test files creates its own database, applies the migrations and drops the database at the end.

```bash
docker run -d --rm --name api-test-pg -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
pnpm test
```

A new Postgres needs a few seconds to start. If the tests fail with `57P03` or "Connection terminated", run them again.

If the database from the quick start already runs on port 5432, skip the first command. To use another server, set `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER` and `POSTGRES_PASSWORD` in your shell. Use a server that you can throw away.

## More documentation

- [Database](docs/database.md): tables, migrations and sample data
- [Security](docs/security.md): sign-in, roles, invitations, rate limits and the audit log
- [Deployment](docs/deployment.md): Docker, CI, migrations and releases
- [Debugging](docs/debugging.md): debugger, logs and tokens
- [Upgrading](docs/upgrading.md): breaking changes in each major version
- [AGENTS.md](AGENTS.md): code rules for contributors and coding agents

## License

[MIT](LICENSE)
