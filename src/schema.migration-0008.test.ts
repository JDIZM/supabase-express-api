import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { createDatabase } from '@/test-support/real-app.ts'

// Migration 0008 (lower-case emails, orphan clean-up, foreign keys) on a database that already
// holds data. Every other test migrates an empty database.

const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url))

/** Copies of the migrations that end at 0007 and at 0008, so a later migration cannot reach here. */
let upTo0007: string
let upTo0008: string

async function copyMigrationsUpTo(last: number) {
  const folder = await mkdtemp(join(tmpdir(), `migrations-000${last}-`))
  await cp(MIGRATIONS, folder, { recursive: true })
  const journalPath = join(folder, 'meta', '_journal.json')
  const journal = JSON.parse(await readFile(journalPath, 'utf8'))
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= last)
  await writeFile(journalPath, JSON.stringify(journal))
  return folder
}

beforeAll(async () => {
  upTo0007 = await copyMigrationsUpTo(7)
  upTo0008 = await copyMigrationsUpTo(8)
})

afterAll(async () => {
  for (const folder of [upTo0007, upTo0008]) {
    if (folder) await rm(folder, { recursive: true, force: true })
  }
})

/** A fresh database migrated to 0007. */
async function databaseAt0007() {
  const { connection, drop } = await createDatabase()
  const client = new pg.Client(connection)
  const stop = async () => {
    await client.end()
    await drop()
  }
  try {
    await client.connect()
    await migrate(drizzle(client), { migrationsFolder: upTo0007 })
  } catch (err) {
    await stop()
    throw err
  }
  return {
    client,
    migrateTo0008: () => migrate(drizzle(client), { migrationsFolder: upTo0008 }),
    stop,
  }
}

async function insert(client: pg.Client, table: string, row: Record<string, string>) {
  const columns = Object.keys(row)
  const { rows } = await client.query(
    `insert into ${table} (${columns}) values (${columns.map((_, i) => `$${i + 1}`)}) returning uuid`,
    Object.values(row)
  )
  return rows[0].uuid as string
}

const account = (client: pg.Client, email: string) =>
  insert(client, 'accounts', { full_name: 'Old Account', email })

/** A membership, a profile and an invitation that link one workspace and one account. */
async function insertLinkedRows(client: pg.Client, workspaceId: string, accountId: string) {
  return {
    membership: await insert(client, 'workspace_memberships', {
      workspace_id: workspaceId,
      account_id: accountId,
      role: 'user',
    }),
    profile: await insert(client, 'profiles', {
      name: 'Old Profile',
      workspace_id: workspaceId,
      account_id: accountId,
    }),
    invitation: await insert(client, 'workspace_invitations', {
      workspace_id: workspaceId,
      created_by: accountId,
      email: `${randomUUID()}@example.com`,
      role: 'user',
      token_hash: randomUUID(),
      expires_at: '2030-01-01',
    }),
  }
}

/**
 * Rows as they could be before there were foreign keys: mixed-case emails, rows that link a real
 * workspace and account, and orphans of a deleted account and of a deleted workspace.
 */
async function insertOldData(client: pg.Client) {
  const owner = await account(client, 'Owner@Example.com')
  const member = await account(client, 'member@EXAMPLE.COM')
  const workspaceId = await insert(client, 'workspaces', { name: 'Kept', account_id: owner })
  const kept = await insertLinkedRows(client, workspaceId, member)
  await insertLinkedRows(client, workspaceId, randomUUID())
  await insertLinkedRows(client, randomUUID(), member)
  return { kept }
}

const select = async (client: pg.Client, query: string) => (await client.query(query)).rows

const foreignKeys = async (client: pg.Client) =>
  (await select(client, "select conname from pg_constraint where contype = 'f'")).map(
    (row) => row.conname
  )

const indexes = async (client: pg.Client) =>
  (
    await select(
      client,
      "select indexname from pg_indexes where schemaname = 'public' order by indexname"
    )
  ).map((row) => row.indexname)

