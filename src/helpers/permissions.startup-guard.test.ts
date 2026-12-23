import express, {
  type Application,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateRequest } from '@/middleware/validateRequest.ts'
import {
  assertAllRoutesHavePermissions,
  findRoutesMissingPermissions,
  markAsAccountStatusCheck,
  markAsAuthorizationGuard,
  permissions,
} from './permissions.ts'

// A stand-in for the real isAuthorized middleware, tagged the same way the real one is (see
// src/middleware/isAuthorized.ts). Using a local fake here — rather than importing the real
// middleware — keeps this suite a focused unit test of the startup guard itself, without pulling
// in the real middleware's dependency chain (db/config/etc).
const isAuthorized = markAsAuthorizationGuard(
  (_req: Request, _res: Response, next: NextFunction): void => next()
)
const checkAccountStatus = markAsAccountStatusCheck(
  (_req: Request, _res: Response, next: NextFunction): void => next()
)
const otherMiddleware = (_req: Request, _res: Response, next: NextFunction): void => next()

// Importing the real route table (see the last describe block) reaches the db module, which opens
// a Postgres connection at import time and calls process.exit(1) if it fails. Reading the router
// needs no database, so the connection is stubbed out rather than making route wiring untestable
// without live infrastructure.
vi.mock('@/services/db/drizzle.ts', () => ({ db: {} }))

type TestRoute = {
  method: 'get' | 'post' | 'delete'
  path: string
  middleware: RequestHandler[]
}

/** A bare app with exactly these routes, each ending in a handler. */
function buildRouterApp(routes: TestRoute[]): Application {
  const app = express()

  for (const route of routes) {
    app[route.method](route.path, ...route.middleware, (_req: Request, res: Response) => res.end())
  }

  return app
}

