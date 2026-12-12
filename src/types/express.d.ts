import 'express'

declare module 'express' {
  interface Request {
    accountId?: string
    // From the verified token claims, never from the request body.
    email?: string
    workspaceId?: string
  }
}
