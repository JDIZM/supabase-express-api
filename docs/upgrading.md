# Upgrading

This page lists the breaking changes in each major version, changes in a minor version that a client may notice, and changes for people who use this repository as a template. The [GitHub releases](https://github.com/JDIZM/supabase-express-api/releases) have the full notes.

## v4.1.1

Nothing changes for API clients.

If you use this repository as a template:

- `POSTGRES_HOST` in `.env.example` is now `localhost`.
- `docker-compose.yml` runs only Postgres. The `app` service is gone.
- The Docker image has only the production packages.
- The `typecheck` script is gone. Use `pnpm tsc:check`.

## v4.1.0

See also the [v4.1.0 release notes](https://github.com/JDIZM/supabase-express-api/releases/tag/v4.1.0).

API:

- When the API cannot reach Supabase, or Supabase limits the server's requests, login, refresh, signup, `POST /admin/accounts` and every signed-in route answer 503. Before, most of these answered 401. A client should try again later, and must not sign the person out.
- Signup now answers "Signup received" for a registered email, for an email that a leftover account row holds, and when Supabase will not send another email yet. Before, the last two answered an error, which could show which emails are registered.
- A NUL character in a name or a phone number answers 400.

Your own routes:

- `verifyToken` now throws when Supabase is unavailable. It used to return `null`.
- `isAuthenticated` no longer sets `req.workspaceId`. `isAuthorized` sets it.
- A refused login logs at `warn`. It was `error`.

Nothing else needs a change.

## v4.0.0

See also the [v4.0.0 release notes](https://github.com/JDIZM/supabase-express-api/releases/tag/v4.0.0).

Configuration:

- Set `CORS_ORIGINS` in production. The list of origins in `src/cors.ts` is gone. In production the default is none, so browsers cannot call the API until you set it. See [Configuration](../README.md#configuration).

API:

- `POST /workspaces` answers 201, in the HTTP status and in the `code` field of the body. It was 200.
- `POST /admin/accounts` now creates the user in Supabase and emails them an invitation. It needs `SUPABASE_SECRET_KEY`, email confirmation in Supabase and a page of your app at the Site URL. See [SuperAdmin routes](../README.md#superadmin).
- A blank name, or one with only spaces, answers 400. This applies to the workspace `name` on `POST /workspaces`, `name` on `PATCH /workspaces/:id/profile`, and `fullName` on `POST /signup` and `POST /admin/accounts`.
- A blank `profileName` on `POST /workspaces` is not an error. The profile takes the account's name.
- An unknown route answers 404 with the JSON error body, not Express's HTML page.

Your own routes:

- Startup fails for a signed-in route without `checkAccountStatus` before `isAuthorized`, and for `app.route(path).all(...)`. See [Adding a route](../README.md#adding-a-route).
- `createAuditLog` now takes `(tx, req, data)` and must run inside a transaction. `auditHelpers` is gone. Change your own handlers that write to the audit log. See [`src/services/auditLog.ts`](../src/services/auditLog.ts).
- `new HttpError(...)` needs an error code as its third argument. The `UNPROCESSABLE_ENTITY` (422) and `UNKNOWN_ERROR` codes are gone. Use the `HttpErrors` helpers in [`src/helpers/Http.ts`](../src/helpers/Http.ts) where you can.

Local Supabase:

- [`supabase/config.toml`](../supabase/config.toml) moved from Postgres 15 to 17. An existing local database volume of version 15 does not open on 17. We did not test the steps that follow.

  1. If you need the data, save it before you update, while Supabase still runs on Postgres 15.
  2. CAUTION: Make sure that you saved the data that you need. Then run `supabase stop --no-backup`, which deletes the local database volumes.
  3. Run `supabase start`, then `pnpm migrate`.

Scripts:

- `pnpm dev:workspaces` is gone. Use `pnpm dev:workspace` without `--name`.
- `pnpm dev:workspace` ignores `--role=user`. The account is always an admin of the new workspace.
- `pnpm build:tsc` is gone. Use `pnpm build`.

## v3.0.0

The [v3.0.0 release notes](https://github.com/JDIZM/supabase-express-api/releases/tag/v3.0.0) have all the changes.

Tooling:

- pnpm 12 replaces `onlyBuiltDependencies` with `allowBuilds` in `pnpm-workspace.yaml`. The install stops on a package with an install script that is not in the list.
- The Docker image and the version pins use Node 24. Node 22.13 or newer still works.
- The corepack in older Node releases cannot start pnpm 12. To update it, run `npm install --global corepack@latest`.

Database:

Migration `0008` adds foreign keys and makes account emails unique in any letter case. It changes your data:

- It changes every account email to lower case.
- It deletes memberships, profiles and invitations that point at a workspace or an account that no longer exists.

After it, you cannot delete an account that owns a workspace.

### Before you run migration 0008

The migration stops, and changes nothing, in two cases: a workspace has no owner account, or two accounts have the same email in different letter case. `pnpm migrate` then shows only exit code 1, not the reason. To find the rows, run these queries:

```sql
-- Workspaces with no owner account
select uuid from workspaces w where not exists (select 1 from accounts a where a.uuid = w.account_id);

-- Emails that more than one account has
select lower(email) from accounts group by 1 having count(*) > 1;
```

Correct those rows, then run the migration again. Deploy the new code straight after it.

## v2.0.0

- `POST /workspaces/:id/members` creates an invitation, and the reply has a new shape. Before, it added an existing account at once. See [Invitations](security.md#invitations).
- The [v2.0.0 release notes](https://github.com/JDIZM/supabase-express-api/releases/tag/v2.0.0) list the other changes to the API and to deployments.
