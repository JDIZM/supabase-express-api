import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { vi } from 'vitest'
import {
  accounts,
  profiles,
  workspaceInvitations,
  workspaceMemberships,
  workspaces,
} from '@/schema.ts'

// ---------------------------------------------------------------------------
// The real Express app on a real, empty Postgres database that the real migration chain
// (drizzle/) builds. Only the Supabase client is stubbed: the bearer token IS the account id, so a
// test can act as any account it created, except REJECTED_TOKEN, which fails verification. A token
// "<account id>:<email>" also carries an email claim, as a real Supabase token does.
// ---------------------------------------------------------------------------

// A session as Supabase returns it: the access token is the account id, as above.
const session = (accountId: string) => ({
  data: {
    user: { id: accountId, email: `${accountId}@example.com` },
    session: { access_token: accountId, refresh_token: `refresh:${accountId}`, expires_in: 3600 },
  },
  error: null,
})

vi.mock('@/services/supabase.ts', async () => {
  const { AuthApiError, AuthRetryableFetchError } = await import('@supabase/supabase-js')
  // The error Supabase returns when it cannot be reached.
  const unreachable = {
    data: { user: null, session: null },
    error: new AuthRetryableFetchError('fetch failed', 0),
  }
  // The error Supabase returns when this server has sent it too many requests.
  const busy = {
    data: { user: null, session: null },
    error: new AuthApiError('Request rate limit reached', 429, 'over_request_rate_limit'),
  }
  // SUPABASE_DOWN and SUPABASE_BUSY, sent as a password or a token, act as those two failures.
  const failures: Record<string, typeof unreachable | typeof busy> = {
    [SUPABASE_DOWN]: unreachable,
    [SUPABASE_BUSY]: busy,
  }
  return {
    supabase: {
      auth: {
        // The rejected token also returns claims, so a verifier that ignores the error lets it in.
        getClaims: async (token: string) =>
          failures[token] ?? {
            data: { claims: { sub: token.split(':')[0], email: token.split(':')[1] } },
            error:
              token === REJECTED_TOKEN ? new AuthApiError('invalid JWT', 403, 'bad_jwt') : null,
          },
      },
    },
    // /login, /refresh and /signup reach these. Nothing reaches the network.
    createAuthClient: () => ({
      auth: {
        // CORRECT_PASSWORD signs in; the email's local part is the account id.
        signInWithPassword: async ({ email, password }: { email: string; password: string }) =>
          failures[password] ??
          (password === CORRECT_PASSWORD
            ? session(email.split('@')[0]!)
            : {
                data: { user: null, session: null },
                error: new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'),
              }),
        // A token "refresh:<account id>" refreshes; any other carries Supabase's error text.
        refreshSession: async ({ refresh_token }: { refresh_token: string }) =>
          failures[refresh_token] ??
          (refresh_token.startsWith('refresh:')
            ? session(refresh_token.slice('refresh:'.length))
            : {
                data: { user: null, session: null },
                error: new AuthApiError(
                  'Invalid Refresh Token: Refresh Token Not Found',
                  400,
                  'refresh_token_not_found'
                ),
              }),
        // A test sets the reply with supabaseStub.signUp.mockResolvedValueOnce(...).
        signUp: (args: unknown) => supabaseStub.signUp(args),
      },
    }),
    // Signup and admin create delete a new Supabase user when its accounts insert fails: read
    // deleteUser's calls. Admin create calls createUser, then inviteUserByEmail.
    getSupabaseAdmin: () => ({
      auth: {
        admin: {
          deleteUser: supabaseStub.deleteUser,
          createUser: (attributes: { email: string }) => supabaseStub.createUser(attributes),
          inviteUserByEmail: (email: string) => supabaseStub.inviteUserByEmail(email),
        },
      },
    }),
  }
})

export const supabaseStub = {
  signUp: vi.fn(async (_args: unknown): Promise<unknown> => ({
    data: {},
    error: new Error('stubbed'),
  })),
  deleteUser: vi.fn(async (id: string) => {
    for (const [email, userId] of supabaseUsers) if (userId === id) supabaseUsers.delete(email)
    return { error: null }
  }),
  // Like Supabase: a new email gets a new user id; an email it already has, confirmed or not, is
  // refused with email_exists. A test sets other replies with mockResolvedValueOnce.
  createUser: vi.fn(async ({ email }: { email: string }): Promise<unknown> => {
    if (supabaseUsers.has(email)) {
      const { AuthApiError } = await import('@supabase/supabase-js')
      return {
        data: { user: null },
        error: new AuthApiError(
          'A user with this email address has already been registered',
          422,
          'email_exists'
        ),
      }
    }
    const id = randomUUID()
    supabaseUsers.set(email, id)
    return { data: { user: { id, email } }, error: null }
  }),
  inviteUserByEmail: vi.fn(async (email: string): Promise<unknown> => ({
    data: { user: { id: supabaseUsers.get(email), email } },
    error: null,
  })),
}

// Supabase users by email, for the createUser stub. deleteUser removes one.
const supabaseUsers = new Map<string, string>()

export const REJECTED_TOKEN = 'rejected-token'
export const CORRECT_PASSWORD = 'correct-password'
export const SUPABASE_DOWN = 'supabase-down'
export const SUPABASE_BUSY = 'supabase-busy'

type App = (typeof import('@/app.ts'))['app']
type Db = (typeof import('@/services/db/drizzle.ts'))['db']

