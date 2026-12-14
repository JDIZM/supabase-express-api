import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm/relations'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import { z } from 'zod'

// Validate UUID - direct validator for UUID strings
export const uuidSchema = z.uuid()

// Account status enum
export const AccountStatus = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  SUSPENDED: 'suspended',
} as const

export type AccountStatusType = (typeof AccountStatus)[keyof typeof AccountStatus]

export const accounts = pgTable(
  'accounts',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    fullName: text('full_name').notNull(),
    phone: varchar('phone', { length: 256 }),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    email: text('email').notNull(), // stored in lower case; unique regardless of case
    isSuperAdmin: boolean('is_super_admin').default(false),
    status: text('status', { enum: ['active', 'inactive', 'suspended'] })
      .default('active')
      .notNull(),
  },
  (table) => [uniqueIndex('accounts_email_lower_unique').on(sql`lower(${table.email})`)]
).enableRLS()

export const accountRelations = relations(accounts, ({ many }) => ({
  workspaces: many(workspaceMemberships),
  profiles: many(profiles),
}))

// In drizzle-zod 0.7.0, schema customization must be done differently
export const accountInsertSchema = createInsertSchema(accounts)
export const accountSelectSchema = createSelectSchema(accounts)
export const accountUpdateSchema = createUpdateSchema(accounts)

// Use drizzle-orm's inference types directly to avoid zod compatibility issues
export type AccountInsertType = InferInsertModel<typeof accounts>
export type AccountSelectType = InferSelectModel<typeof accounts>

// Workspaces belong to a user/account, has many profiles.
export const workspaces = pgTable('workspaces', {
  uuid: uuid('uuid').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
  // RESTRICT: an owner cannot be deleted while they own a workspace.
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.uuid, { onDelete: 'restrict' }),
}).enableRLS()

export const workspaceRelations = relations(workspaces, ({ one, many }) => ({
  account: one(accounts, {
    fields: [workspaces.accountId],
    references: [accounts.uuid],
  }),
  profiles: many(profiles),
  memberships: many(workspaceMemberships),
}))

export const workspaceInsertSchema = createInsertSchema(workspaces)
export const workspaceSelectSchema = createSelectSchema(workspaces)

export type WorkspaceInsertType = InferInsertModel<typeof workspaces>
export type WorkspaceSelectType = InferSelectModel<typeof workspaces>

export const profiles = pgTable(
  'profiles',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
  },
  (table) => [
    unique('unique_account_workspace').on(table.accountId, table.workspaceId),
    index('profiles_account_id_idx').on(table.accountId),
    index('profiles_workspace_id_idx').on(table.workspaceId),
    index('profiles_workspace_account_idx').on(table.workspaceId, table.accountId),
  ]
).enableRLS()

export const profileRelations = relations(profiles, ({ one }) => ({
  account: one(accounts, {
    fields: [profiles.accountId],
    references: [accounts.uuid],
  }),
  workspace: one(workspaces, {
    fields: [profiles.workspaceId],
    references: [workspaces.uuid],
  }),
}))

export const profileInsertSchema = createInsertSchema(profiles)
export const profileSelectSchema = createSelectSchema(profiles)

export type ProfileInsertType = InferInsertModel<typeof profiles>
export type ProfileSelectType = InferSelectModel<typeof profiles>

export const workspaceMemberships = pgTable(
  'workspace_memberships',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
    role: text('role', { enum: ['admin', 'user'] }).notNull(),
  },
  (table) => [
    unique('unique_membership_per_workspace').on(table.accountId, table.workspaceId),
    index('memberships_account_id_idx').on(table.accountId),
    index('memberships_workspace_id_idx').on(table.workspaceId),
  ]
).enableRLS()

export const workspaceMembershipsRelations = relations(workspaceMemberships, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceMemberships.workspaceId],
    references: [workspaces.uuid],
  }),
  account: one(accounts, {
    fields: [workspaceMemberships.accountId],
    references: [accounts.uuid],
  }),
}))

export const workspaceMembershipInsertSchema = createInsertSchema(workspaceMemberships)
export const workspaceMembershipSelectSchema = createSelectSchema(workspaceMemberships)

export type WorkspaceMembershipInsertType = InferInsertModel<typeof workspaceMemberships>
export type WorkspaceMembershipSelectType = InferSelectModel<typeof workspaceMemberships>

// A person joins a workspace only by accepting an invitation, signed in with the invited email.
export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    email: text('email').notNull(), // stored in lower case
    role: text('role', { enum: ['admin', 'user'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 of the token; the token itself is never stored
    status: text('status', { enum: ['pending', 'accepted', 'cancelled', 'expired'] })
      .default('pending')
      .notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    expiresAt: timestamp('expires_at', { precision: 6, withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('invitations_one_pending_per_email')
      .on(table.workspaceId, table.email)
      .where(sql`${table.status} = 'pending'`),
  ]
).enableRLS()

export const workspaceInvitationSelectSchema = createSelectSchema(workspaceInvitations)

// Audit Log table for tracking admin operations and sensitive actions.
// No foreign keys on purpose: the log must outlive the rows it describes.
export const auditLogs = pgTable(
  'audit_logs',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    action: text('action').notNull(), // e.g., "account_status_updated", "role_changed", "workspace_deleted"
    entityType: text('entity_type').notNull(), // e.g., "account", "workspace", "membership"
    entityId: uuid('entity_id').notNull(), // UUID of the affected entity
    actorId: uuid('actor_id').notNull(), // UUID of the user performing the action
    actorEmail: text('actor_email').notNull(), // Email for easier identification
    targetId: uuid('target_id'), // UUID of the target user/entity (for actions affecting others)
    targetEmail: text('target_email'), // Email of the target user
    details: jsonb('details'), // Additional context (old values, new values, etc.)
    ipAddress: text('ip_address'), // IP address of the actor
    userAgent: text('user_agent'), // User agent string
    workspaceId: uuid('workspace_id'), // Workspace context if applicable
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('audit_logs_action_idx').on(table.action),
    index('audit_logs_actor_id_idx').on(table.actorId),
    index('audit_logs_entity_type_idx').on(table.entityType),
    index('audit_logs_entity_id_idx').on(table.entityId),
    index('audit_logs_created_at_idx').on(table.createdAt),
    index('audit_logs_workspace_id_idx').on(table.workspaceId),
  ]
).enableRLS()

export const auditLogRelations = relations(auditLogs, ({ one }) => ({
  actor: one(accounts, {
    fields: [auditLogs.actorId],
    references: [accounts.uuid],
  }),
  target: one(accounts, {
    fields: [auditLogs.targetId],
    references: [accounts.uuid],
  }),
  workspace: one(workspaces, {
    fields: [auditLogs.workspaceId],
    references: [workspaces.uuid],
  }),
}))

export const auditLogInsertSchema = createInsertSchema(auditLogs)
export const auditLogSelectSchema = createSelectSchema(auditLogs)

export type AuditLogInsertType = InferInsertModel<typeof auditLogs>
export type AuditLogSelectType = InferSelectModel<typeof auditLogs>