/** Everything 0008 could change. */
const snapshot = async (client: pg.Client) => ({
  accounts: await select(client, 'select * from accounts order by uuid'),
  workspaces: await select(client, 'select * from workspaces order by uuid'),
  memberships: await select(client, 'select * from workspace_memberships order by uuid'),
  profiles: await select(client, 'select * from profiles order by uuid'),
  invitations: await select(client, 'select * from workspace_invitations order by uuid'),
  foreignKeys: await foreignKeys(client),
  indexes: await indexes(client),
  applied: await select(client, 'select hash from drizzle.__drizzle_migrations order by id'),
})

describe('given old data with orphaned rows and mixed-case emails, when 0008 runs', () => {
  let database: Awaited<ReturnType<typeof databaseAt0007>>
  let kept: Awaited<ReturnType<typeof insertOldData>>['kept']

  beforeAll(async () => {
    database = await databaseAt0007()
    ;({ kept } = await insertOldData(database.client))
    await database.migrateTo0008()
  })

  afterAll(async () => {
    await database?.stop()
  })

  it.each([
    ['workspace_memberships', 'membership'],
    ['profiles', 'profile'],
    ['workspace_invitations', 'invitation'],
  ] as const)('then %s loses its orphans and keeps its valid row', async (table, key) => {
    expect(await select(database.client, `select uuid from ${table}`)).toEqual([
      { uuid: kept[key] },
    ])
  })

  it('then every email is lower case', async () => {
    expect(await select(database.client, 'select email from accounts order by email')).toEqual([
      { email: 'member@example.com' },
      { email: 'owner@example.com' },
    ])
  })

  it('then the seven foreign keys exist', async () => {
    expect(await foreignKeys(database.client)).toEqual(
      expect.arrayContaining([
        'profiles_workspace_id_workspaces_uuid_fk',
        'profiles_account_id_accounts_uuid_fk',
        'workspace_invitations_workspace_id_workspaces_uuid_fk',
        'workspace_invitations_created_by_accounts_uuid_fk',
        'workspace_memberships_workspace_id_workspaces_uuid_fk',
        'workspace_memberships_account_id_accounts_uuid_fk',
        'workspaces_account_id_accounts_uuid_fk',
      ])
    )
  })

  it('then the case-sensitive email constraint is gone', async () => {
    expect(
      await select(
        database.client,
        "select conname from pg_constraint where conname = 'accounts_email_unique'"
      )
    ).toEqual([])
  })

  it('then profiles.account_id has no default', async () => {
    expect(
      await select(
        database.client,
        "select column_default from information_schema.columns where table_name = 'profiles' and column_name = 'account_id'"
      )
    ).toEqual([{ column_default: null }])
  })

  it('then the case-insensitive email index exists', async () => {
    expect(await indexes(database.client)).toContain('accounts_email_lower_unique')
  })
})

// The message is asserted: without its check, 0008 would still fail later, on the index or the
// foreign key, with an error that does not tell the person what to fix.
it.each([
  {
    given: 'two accounts whose emails differ only in case',
    message: 'belong to more than one account when case is ignored',
    arrange: async (client: pg.Client) => {
      await account(client, 'Mixed@x.com')
      await account(client, 'mixed@x.com')
    },
  },
  {
    given: 'a workspace whose owner account is missing',
    message: 'have an account_id with no account',
    arrange: async (client: pg.Client) => {
      await insert(client, 'workspaces', { name: 'Ownerless', account_id: randomUUID() })
    },
  },
])(
  'given $given, when 0008 runs, then it stops and nothing changes',
  async ({ message, arrange }) => {
    const { client, migrateTo0008, stop } = await databaseAt0007()
    onTestFinished(stop)
    await insertOldData(client)
    await arrange(client)
    const before = await snapshot(client)

    await expect(migrateTo0008()).rejects.toMatchObject({
      cause: { message: expect.stringContaining(message) },
    })

    expect(await snapshot(client)).toEqual(before)
  }
)
