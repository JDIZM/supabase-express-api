import { logger } from './logger.ts'

export const API_ROUTES = {
  login: '/login',
  refresh: '/refresh',
  signUp: '/signup',
  me: '/me',
  workspaces: '/workspaces',
  workspaceById: '/workspaces/:id',
  workspaceOwner: '/workspaces/:id/owner',
  workspaceProfile: '/workspaces/:id/profile',
  workspaceMembers: '/workspaces/:id/members',
  workspaceMemberRole: '/workspaces/:id/members/:memberId/role',
  workspaceMemberRemove: '/workspaces/:id/members/:memberId',
  workspaceInvitations: '/workspaces/:id/invitations',
  workspaceInvitationById: '/workspaces/:id/invitations/:invitationId',
  invitationAccept: '/invitations/accept',
  // Admin routes
  adminAccounts: '/admin/accounts',
  adminAccountRole: '/admin/accounts/:id/role',
  adminAccountStatus: '/admin/accounts/:id/status',
  adminWorkspaces: '/admin/workspaces',
  adminMemberships: '/admin/memberships',
  adminAuditLogs: '/admin/audit-logs',
  adminAuditLogStats: '/admin/audit-logs/stats',
} as const

export type RouteName = keyof typeof API_ROUTES

export type Route = (typeof API_ROUTES)[RouteName]

export const ROLES = {
  Admin: 'admin',
  User: 'user',
} as const

export type Role = (typeof ROLES)[keyof typeof ROLES] | ''

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'

export type ResourcePermissions = {
  [Method: string]: Role
}

export type ResourceMetadata = {
  // Defines if the route requires authentication.
  // If true, the route is only accessible to authenticated users.
  authenticated: boolean
  // A super user only route.
  // If true, the route is only accessible to super users.
  super?: boolean
}

export type ResourceWithMeta = {
  permissions: ResourcePermissions
} & ResourceMetadata

export type PermissionsMap = Map<Route, ResourceWithMeta>

export const permissions: PermissionsMap = new Map()

permissions.set(API_ROUTES.login, { permissions: {}, authenticated: false })
permissions.set(API_ROUTES.refresh, { permissions: {}, authenticated: false })
permissions.set(API_ROUTES.signUp, { permissions: {}, authenticated: false })

