# Database

The data is in Postgres. [`src/schema.ts`](../src/schema.ts) defines the tables with Drizzle ORM.

## Tables

| Table | What it holds |
| --- | --- |
| `accounts` | One row for each person: name, email, status and the SuperAdmin flag |
| `workspaces` | The tenants. Each one has an owner account |
| `profiles` | The name of a person inside one workspace |
| `workspace_memberships` | Who is in which workspace, with the role `admin` or `user` |
| `workspace_invitations` | Invitations: pending, accepted, cancelled or expired |
| `audit_logs` | Who did what. See [Audit log](security.md#audit-log) |

### Foreign keys

- If you delete a workspace, Postgres also deletes its memberships, profiles and invitations.
- If you delete an account, Postgres also deletes its memberships, its profiles and the invitations it sent.
- You cannot delete an account that owns a workspace.
- `audit_logs` has no foreign keys, so its rows stay after the rows they describe are gone.

### Emails

The API stores account emails in lower case. An email is unique in any letter case, so `Ann@example.com` and `ann@example.com` cannot both have an account. If you write your own query, compare with `lower(accounts.email)`.

## Connection

The app and `pnpm migrate` use `DATABASE_URL` when it is set. If it is not set, they use the `POSTGRES_*` variables. Give both the same values, so that the role that creates the tables is the role that the app uses. [Row-level security](security.md#row-level-security) explains why.

For the encryption rules in production, see [Database connection](deployment.md#database-connection).

### Local Supabase

You can run Supabase on your machine in place of the Postgres container. Install the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), then start it from the root of the project:

```bash
supabase start
```

The ports are in [`supabase/config.toml`](../supabase/config.toml). Set these values in `.env`:

```bash
DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres
SUPABASE_URL=http://127.0.0.1:54321
```

Also set `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` to the keys that `supabase status` shows.

The dashboard is at <http://localhost:54323>. Email confirmation is on, and the confirmation emails do not leave your machine. Read them in the local mail viewer at <http://localhost:54324>.

## Migrations

The migration files are in `drizzle/`. To apply the ones that are pending:

```bash
pnpm migrate
```

When you change `src/schema.ts`:

1. Create the migration file.

   ```bash
   pnpm migrate:create
   ```

2. Read the new SQL file in `drizzle/`.
3. Apply it with `pnpm migrate`.
4. If the sample data needs the change, update [`src/services/db/seeds/accounts.ts`](../src/services/db/seeds/accounts.ts).

End each new table with `.enableRLS()`. CI fails if a table does not have row-level security.

CAUTION: Use `pnpm migrate:push` only on a development database. It changes the tables directly, with no migration file, and can delete data.

If a migration stops with an error, `pnpm migrate` shows only exit code 1. For migration `0008`, see [Upgrading](upgrading.md#before-you-run-migration-0008).

To look at the data in a browser, run `pnpm studio`.

## Sample data

Run the seed once, on an empty database:

```bash
pnpm seed
```

It creates 8 accounts and 5 workspaces. `admin@example.com` is the SuperAdmin. The others cover both roles, people in more than one workspace, and one suspended and one inactive account. The full list is in [`src/services/db/seeds/accounts.ts`](../src/services/db/seeds/accounts.ts).

These accounts are only in your database, so they cannot sign in. To also create the users in Supabase, do these steps.

1. In `src/services/db/seeds/accounts.ts`, replace the emails with emails that you can read. Each email appears in more than one place, so replace all of them. The file also holds the passwords of the sample accounts: on a hosted Supabase project, change them too.
2. If the database already has data, empty it. Also delete the users with these emails in Supabase: the seed does not link an account to a user that is already there. For the database from the quick start:

   CAUTION: The first command deletes all data in the local database.

   ```bash
   docker compose down -v
   docker compose up -d db
   ```

3. Wait a few seconds for Postgres to start. Then create the tables. If `pnpm migrate` fails with exit code 1, run it again.

   ```bash
   pnpm migrate
   ```

4. On a hosted project, turn off email confirmation in Supabase, or set up your own SMTP server. Supabase's built-in email service sends only to members of your Supabase team, and only 2 emails an hour. The seed logs an error for each user that Supabase refuses, skips that user, and still ends with "seed completed".
5. Run the seed.

   ```bash
   pnpm seed --supabase=true
   ```

6. If email confirmation is on, confirm each user. If you turned it off in step 4, turn it on again: `POST /admin/accounts` depends on it (see the [README](../README.md#superadmin)).

### More workspaces

To add a workspace to an account that is already in the database:

```bash
# One workspace
pnpm dev:workspace --email=alice@acmecorp.com --name="Test Workspace"

# One workspace, with a name for the profile
pnpm dev:workspace --email=david@acmecorp.com --name="Client Project" --profile="David Chen"

# Four sample workspaces
pnpm dev:workspace --email=bob@techstartup.com
```

The account owns the new workspace and is its admin.
