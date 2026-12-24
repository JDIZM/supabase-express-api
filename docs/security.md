# Security

## Sign-in

`POST /login` answers with an access token, a refresh token and `expiresIn` (seconds). Send the access token with each request:

```bash
curl http://localhost:4000/me -H "Authorization: Bearer <access-token>"
```

Before the access token expires, send the refresh token to `POST /refresh` as `{ "refreshToken": "..." }`. The reply has the same shape as login. Supabase changes the refresh token each time, so keep the new one.

- A 401 means that Supabase did not accept the refresh token. Sign in again.
- A 503 means that the API could not reach Supabase, or Supabase refused it for too many requests. Try again later with the same token. Do not sign the person out.

Login, signup and every signed-in route answer 503 for the same reasons. Supabase limits sign-ins and refreshes for each client address, and all of them come from this server's address, so a busy app needs [IP address forwarding](https://supabase.com/docs/guides/auth/rate-limits/ip-forwarding). This API does not do this yet: it needs a code change and a secret key.

Signup has one exception. When Supabase will not send another email yet, it answers "Signup received", so that the reply does not show if an email is registered. A new person then gets no email and must sign up again later. The log has a warning.

Login and refresh do not look at the account status. Every signed-in route does, so a suspended account can get a token but cannot use it.

### How the API reads a token

`isAuthenticated` calls `supabase.auth.getClaims()`. You do not need a JWT secret.

- If your Supabase project signs tokens with an asymmetric key (a private key signs, a public key checks), the API checks the token itself. It gets the public key from Supabase.
- If your project uses the older shared secret (HS256), Supabase checks each token. This works, but it is slower because each check is a network call.

## What signup and login hide

`POST /signup` answers "Signup received" for a new email and for a registered one. `POST /login` answers the same 401 for a wrong password and for an unknown email. This has limits:

- Email confirmation must be on in Supabase. Without it, anyone can sign up with a password they choose and then log in with it. The login works only if the email was new.
- If your app uses the publishable key in a browser, anyone can call Supabase's signup directly, without this API. Supabase's reply is different for a new and a registered email. Keep the key on your server if this matters.
- Login timing is not hidden. A wrong password can take longer for a registered email than for an unknown one. Signup timing is not hidden either.
- While Supabase cannot send email, or its built-in email service refuses the address, or the database is down, a new email gets an error and a registered one does not.

## Roles

| Level | What it can do |
| --- | --- |
| `user` | Read a workspace and its members, and change their own profile in it |
| `admin` | Everything a `user` can do, and manage members and invitations |
| Workspace owner | An admin who can also delete the workspace or give it to another admin |
| SuperAdmin | Use the `/admin` routes. This is a flag on the account, not a workspace role |

The map in [`src/helpers/permissions.ts`](../src/helpers/permissions.ts) says which role each route needs. The map has no owner level, because the handlers make that check.

- The owner is the account that created the workspace, or the admin who last received it.
- Nobody can demote or remove the owner. The owner must first give the workspace to another admin.
- `PUT /workspaces/:id/owner` changes the owner at once. The new owner must be an active admin of the workspace. For any other account id the reply is the same 400.
- After the change, the old owner is a normal admin.
- A SuperAdmin can delete or transfer a workspace only if they are also an admin of it.
- The last active SuperAdmin cannot be demoted, suspended or made inactive.

### The workspace id

The API takes the workspace id from the path, for example `/workspaces/<id>/members`. The `x-workspace-id` header is optional. If you send it, it must be the same as the id in the path, or the reply is 400.

## Invitations

A person joins a workspace only when they accept an invitation. An admin cannot add a person directly.

1. An admin calls `POST /workspaces/:id/members` with `{ "email", "role" }`. The reply is `{ invitation, token }`.
2. Your project sends the token to the person, because this API sends no email for it. For example, email a link to a page of your app with the token in it. The API shows the token only once.
3. The person signs in and calls `POST /invitations/accept` with `{ "token" }`. The email in their Supabase token must match the invited email. The API then creates their membership and profile.

