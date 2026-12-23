# Deployment

This template does not deploy itself. No workflow applies migrations to a real database or releases the app. You add those steps for your own host.

For each deploy:

1. Back up the database.
2. Run `pnpm migrate` against it.
3. Deploy the new code straight after.

## Docker

The [`Dockerfile`](../Dockerfile) builds the app and makes a production image. The image runs as a user without root rights, and `NODE_ENV` is `production`.

```bash
# Build
docker build . --tag node-express

# Build for a specific platform
docker build . --tag node-express --platform linux/amd64

# Run with the values in .env
docker run -d -p 4000:4000 --env-file .env -e NODE_ENV=production node-express

# Make sure that it runs
curl localhost:4000/health
```

- `-e NODE_ENV=production` wins over the value in `.env`. The [production rules](#production-configuration) then apply, so a `.env` made for development can stop startup.
- Inside a container, `localhost` is the container. Set the database host to an address that the container can reach.
- `.env` files do not go into the image. Give the values when you start the container.
- The image has a `HEALTHCHECK` that calls `GET /health` on `PORT` (4000 by default). It shows that the app answers, not that the database works.

To deploy, push the image to a registry and run it on your host. For example, [DigitalOcean App Platform](https://docs.digitalocean.com/products/app-platform/) can run an image from its registry.

## Production configuration

Set these on your host:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `APP_URL` | The public URL of the API |
| `SUPABASE_URL` | Your project URL. The host must end in `.supabase.co` or `.supabase.in`. For another host, also set `ALLOW_CUSTOM_SUPABASE_HOST=true` |
| `SUPABASE_PUBLISHABLE_KEY` | The publishable key |
| `SUPABASE_SECRET_KEY` | The secret key. See the [README](../README.md#configuration) for what needs it |
| `CORS_ORIGINS` | The origins of your web apps. Without it, browsers cannot call the API |
| `TRUST_PROXY` | The number of proxies in front of the app |
| `DATABASE_URL` or `POSTGRES_*` | See [Database connection](#database-connection) |

To send errors to Sentry, set `SENTRY_DSN` and `FEATURE_FLAG_SENTRY_PRODUCTION=true`. `SENTRY_SAMPLE_RATE` is the share of requests that Sentry traces, from `0` to `1`. The default is `0.1`.

In production the app does not serve `/docs` or `/openapi.json`.

### Database connection

Startup fails in production if both `DATABASE_URL` and `POSTGRES_PASSWORD` are missing.

- With `DATABASE_URL`, the URL must have an `sslmode`. Use `?sslmode=verify-full`. To turn encryption off on purpose, use `?sslmode=disable`.
- With `POSTGRES_*`, the app always uses TLS (an encrypted connection) and checks the certificate of the server.

Some providers, such as Supabase, sign the certificate with their own authority. Download that certificate and set `NODE_EXTRA_CA_CERTS` to the path of the file. Do not turn the check off.

## Migrations

`pnpm migrate` needs only the database variables, not the Supabase ones. In production it follows the same `sslmode` and TLS rules as the app. [Database](database.md#migrations) explains how to write a migration.

Before you run a migration in production:

- Test it on another database first.
- Read the SQL. Look for `DROP`, `TRUNCATE` and `DELETE`.
- Make sure that you can restore the backup.

Drizzle has no rollback command. To undo a change, write a new migration that reverses it, or restore the backup.

If you use [Supabase branching](https://supabase.com/docs/guides/platform/branching), you can test a migration on a preview branch, away from the production database.

## CI

One workflow, [`.github/workflows/main.yml`](../.github/workflows/main.yml), runs on pull requests, on pushes to `main` and when you publish a release. A pre-release does not start it.

| Job | What it does |
| --- | --- |
| `test-and-build` | Runs lint, the format check, the type check, the build and the tests, on Node 22 and 24 |
| `verify-migrations` | Applies every migration to a new, empty Postgres. Then it fails if a table has no row-level security |

`verify-migrations` finds a broken migration before it reaches a real database. Neither job needs secrets, so both work on forks.

## Releases

1. Set the new version in `package.json`. The OpenAPI document shows this version.
2. If the release has breaking changes, add them to [Upgrading](upgrading.md).
3. Publish a GitHub release with a tag such as `v3.0.0`. CI runs again on the release.