const connection = {
  host: process.env.POSTGRES_HOST || 'localhost',
  port: Number(process.env.POSTGRES_PORT || 5432),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
}

/** Create an empty database. drop() removes it, with any connection still open. */
export async function createDatabase() {
  const admin = new pg.Client({ ...connection, database: 'postgres' })
  try {
    await admin.connect()
  } catch (err) {
    throw new Error(
      `These tests need Postgres at ${connection.host}:${connection.port} (set POSTGRES_HOST, ` +
        'POSTGRES_PORT, POSTGRES_USER, POSTGRES_PASSWORD). Start one with: docker run -d --rm ' +
        '-p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine. ' +
        `Cause: ${(err as NodeJS.ErrnoException).code || (err as Error).message}`,
      { cause: err }
    )
  }

  const database = `test_${randomUUID().replaceAll('-', '')}`
  await admin.query(`create database ${database}`)

  return {
    database,
    connection: { ...connection, database },
    drop: async () => {
      await admin.query(`drop database ${database} with (force)`)
      await admin.end()
    },
  }
}

/**
 * Create an empty database, apply every migration, then import the app against it.
 * Call once per test file (beforeAll), and call stop() in afterAll.
 */
export async function startApp(
  // App settings for this test file, e.g. { RATE_LIMIT_MAX: '2' }. Anything left out uses its default.
  settings: Record<string, string> = {}
): Promise<{ app: App; db: Db; stop: () => Promise<void> }> {
  const { database, drop, connection: target } = await createDatabase()

  const client = new pg.Client(target)
  await client.connect()
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  })
  await client.end()

  // Set every connection variable, so a developer's .env (loaded by src/config.ts) cannot point
  // the app at a different server from the one that holds this database.
  Object.assign(process.env, {
    POSTGRES_HOST: connection.host,
    POSTGRES_PORT: String(connection.port),
    POSTGRES_USER: connection.user,
    POSTGRES_PASSWORD: connection.password,
    POSTGRES_DB: database,
    // The app would use a DATABASE_URL from the shell in place of the settings above.
    DATABASE_URL: '',
    // Required by src/config.ts; never used, because the Supabase client is stubbed above.
    SUPABASE_PUBLISHABLE_KEY: 'stubbed',
    // Empty means the default, so a developer's own CORS or rate-limit settings cannot change the tests.
    CORS_ORIGINS: '',
    RATE_LIMIT_MAX: '',
    RATE_LIMIT_WINDOW_MINUTES: '',
    ...settings,
  })

  const { app } = await import('@/app.ts')
  const { db } = await import('@/services/db/drizzle.ts')

  // A test file that imports an app module at the top loads src/config.ts (and .env) before this
  // function runs, and the app then uses that database. Stop before a test writes to it.
  const { rows } = await db.$client.query('select current_database() as name')
  if (rows[0]?.name !== database) {
    await db.$client.end()
    await drop()
    throw new Error(
      `The app is connected to database "${rows[0]?.name}", not the test database "${database}". ` +
        'Import app modules inside the test (after startApp), never at the top of the file.'
    )
  }

  return {
    app,
    db,
    stop: async () => {
      await db.$client.end()
      await drop()
    },
  }
}

export const bearer = (accountId: string, email?: string): string =>
  `Bearer ${email ? `${accountId}:${email}` : accountId}`

export async function createAccount(
  db: Db,
  { email = `${randomUUID()}@example.com`, isSuperAdmin = false } = {}
): Promise<string> {
  const [account] = await db
    .insert(accounts)
    .values({ fullName: 'Test User', email, isSuperAdmin })
    .returning()
  return account!.uuid
}

/** A workspace with the given account as its first admin. */
export async function createWorkspace(db: Db, adminId: string): Promise<string> {
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: 'Test Workspace', accountId: adminId })
    .returning()
  await addMember(db, workspace!.uuid, adminId, 'admin')
  return workspace!.uuid
}

/** A membership and its profile, as accepting an invitation creates them. Returns the membership id. */
export async function addMember(
  db: Db,
  workspaceId: string,
  accountId: string,
  role: 'admin' | 'user'
): Promise<string> {
  const [membership] = await db
    .insert(workspaceMemberships)
    .values({ workspaceId, accountId, role })
    .returning()
  await db.insert(profiles).values({ name: 'Test Profile', workspaceId, accountId })
  return membership!.uuid
}

/**
 * A pending invitation written straight to the database, so a race test spends its requests on the
 * race. Returns the token to accept it with and the invitation id.
 */
export async function createPendingInvitation(
  db: Db,
  { workspaceId, email, createdBy }: { workspaceId: string; email: string; createdBy: string }
): Promise<{ token: string; id: string }> {
  const token = randomBytes(32).toString('base64url')
  const [row] = await db
    .insert(workspaceInvitations)
    .values({
      workspaceId,
      email,
      role: 'user',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      createdBy,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    })
    .returning()
  return { token, id: row!.uuid }
}

/** A workspace with an owner (admin), a second admin and a user-role member. */
export async function createWorkspaceWithAdminsAndMember(db: Db) {
  const owner = await createAccount(db)
  const workspaceId = await createWorkspace(db, owner)
  const otherAdmin = await createAccount(db)
  await addMember(db, workspaceId, otherAdmin, 'admin')
  const member = await createAccount(db)
  const memberId = await addMember(db, workspaceId, member, 'user')
  return { owner, otherAdmin, member, memberId, workspaceId }
}