permissions.set(API_ROUTES.me, {
  permissions: { GET: '' },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaces, {
  permissions: { GET: '', POST: '' },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceById, {
  permissions: { GET: ROLES.User, DELETE: ROLES.Admin },
  authenticated: true,
})

// The handler also requires the owner or a super admin (assertActsAsOwner).
permissions.set(API_ROUTES.workspaceOwner, {
  permissions: { PUT: ROLES.Admin },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceProfile, {
  permissions: { PATCH: ROLES.User },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceMembers, {
  // POST invites a person by email; they join only when they accept.
  permissions: { GET: ROLES.User, POST: ROLES.Admin },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceInvitations, {
  permissions: { GET: ROLES.Admin },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceInvitationById, {
  permissions: { DELETE: ROLES.Admin },
  authenticated: true,
})

// Any signed-in user: they have no membership yet. The handler finds the invitation by its token
// and requires the email of the verified token to match it.
permissions.set(API_ROUTES.invitationAccept, {
  permissions: { POST: '' },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceMemberRole, {
  permissions: { PUT: ROLES.Admin },
  authenticated: true,
})

permissions.set(API_ROUTES.workspaceMemberRemove, {
  permissions: { DELETE: ROLES.Admin },
  authenticated: true,
})

// Admin routes - all require SuperAdmin
permissions.set(API_ROUTES.adminAccounts, {
  permissions: { GET: '', POST: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminAccountRole, {
  permissions: { PUT: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminAccountStatus, {
  permissions: { PUT: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminWorkspaces, {
  permissions: { GET: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminMemberships, {
  permissions: { GET: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminAuditLogs, {
  permissions: { GET: '' },
  authenticated: true,
  super: true,
})

permissions.set(API_ROUTES.adminAuditLogStats, {
  permissions: { GET: '' },
  authenticated: true,
  super: true,
})

logger.debug(permissions, 'route permissions set')

/**
 * Express internals we need to walk the real registered router stack. Express 4 exposed this as
 * `app._router.stack`; Express 5 renamed the property to `app.router.stack` (the layer/route/
 * route.stack shape itself — `.route.path`, `.route.stack[].method`, `.route.stack[].handle` —
 * is unchanged between the two). Each layer with a `.route` corresponds to one
 * app.VERB(path, ...) call, and `route.stack` holds the middleware chain registered for that
 * (path, method) pair.
 */
interface ExpressRouteLayer {
  handle: unknown
  method?: string
}

interface ExpressRoute {
  path: string
  stack: ExpressRouteLayer[]
}

interface ExpressLayer {
  route?: ExpressRoute
  handle?: unknown
  name?: string
}

interface ExpressAppWithRouter {
  // Express 5
  router?: { stack: ExpressLayer[] }
  // Express 4 (kept so this still works against an Express-4-shaped app/test double).
  _router?: { stack: ExpressLayer[] }
}

/**
 * Get the real router stack, whichever property this Express major version exposes it under.
 * Throws rather than defaulting to `[]` — an app always has a router stack once at least one
 * route is registered (assertAllRoutesHavePermissions only ever runs after routes(app) /
 * adminRoutes(app)), so a missing stack here means the walk itself is broken — eg. a future
 * Express version restructuring router internals again — not that there are legitimately zero
 * routes. Silently returning `[]` in that case would find zero offenders and let startup pass
 * with the guard effectively disabled, which is the exact failure mode this guard exists to
 * prevent.
 */
function getRouterStack(app: ExpressAppWithRouter): ExpressLayer[] {
  const stack = app.router?.stack ?? app._router?.stack

  if (!stack) {
    throw new Error(
      'assertAllRoutesHavePermissions: could not find the router stack on the app (checked ' +
        'app.router.stack and app._router.stack) — the route-permission startup guard cannot ' +
        'verify anything and must not be treated as passing. This usually means the Express ' +
        'version in use restructured router internals again; update getRouterStack in ' +
        'src/helpers/permissions.ts to match.'
    )
  }

  return stack
}

/**
 * Global symbol (not scoped to a single module instance) used to mark the isAuthorized
 * middleware. Using Symbol.for's global registry — rather than plain function reference equality
 * — means detection below is correct even if isAuthorized.ts is ever resolved as more than one
 * module instance (eg. differing import specifiers under some loaders/bundlers), which would
 * otherwise make two function objects that are "the same" middleware compare unequal and cause
 * this guard to silently miss protected routes — the exact failure mode it exists to catch.
 */
const AUTHORIZATION_GUARD_MARKER = Symbol.for('supabase-express-api:isAuthorizedMiddleware')

/**
 * Stamp a middleware function as THE authorization guard, so the startup guard below can
 * recognize it by marker rather than by reference equality.
 */
export function markAsAuthorizationGuard<T extends (...args: never[]) => unknown>(fn: T): T {
  Object.defineProperty(fn, AUTHORIZATION_GUARD_MARKER, { value: true, enumerable: false })
  return fn
}

// Same idea for validateRequest: the guard finds it by marker, so it can require that it comes
// after isAuthorized (a 400 before authorization tells a caller what a route takes).
const VALIDATOR_MARKER = Symbol.for('supabase-express-api:validateRequestMiddleware')

export function markAsValidator<T extends (...args: never[]) => unknown>(fn: T): T {
  Object.defineProperty(fn, VALIDATOR_MARKER, { value: true, enumerable: false })
  return fn
}

// And for checkAccountStatus: a signed-in route without it would serve a suspended account.
const ACCOUNT_STATUS_MARKER = Symbol.for('supabase-express-api:checkAccountStatusMiddleware')

export function markAsAccountStatusCheck<T extends (...args: never[]) => unknown>(fn: T): T {
  Object.defineProperty(fn, ACCOUNT_STATUS_MARKER, { value: true, enumerable: false })
  return fn
}

function hasMarker(fn: unknown, marker: symbol): boolean {
  return typeof fn === 'function' && Boolean((fn as unknown as Record<symbol, unknown>)[marker])
}

/**
 * A route is deliberately public when it has an entry saying so. `authenticated` is a property of
 * the path, not of a method — isAuthenticated.ts looks the entry up by route key alone — so such an
 * entry decides every method on that path and needs no per-method permission.
 *
 * Both the runtime check (isAuthorized.ts) and the startup guard below read this, so the two can't
 * drift on what "decided" means. They already did once: the guard demanded a per-method entry, so
 * the three public routes were reported as undeclared and startup threw.
 */
export function isExplicitlyPublicRoute(entry: ResourceWithMeta | undefined): boolean {
  return entry !== undefined && !entry.authenticated
}

// The only routes that may skip isAuthorized, as "METHOD path". The auth routes (/login,
// /signup) run through it with a public permissions entry, so they are not listed here.
const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /health',
  'GET /docs',
  'GET /openapi.json',
])

/**
 * Find every registered (path, method) pair that either skips the isAuthorized middleware without
 * being on PUBLIC_ROUTES, or goes through it with no matching permissions entry. A signed-in route
 * must also run checkAccountStatus before isAuthorized. A new route
 * therefore cannot start out public by accident. Reading the real router stack checks intent
 * against reality: it catches a route registered with a literal string, a method missing an
 * entry, and drift between the routes and the map.
 */
export function findRoutesMissingPermissions(
  app: ExpressAppWithRouter,
  permissionsMap: PermissionsMap
): string[] {
  const stack = getRouterStack(app)
  const offenders: string[] = []

  for (const layer of stack) {
    const route = layer.route
    // A Router or a sub-app mounted with app.use hides its routes from this walk: refuse it.
    // Express names the layer of a mounted sub-app "mounted_app".
    const isRouter = Array.isArray((layer.handle as { stack?: unknown } | undefined)?.stack)
    if (!route && (isRouter || layer.name === 'mounted_app')) {
      offenders.push('a Router or app mounted with app.use (its routes cannot be checked)')
    }
    if (!route) continue

    // app.route(path).all(...) registers a layer with no method: it runs for every method, so no
    // per-method check can cover it. Refuse it.
    if (route.stack.some((routeLayer) => !routeLayer.method)) {
      offenders.push(`${route.path} (an .all() handler cannot be checked)`)
      continue
    }

    const methods = new Set(
      route.stack.map((routeLayer) => routeLayer.method?.toUpperCase()).filter(Boolean)
    )

    for (const method of methods) {
      // Per method: app.route(path).get(isAuthorized, h).post(h) leaves POST unguarded.
      // The guard must also come before the last handler: app.get(path, h, isAuthorized) runs h first.
      const chain = route.stack.filter((routeLayer) => routeLayer.method?.toUpperCase() === method)
      const guardAt = chain.findIndex((routeLayer) =>
        hasMarker(routeLayer.handle, AUTHORIZATION_GUARD_MARKER)
      )
      const isProtectedRoute = guardAt !== -1 && guardAt < chain.length - 1
      if (!isProtectedRoute) {
        if (!PUBLIC_ROUTES.has(`${method} ${route.path}`)) offenders.push(`${method} ${route.path}`)
        continue
      }

      // A validator before the guard would answer 400 to a caller who may not use the route.
      const validatorAt = chain.findIndex((routeLayer) =>
        hasMarker(routeLayer.handle, VALIDATOR_MARKER)
      )
      if (validatorAt !== -1 && validatorAt < guardAt) {
        offenders.push(`${method} ${route.path} (validateRequest runs before isAuthorized)`)
        continue
      }

      const entry = permissionsMap.get(route.path as Route)
      if (isExplicitlyPublicRoute(entry)) continue

      const hasMethodPermission =
        entry !== undefined &&
        Object.prototype.hasOwnProperty.call(entry.permissions, method as string)

      if (!hasMethodPermission) {
        offenders.push(`${method} ${route.path}`)
        continue
      }

      const statusCheckAt = chain.findIndex((routeLayer) =>
        hasMarker(routeLayer.handle, ACCOUNT_STATUS_MARKER)
      )
      if (statusCheckAt === -1 || statusCheckAt > guardAt) {
        offenders.push(`${method} ${route.path} (no checkAccountStatus before isAuthorized)`)
        continue
      }
    }
  }

  // No routes at all means the walk is broken, not that the app is safe: fail closed.
  if (!stack.some((layer) => layer.route)) offenders.push('no routes found in the router stack')

  return offenders
}

/**
 * Fail app startup loudly, naming the specific offending (path, method) pairs, if any route skips
 * isAuthorized without being public, or has no matching permissions entry. Call this AFTER all
 * routes are registered (routes(app), adminRoutes(app), ...).
 */
export function assertAllRoutesHavePermissions(
  app: ExpressAppWithRouter,
  permissionsMap: PermissionsMap
): void {
  const offenders = findRoutesMissingPermissions(app, permissionsMap)

  if (offenders.length > 0) {
    throw new Error(
      'Routes registered without isAuthorized, with validateRequest before it, without checkAccountStatus before it, or without a matching permissions entry: ' +
        offenders.join(', ')
    )
  }
}
