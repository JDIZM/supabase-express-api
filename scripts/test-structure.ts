/**
 * Test Script - Database Structure Visualization
 *
 * Displays the complete multi-tenant structure created by the seed script.
 * Shows accounts, workspaces, memberships, and profiles in a readable format.
 *
 * Usage: pnpm test-structure
 */
import { logger } from "@/helpers/index.ts";
import { accounts, profiles, workspaceMemberships, workspaces } from "@/schema.ts";
import { db } from "@/services/db/drizzle.ts";
import { and, eq } from "drizzle-orm";

// ANSI color codes for better visualization
const colors = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m"
};

async function visualizeStructure(): Promise<void> {
  console.log("\n" + colors.bright + colors.blue + "🏗️  DATABASE STRUCTURE VISUALIZATION" + colors.reset);
  console.log("=" + "=".repeat(80) + "\n");

  // Get all accounts
  const allAccounts = await db.select().from(accounts).orderBy(accounts.createdAt);

  console.log(colors.bright + colors.green + "📋 ACCOUNTS (" + allAccounts.length + " total)" + colors.reset);
  console.log("-".repeat(80));

  for (const account of allAccounts) {
    const statusColor =
      account.status === "active" ? colors.green : account.status === "suspended" ? colors.yellow : colors.red;
    const adminBadge = account.isSuperAdmin ? colors.bright + colors.magenta + " [SUPER ADMIN]" + colors.reset : "";

    console.log(`${colors.cyan}${account.fullName}${colors.reset}${adminBadge}`);
    console.log(`  📧 ${account.email}`);
    console.log(`  🆔 ${colors.dim}${account.uuid}${colors.reset}`);
    console.log(`  📱 ${account.phone}`);
    console.log(`  🚦 Status: ${statusColor}${account.status}${colors.reset}`);

    // Get workspaces owned by this account
    const ownedWorkspaces = await db.select().from(workspaces).where(eq(workspaces.accountId, account.uuid));

    if (ownedWorkspaces.length > 0) {
      console.log(`  ${colors.bright}👑 Owns ${ownedWorkspaces.length} workspace(s):${colors.reset}`);
      for (const ws of ownedWorkspaces) {
        console.log(`    • ${ws.name}`);
      }
    }

    // Get workspace memberships
    const memberships = await db
      .select({
        workspaceName: workspaces.name,
        workspaceId: workspaces.uuid,
        role: workspaceMemberships.role
      })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.uuid))
      .where(eq(workspaceMemberships.accountId, account.uuid));

    if (memberships.length > 0) {
      console.log(`  ${colors.bright}🏢 Member of ${memberships.length} workspace(s):${colors.reset}`);
      for (const m of memberships) {
        const roleColor = m.role === "admin" ? colors.yellow : colors.blue;
        console.log(`    • ${m.workspaceName} [${roleColor}${m.role}${colors.reset}]`);
      }
    }

    console.log("");
  }

  // Get all workspaces
  console.log(
    "\n" +
      colors.bright +
      colors.green +
      "🏢 WORKSPACES (" +
      (await db.select().from(workspaces)).length +
      " total)" +
      colors.reset
  );
  console.log("-".repeat(80));

  const allWorkspaces = await db.select().from(workspaces).orderBy(workspaces.createdAt);

  for (const workspace of allWorkspaces) {
    console.log(`${colors.bright}${colors.cyan}${workspace.name}${colors.reset}`);
    console.log(`  📝 ${workspace.description}`);
    console.log(`  🆔 ${colors.dim}${workspace.uuid}${colors.reset}`);

    // Get owner info
    const [owner] = await db.select().from(accounts).where(eq(accounts.uuid, workspace.accountId));

    if (owner) {
      console.log(`  👑 Owner: ${owner.fullName} (${owner.email})`);
    }

    // Get all members with their profiles
    const membershipList = await db
      .select({
        accountId: workspaceMemberships.accountId,
        role: workspaceMemberships.role
      })
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspace.uuid));

    const members = [];
    for (const membership of membershipList) {
      const [account] = await db.select().from(accounts).where(eq(accounts.uuid, membership.accountId));
      const [profile] = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.accountId, membership.accountId), eq(profiles.workspaceId, workspace.uuid)));

      if (account) {
        members.push({
          accountName: account.fullName,
          accountEmail: account.email,
          accountStatus: account.status,
          role: membership.role,
          profileName: profile?.name || "No profile"
        });
      }
    }

    console.log(`  👥 Members (${members.length}):`);
    for (const member of members) {
      const roleColor = member.role === "admin" ? colors.yellow : colors.blue;
      const statusIcon = member.accountStatus === "active" ? "✅" : "❌";
      console.log(
        `    ${statusIcon} ${member.accountName} - ${member.profileName || "No profile"} [${roleColor}${member.role}${colors.reset}] - ${member.accountEmail}`
      );
    }

    console.log("");
  }

  // Summary statistics
  console.log("\n" + colors.bright + colors.green + "📊 SUMMARY STATISTICS" + colors.reset);
  console.log("-".repeat(80));

  const stats = {
    totalAccounts: allAccounts.length,
    activeAccounts: allAccounts.filter((a) => a.status === "active").length,
    suspendedAccounts: allAccounts.filter((a) => a.status === "suspended").length,
    inactiveAccounts: allAccounts.filter((a) => a.status === "inactive").length,
    superAdmins: allAccounts.filter((a) => a.isSuperAdmin).length,
    totalWorkspaces: allWorkspaces.length,
    totalMemberships: (await db.select().from(workspaceMemberships)).length,
    totalProfiles: (await db.select().from(profiles)).length
  };

  console.log(`  👤 Total Accounts: ${stats.totalAccounts}`);
  console.log(`     ✅ Active: ${stats.activeAccounts}`);
  console.log(`     ⚠️  Suspended: ${stats.suspendedAccounts}`);
  console.log(`     ❌ Inactive: ${stats.inactiveAccounts}`);
  console.log(`     👑 Super Admins: ${stats.superAdmins}`);
  console.log(`  🏢 Total Workspaces: ${stats.totalWorkspaces}`);
  console.log(`  🔗 Total Memberships: ${stats.totalMemberships}`);
  console.log(`  👥 Total Profiles: ${stats.totalProfiles}`);

  // Cross-workspace analysis
  console.log("\n" + colors.bright + colors.green + "🔄 CROSS-WORKSPACE ANALYSIS" + colors.reset);
  console.log("-".repeat(80));

  // Find users in multiple workspaces
  const crossWorkspaceUsers = new Map<string, { name: string; email: string; workspaces: string[] }>();

  for (const membership of await db.select().from(workspaceMemberships)) {
    const [account] = await db.select().from(accounts).where(eq(accounts.uuid, membership.accountId));
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.uuid, membership.workspaceId));

    if (account && workspace) {
      const key = account.uuid;
      if (!crossWorkspaceUsers.has(key)) {
        crossWorkspaceUsers.set(key, {
          name: account.fullName,
          email: account.email,
          workspaces: []
        });
      }
      crossWorkspaceUsers.get(key)!.workspaces.push(workspace.name);
    }
  }

  const multiWorkspaceUsers = Array.from(crossWorkspaceUsers.values()).filter((u) => u.workspaces.length > 1);

  if (multiWorkspaceUsers.length > 0) {
    console.log(`  Users in multiple workspaces:`);
    for (const user of multiWorkspaceUsers) {
      console.log(`    • ${user.name} (${user.email}) - ${user.workspaces.length} workspaces`);
    }
  }

  console.log("\n" + colors.bright + colors.green + "🔐 PERMISSION MODEL NOTES" + colors.reset);
  console.log("-".repeat(80));
  console.log("  • Any authenticated user with 'User' role can view workspace members (GET /workspaces/:id/members)");
  console.log("  • Only workspace 'Admin' role can add new members (POST /workspaces/:id/members)");
  console.log("  • Only workspace 'Admin' role can update member roles or remove members");
  console.log(
    "  • SuperAdmin can access admin endpoints but still needs workspace membership for workspace operations"
  );
  console.log("  • The x-workspace-id header is required for all workspace-scoped operations");

  console.log("\n" + "=".repeat(80) + "\n");
}

// Main execution
try {
  await visualizeStructure();
  process.exit(0);
} catch (error) {
  logger.error({ msg: "Failed to visualize structure", error });
  process.exit(1);
}
