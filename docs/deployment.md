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

# Run with the values in .env and a database on your machine (local test only)
docker run -d -p 4000:4000 --env-file .env -e NODE_ENV=production \
  --add-host=host.docker.internal:host-gateway \
  -e DATABASE_URL='postgresql://postgres:postgres@host.docker.internal:5432/postgres?sslmode=disable' \
  node-express

# Make sure that it runs
curl localhost:4000/health
```

- `-e NODE_ENV=production` wins over the value in `.env`. The [production rules](#production-configuration) then apply, so a `.env` made for development can stop startup.
- The `.env` from the quick start cannot reach the database as it is. Inside a container, `localhost` is the container, not your machine.
- With `POSTGRES_*`, production also uses TLS, which the local Postgres does not have. The `DATABASE_URL` in the example fixes both.
- `.env` files do not go into the image. Give the values when you start the container.
- The image has a `HEALTHCHECK` that calls `GET /health` on `PORT` (4000 by default). It shows that the app answers, not that the database works.

To deploy, push the image to a registry and run it on your host. For example, [DigitalOcean App Platform](https://docs.digitalocean.com/products/app-platform/) can run an image from its registry.

## Production configuration

Set the variables in the [README configuration table](../README.md#configuration) on your host, with `NODE_ENV=production`. The Docker image already sets `NODE_ENV`. Production adds these rules:

- `SUPABASE_URL` must have a host that ends in `.supabase.co` or `.supabase.in`. For another host, also set `ALLOW_CUSTOM_SUPABASE_HOST=true`.
- The database connection follows the rules in [Database connection](#database-connection).

`APP_URL` is the server address in the OpenAPI document. Production does not serve that document, so you do not have to set it.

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

One workflow, [`.github/workflows/main.yml`](../.github/workflows/main.yml), runs on pull requests and on pushes to `main`.

Its one job, `test-and-build`, runs on Node 22 and 24. It runs lint, the format check, the type check, the build and the tests. Then it applies every migration to an empty Postgres database and fails if a table has no row-level security.

This finds a broken migration before it reaches a real database. The job needs no secrets, so it works on forks.

## Releases

1. Set the new version in `package.json`. The OpenAPI document shows this version.
2. If the release has breaking changes, add them to [Upgrading](upgrading.md).
3. Check that the [slide deck](deck/supabase-express-api.html) still matches the project. Then export the PDF again with Chrome or Chromium headless, from the root of the repo. `chrome` stands for the path of your browser:

   ```bash
   chrome --headless=new --no-pdf-header-footer \
     --print-to-pdf=docs/deck/supabase-express-api.pdf \
     "file://$PWD/docs/deck/supabase-express-api.html"
   ```

4. Publish a GitHub release with a tag such as `v3.0.0`.
