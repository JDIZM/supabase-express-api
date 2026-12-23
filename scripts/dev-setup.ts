/**
 * Development Setup Script
 *
 * Creates additional workspaces for existing accounts in the database.
 * This is meant to be used AFTER running the seed script.
 *
 * Differences from seed.ts:
 * - seed.ts: Creates initial accounts, workspaces, and memberships (run once)
 * - dev-setup.ts: Creates additional workspaces for existing accounts (run anytime)
 *
 * Usage:
 * - Run seed first: `pnpm seed`
 * - Then add workspaces: `pnpm dev:workspace --email=alice@acmecorp.com --name="New Project"`
 */
import { createMembership } from '@/handlers/memberships/memberships.methods.ts'
import { createDbProfile } from '@/handlers/profiles/profiles.methods.ts'
import { createDbWorkspace } from '@/handlers/workspaces/workspaces.methods.ts'
import { logger } from '@/helpers/index.ts'
import { accounts, type AccountSelectType } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { sql } from 'drizzle-orm'

interface CreateWorkspaceOptions {
  accountEmail: string
  workspaceName: string
  profileName?: string
}

async function findAccountByEmail(email: string): Promise<AccountSelectType | null> {
  const [account] = await db
    .select()
    .from(accounts)
    .where(sql`lower(${accounts.email}) = ${email.toLowerCase()}`)
    .limit(1)
  return account || null
}

/** The account is the owner, so it gets the admin role: without one, nobody could manage it. */
async function createWorkspaceForAccount(options: CreateWorkspaceOptions): Promise<void> {
  const { accountEmail, workspaceName, profileName } = options

  logger.info(`Creating workspace "${workspaceName}" for account: ${accountEmail}`)

  // Find the account
  const account = await findAccountByEmail(accountEmail)
  if (!account) {
    throw new Error(`Account with email ${accountEmail} not found`)
  }

  await db.transaction(async (tx) => {
    const workspace = await createDbWorkspace(
      {
        name: workspaceName,
        description: `Development workspace: ${workspaceName}`,
        accountId: account.uuid,
      },
      tx
    )
    await createDbProfile(
      {
        name: profileName || account.fullName?.split(' ')[0] || 'Dev User',
        workspaceId: workspace.uuid,
        accountId: account.uuid,
      },
      tx
    )
    await createMembership(workspace.uuid, account.uuid, 'admin', tx)
  })

  logger.info(`✓ Created workspace: ${workspaceName}`)
}

async function createMultipleWorkspaces(
  accountEmail: string,
  workspaceConfigs: Array<{ name: string; profileName?: string }>
): Promise<void> {
  logger.info(`Creating ${workspaceConfigs.length} workspaces for ${accountEmail}`)

  for (const config of workspaceConfigs) {
    try {
      await createWorkspaceForAccount({
        accountEmail,
        workspaceName: config.name,
        profileName: config.profileName,
      })
    } catch (error) {
      logger.error(`Failed to create workspace "${config.name}": ${error}`)
      throw error
    }
  }

  logger.info(`✓ Successfully created all workspaces for ${accountEmail}`)
}

function parseArguments(args: string[]): Record<string, string> {
  const options: Record<string, string> = {}

  for (const arg of args) {
    // Skip if not a flag
    if (!arg.startsWith('--')) continue

    // Remove leading dashes
    const cleanArg = arg.replace(/^-+/, '')

    // Split by first equals sign to handle values with equals signs
    const equalIndex = cleanArg.indexOf('=')
    if (equalIndex === -1) continue

    const key = cleanArg.substring(0, equalIndex)
    const value = cleanArg.substring(equalIndex + 1)

    // Remove surrounding quotes if present
    const trimmedValue = value.replace(/^['"]|['"]$/g, '')

    if (key && trimmedValue) {
      options[key] = trimmedValue
    }
  }

  return options
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)

  if (args.length === 0) {
    logger.info('Usage examples:')
    logger.info('  # Create single workspace')
    logger.info("  pnpm dev:workspace --email=alice@acmecorp.com --name='Test Workspace'")
    logger.info('  # Create multiple workspaces')
    logger.info('  pnpm dev:workspace --email=bob@techstartup.com')
    logger.info('  # Create workspace with a specific profile name')
    logger.info(
      "  pnpm dev:workspace --email=david@acmecorp.com --name='Client Project' --profile='David Chen'"
    )
    return
  }

  const options = parseArguments(args)

  // Validate email
  const email = options.email
  if (!email) {
    logger.error('Email is required. Use --email=your@email.com')
    process.exit(1)
  }

  // Basic email validation
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (!emailRegex.test(email)) {
    logger.error(`Invalid email format: ${email}`)
    process.exit(1)
  }

  // Check if account exists
  const account = await findAccountByEmail(email)
  if (!account) {
    logger.error(`Account with email ${email} not found. Run 'pnpm seed' first.`)
    process.exit(1)
  }

  // Single workspace creation (requires --name parameter)
  if (options.name) {
    // Validate workspace name
    if (options.name.trim().length === 0) {
      logger.error('Workspace name cannot be empty.')
      process.exit(1)
    }

    if (options.name.length > 100) {
      logger.error('Workspace name must be 100 characters or less.')
      process.exit(1)
    }

    await createWorkspaceForAccount({
      accountEmail: email,
      workspaceName: options.name.trim(),
      profileName: options.profile?.trim(),
    })
    return
  }

  // Multiple workspaces for testing (only when no --name provided)
  logger.info('No --name provided, creating multiple test workspaces...')
  const testWorkspaces = [
    { name: 'Personal Projects', profileName: 'Alice Admin' },
    { name: 'Client Work', profileName: 'Bob Builder' },
    { name: 'Team Collaboration', profileName: 'Carol Coordinator' },
    { name: 'Sandbox Testing', profileName: 'Dev User' },
  ]

  await createMultipleWorkspaces(email, testWorkspaces)
}

try {
  await main()
  logger.info('✅ Development setup completed successfully')
  process.exit(0)
} catch (error) {
  logger.error({ msg: '❌ Development setup failed', error })
  process.exit(1)
}