CAUTION: Turn on email confirmation in Supabase wherever you use invitations. It is under Authentication → Sign In / Providers → Email → Confirm email. Without it, anyone can sign up with an email that is not theirs and accept its invitation.

Rules:

- An invitation expires after 14 days.
- An email can have one pending invitation for each workspace. A second one answers 409.
- An invitation for the email of a member answers 409.
- The reply does not show if an email that is not a member has an account.
- The database stores a SHA-256 hash of the token, not the token.
- If you demote or remove an admin, the API cancels the pending invitations they sent.
- If you remove a member, the API also cancels the pending invitations to their email.
- An invitation does not work while the admin who sent it is suspended, inactive or no longer an admin.

## Rate limits

Each limit counts requests from one client address. All of them are in [`src/middleware/rateLimiter.ts`](../src/middleware/rateLimiter.ts).

| Where | Limit in 15 minutes | What counts |
| --- | --- | --- |
| Every route except `GET /health` | 100 | Every request |
| `POST /login` | 5 | Failed requests |
| `POST /refresh` | 5 | Failed requests |
| `POST /signup` | 5 | Every request |
| `POST /login` and `POST /refresh` together | 60 | Every request |
| `/admin/*` | 20 | Failed requests |

For login, refresh and `/admin/*`, a 5xx reply such as 503 is not a failed request, so an outage does not use up the limit. Signup counts every request, so 5 signup tries during an outage also use up its limit. This is accepted.

You can change only the first one, with `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MINUTES`.

If the app is behind a proxy, set `TRUST_PROXY`. Without it, all clients share one address.

Each running copy of the app keeps its own counters in memory. With three copies, a client can send about three times as many requests. A restart sets the counters to zero. If you run more than one copy, use a shared store such as Redis.

## Row-level security

Row-level security (RLS) is a Postgres feature that hides rows from a database role unless a policy allows them. This project turns it on for every table and adds no policies, so the default is "deny".

RLS protects the Supabase Data API, which is a REST interface that Supabase puts in front of your database. Anyone who has your publishable key can call it. RLS stops them from reading or writing rows.

RLS does not protect this API. The API connects as a role that owns the tables or has `BYPASSRLS`. Any other role sees no rows. The API keeps workspaces apart in its own code: `isAuthorized`, the permissions map and the `WHERE` clauses in `src/handlers/`. If one of those checks is missing, nothing below it stops the request.

This API never uses the Data API. If your project does not use it either, turn it off:

- For a local Supabase, set `enabled = false` in the `[api]` section of [`supabase/config.toml`](../supabase/config.toml).
- For a hosted project, turn it off in the Supabase dashboard.

## Supabase keys

| Key | Starts with | Use |
| --- | --- | --- |
| Publishable | `sb_publishable_` | Sign-in and token checks |
| Secret | `sb_secret_` | Create, invite and delete Supabase users |

CAUTION: Keep the secret key on the server. It ignores RLS, so it can read and write every row through the Data API.

## Audit log

The API writes a row to `audit_logs` for each of these actions:

- Accounts: created by a SuperAdmin, status changed, SuperAdmin level changed
- Workspaces: created, deleted, owner changed
- Members: joined, role changed, removed
- Invitations: created, cancelled by an admin

The row and the change are in one transaction, so one never exists without the other. A row says who did it, who or what it affected, and in which workspace. It never holds an invitation token.

If the API cancels invitations because it demoted or removed a member, those invitations get no row of their own.

A SuperAdmin reads the log with `GET /admin/audit-logs`. The API only adds rows, but its database role can also change or delete them.

## What the logs hide

The logger replaces passwords, tokens, cookies, `Authorization` headers, the database password and the Supabase secret key with `[REDACTED]`. It finds them by field name, so it does not hide a secret inside a text message. The list of names is in [`src/helpers/logger.ts`](../src/helpers/logger.ts).

Error replies do not show internal details. An unexpected error answers a plain 500, and the cause goes to the log and to Sentry.

The error text of a failed query can include the values it was sent, such as a name or an email, and that text goes to the log and to Sentry.