describe('assertAllRoutesHavePermissions', () => {
  it('reports a registered route missing a permissions entry, naming the (path, method) pair', () => {
    const app = buildRouterApp([
      { method: 'get', path: '/some/registered/route', middleware: [isAuthorized] },
    ])

    const offenders = findRoutesMissingPermissions(app, permissions)

    expect(offenders).toContain('GET /some/registered/route')
  })

  it('given /health without isAuthorized, when startup checks the routes, then it is not reported because it is on the public list', () => {
    const app = buildRouterApp([{ method: 'get', path: '/health', middleware: [otherMiddleware] }])

    const offenders = findRoutesMissingPermissions(app, permissions)

    expect(offenders).not.toContain('GET /health')
  })

  // A new route must not start out public because someone forgot the middleware.
  it('given a route without isAuthorized that is not on the public list, when startup checks the routes, then it throws naming the route', () => {
    const app = buildRouterApp([{ method: 'get', path: '/reports', middleware: [otherMiddleware] }])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/GET \/reports/)
  })

  it('given isAuthorized registered after the handler, when startup checks the routes, then it throws naming the route', () => {
    const app = express()
    app.get('/workspaces', (_req, res) => res.end(), isAuthorized)

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/GET \/workspaces/)
  })

  // A 400 before authorization would tell a caller who may not use the route what it takes.
  it('given validateRequest before isAuthorized, when startup checks the routes, then it throws naming the route', () => {
    const app = express()
    app.patch('/workspaces/:id/profile', validateRequest({}), isAuthorized, (_req, res) =>
      res.end()
    )

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /PATCH \/workspaces\/:id\/profile \(validateRequest runs before isAuthorized\)/
    )
  })

  it('given validateRequest after isAuthorized, when startup checks the routes, then the route is not reported', () => {
    const app = express()
    app.patch(
      '/workspaces/:id/profile',
      checkAccountStatus,
      isAuthorized,
      validateRequest({}),
      (_req, res) => res.end()
    )

    expect(findRoutesMissingPermissions(app, permissions)).toEqual([])
  })

  it('given a Router mounted with app.use, when startup checks the routes, then it throws', () => {
    const app = express()
    const router = express.Router()
    router.get('/reports', (_req, res) => res.end())
    app.use('/api', router)

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/mounted with app\.use/)
  })

  it('given a sub-app mounted with app.use, when startup checks the routes, then it throws', () => {
    const app = express()
    const subApp = express()
    subApp.get('/reports', (_req, res) => res.end())
    app.use('/v2', subApp)

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/mounted with app\.use/)
  })

  it('given app.route with isAuthorized on GET only, when startup checks the routes, then it throws naming the POST', () => {
    const app = express()
    app
      .route('/workspaces')
      .get(isAuthorized, (_req, res) => res.end())
      .post((_req, res) => res.end())

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/POST \/workspaces/)
  })

  // .all() runs for every method, so a route served through it would skip every per-method check.
  it('given app.route with an .all() handler, when startup checks the routes, then it throws naming the path', () => {
    const app = express()
    app.route('/workspaces').all((_req, res) => res.end())

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /\/workspaces \(an \.all\(\) handler cannot be checked\)/
    )
  })

  it('given an app with no routes, when startup checks the routes, then it throws', () => {
    expect(() => assertAllRoutesHavePermissions(express(), permissions)).toThrow(/no routes found/)
  })

  // The public list is exact "METHOD path" pairs, not a path prefix and not any method.
  it('given GET /health/:x without isAuthorized, when startup checks the routes, then it throws', () => {
    const app = buildRouterApp([
      { method: 'get', path: '/health/:x', middleware: [otherMiddleware] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/GET \/health\/:x/)
  })

  it('given POST /health without isAuthorized, when startup checks the routes, then it throws', () => {
    const app = buildRouterApp([{ method: 'post', path: '/health', middleware: [otherMiddleware] }])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(/POST \/health/)
  })

  it('does not report a method that has a real permissions entry', () => {
    const app = buildRouterApp([
      { method: 'get', path: '/workspaces/:id', middleware: [checkAccountStatus, isAuthorized] },
    ])

    const offenders = findRoutesMissingPermissions(app, permissions)

    expect(offenders).toEqual([])
  })

  // A route without the check would serve a suspended account.
  it('given a signed-in route without checkAccountStatus, when startup checks the routes, then it throws naming the route', () => {
    const app = buildRouterApp([
      { method: 'get', path: '/workspaces/:id', middleware: [isAuthorized] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /GET \/workspaces\/:id \(no checkAccountStatus before isAuthorized\)/
    )
  })

  it('given checkAccountStatus after isAuthorized, when startup checks the routes, then it throws naming the route', () => {
    const app = buildRouterApp([
      { method: 'get', path: '/workspaces/:id', middleware: [isAuthorized, checkAccountStatus] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /GET \/workspaces\/:id \(no checkAccountStatus before isAuthorized\)/
    )
  })

  // /login has no account to check yet: a public entry needs no status check.
  it('given a public route without checkAccountStatus, when startup checks the routes, then it is not reported', () => {
    const app = buildRouterApp([{ method: 'post', path: '/login', middleware: [isAuthorized] }])

    expect(findRoutesMissingPermissions(app, permissions)).toEqual([])
  })

  it('reports a method missing from an otherwise-registered route', () => {
    // Simulates a route where GET has an entry but DELETE does not.
    const app = buildRouterApp([
      { method: 'get', path: '/workspaces/:id', middleware: [isAuthorized] },
      { method: 'delete', path: '/workspaces/:id', middleware: [isAuthorized] },
    ])

    const strippedPermissions = new Map(permissions)
    const entry = strippedPermissions.get('/workspaces/:id')
    if (entry) {
      strippedPermissions.set('/workspaces/:id', {
        ...entry,
        permissions: { GET: entry.permissions.GET ?? '' },
      })
    }

    const offenders = findRoutesMissingPermissions(app, strippedPermissions)

    expect(offenders).toContain('DELETE /workspaces/:id')
  })

  it('throws, naming the offender, when a registered route has no permissions entry', () => {
    const app = buildRouterApp([
      { method: 'post', path: '/__totally-unregistered', middleware: [isAuthorized] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /POST \/__totally-unregistered/
    )
  })

  it('does not throw when every registered method has a permissions entry', () => {
    // Named for what it actually covers. It used to claim it built "the real routes exactly as
    // server.ts does", which it never did — it wires three paths by hand. The real route set is
    // exercised in the describe block below.
    const app = buildRouterApp([
      { method: 'get', path: '/workspaces/:id', middleware: [checkAccountStatus, isAuthorized] },
      { method: 'delete', path: '/workspaces/:id', middleware: [checkAccountStatus, isAuthorized] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).not.toThrow()
  })

  it('detects the guard via its marker even when the middleware is a distinct function reference from another tagged instance (defends against cross-module-instance identity mismatches)', () => {
    // Simulates isAuthorized having been resolved as a second, separate module instance — eg.
    // under a loader where the route wiring's import specifier and this guard's import specifier
    // don't dedupe to the same module record. A naive `handle === isAuthorized` reference check
    // would treat this as "not the authorization guard" and silently fail to protect the route,
    // even though both instances are tagged as the real guard.
    const distinctReferenceButSameGuard = markAsAuthorizationGuard(
      (_req: Request, _res: Response, next: NextFunction) => next()
    )
    expect(distinctReferenceButSameGuard).not.toBe(isAuthorized)

    const app = buildRouterApp([
      {
        method: 'get',
        path: '/some/other/registered/route',
        middleware: [distinctReferenceButSameGuard],
      },
    ])

    const offenders = findRoutesMissingPermissions(app, permissions)

    expect(offenders).toContain('GET /some/other/registered/route')
  })

  it('registers a route with no permissions entry and asserts startup throws, naming the route (regression test for the reference-equality bug)', () => {
    // This is the scenario the reference-equality bug actually hid: a route wired through the
    // real authorization guard but missing from the permissions map. Prior to tagging the guard
    // with a marker, comparing `routeLayer.handle === isAuthorizedHandler` could silently fail to
    // match (eg. if the guard were imported via a different specifier), which would make this
    // route look unprotected and skip the check entirely instead of throwing.
    const app = buildRouterApp([
      { method: 'delete', path: '/__another-unregistered-route', middleware: [isAuthorized] },
    ])

    expect(() => assertAllRoutesHavePermissions(app, permissions)).toThrow(
      /DELETE \/__another-unregistered-route/
    )
  })

  it('fails loud instead of silently passing when the router stack cannot be found at all', () => {
    // Regression test for the exact failure mode a router-internals rename (eg. Express 4's
    // `app._router.stack` becoming Express 5's `app.router.stack`) would otherwise cause: if the
    // walk can't find the stack under either known property, treating that as "zero routes, zero
    // offenders" would let assertAllRoutesHavePermissions pass at startup with the guard
    // effectively disabled. It must throw instead, distinguishably from "no offenders found".
    const appWithNoRouter = {} as Parameters<typeof findRoutesMissingPermissions>[0]

    expect(() => findRoutesMissingPermissions(appWithNoRouter, permissions)).toThrow(
      /could not find the router stack/
    )
    expect(() => assertAllRoutesHavePermissions(appWithNoRouter, permissions)).toThrow(
      /could not find the router stack/
    )
  })

  it('finds routes via app.router.stack (Express 5) as well as app._router.stack (Express 4)', () => {
    // buildRouterApp uses the real, installed express package, so this is a sanity check that the
    // walk reads whichever property the currently installed Express major actually exposes,
    // rather than one hard-coded property that happened to work under Express 4.
    const app = buildRouterApp([
      { method: 'get', path: '/some/registered/route', middleware: [isAuthorized] },
    ]) as unknown as { router?: unknown; _router?: unknown }

    expect(app.router ?? app._router).toBeTruthy()

    const offenders = findRoutesMissingPermissions(
      app as Parameters<typeof findRoutesMissingPermissions>[0],
      permissions
    )
    expect(offenders).toContain('GET /some/registered/route')
  })
})

describe('the real application route set', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // Every test above builds a synthetic app, so all of them passed while the actual app could not
  // start: the guard demanded a per-method permission, but `/login` and `/signup` are declared
  // public at the path level (`{ permissions: {}, authenticated: false }`), so it named both as
  // undeclared and threw. Registering the REAL routes is the only assertion that could have caught
  // it — a synthetic app can only prove the guard agrees with the fixture it was handed.
  it('starts up clean, so a route or permission change cannot break boot without failing here first', async () => {
    // The route modules pull in config.ts, which validates the whole runtime env at module load.
    // These values are never used — nothing here opens a connection — they just let the import
    // succeed so the real route table can be registered. Stubbed rather than assigned so they are
    // undone afterwards and no later test inherits them.
    vi.stubEnv('SUPABASE_URL', 'https://startup-guard-test.supabase.co')
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'not-used')

    const { routes } = await import('@/routes/index.ts')
    const { adminRoutes } = await import('@/routes/admin.ts')
    const app = express()
    routes(app)
    adminRoutes(app)

    expect(() => assertAllRoutesHavePermissions(app, permissions)).not.toThrow()
  })

  it('given the whole app with /health and the docs routes, when it is imported, then startup passes', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://startup-guard-test.supabase.co')
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'not-used')

    await expect(import('@/app.ts')).resolves.toBeDefined()
  })

  it('declares the public routes as public rather than as merely unlisted', () => {
    // Guards the distinction the bug turned on. An empty `permissions` object is not the same as a
    // missing entry: the first is a decision (no auth required on this path), the second is an
    // oversight that must fail closed. If these entries were deleted, the routes would keep working
    // — the guard skips them either way — but would become unauthenticated by accident.
    for (const path of ['/login', '/signup'] as const) {
      expect(permissions.get(path)?.authenticated).toBe(false)
    }
  })
})
