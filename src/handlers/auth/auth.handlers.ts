import {
  AuthTokenDataSchema,
  LoginRequestSchema,
  RefreshRequestSchema,
  SignupRequestSchema,
} from '@/docs/openapi-schemas.ts'
import { createDbAccount } from '@/handlers/accounts/accounts.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { logger } from '@/helpers/logger.ts'
import { asyncHandler } from '@/helpers/request.ts'
import { createAuthClient, getSupabaseAdmin } from '@/services/supabase.ts'
import { isAuthRetryableFetchError, type Session, type User } from '@supabase/supabase-js'
import type { NextFunction, Request, Response } from 'express'
import type { z } from 'zod'

export const signUpWithSupabase = async (
  email: string,
  password: string
): Promise<{ user: User; session: Session | null } | Error> => {
  const { data, error } = await createAuthClient().auth.signUp({
    email,
    password,
  })

  if (error || !data?.user) {
    logger.error({ error }, 'Unable to sign up with Supabase')
    return new Error('Unable to sign up', {
      cause: error,
    })
  }

  return { user: data.user, session: data.session }
}

export const signUp = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const validation = SignupRequestSchema.safeParse(req.body)

  if (!validation.success) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
    )
    res.status(response.code).send(response)
    return
  }

  const { email, password, fullName, phone } = validation.data

  const signedUp = await signUpWithSupabase(email, password)

  // A registered email gets the same reply as a new one, so signup cannot test which emails have
  // accounts. Supabase reports a registered email as an error with email confirmation off, and as
  // a placeholder user with confirmation on.
  const replySignupReceived = (): void => {
    const response = apiResponse.success<string>(
      HttpStatusCode.OK,
      'Signup received',
      'Signup successful'
    )
    res.status(response.code).send(response)
  }

  if (signedUp instanceof Error) {
    const code = (signedUp.cause as { code?: string } | undefined)?.code
    if (code === 'user_already_exists' || code === 'email_exists') {
      replySignupReceived()
      return
    }
    // Don't expose the original error to the client. This is a security risk.
    // We also don't want to throw errors in the handler, because they will be caught by the asyncHandler and reported to Sentry.
    const response = apiResponse.error(HttpErrors.Unauthorized('Unable to sign up'))
    res.status(response.code).send(response)
    return
  }

  const { user, session } = signedUp

  // Supabase's placeholder for a registered email has no identities. It is not a real user, so it
  // gets no accounts row.
  if (user.identities?.length === 0) {
    replySignupReceived()
    return
  }

  // Let Supabase provide us the UUID for the account.
  try {
    await createDbAccount({ email, fullName, phone, uuid: user.id })
  } catch (err) {
    const cause = (err as { cause?: { code?: string; constraint?: string } }).cause
    const isUniqueViolation = cause?.code === '23505'
    // Delete only a user that this request created, so a retry starts clean. Supabase returns a
    // session only for a new user that needs no email confirmation: with confirmation on, a repeat
    // signup returns the existing user and no session. A conflict on accounts_pkey means the user's
    // own row exists, so the user is not new. Any other conflict is another row's email: the new
    // user is deleted, or a retry would answer 200 for a user who has no account.
    // shortcut: a stale accounts row with this email and no Supabase user still blocks signup,
    // fix when account deletion is built.
    if (session && cause?.constraint !== 'accounts_pkey') {
      try {
        const { error } = await getSupabaseAdmin().auth.admin.deleteUser(user.id)
        if (error) throw error
      } catch (cleanupError) {
        logger.error(
          { err: cleanupError, userId: user.id },
          'Unable to delete the Supabase user after a failed account insert'
        )
      }
    }
    // A repeat signup of a user who has not confirmed yet: this user's own row exists. Any other
    // conflict (a row made by an admin or a seed for this email) leaves a user who cannot sign in.
    if (isUniqueViolation && cause?.constraint === 'accounts_pkey') {
      replySignupReceived()
      return
    }
    throw err
  }

  replySignupReceived()
})

export const signInWithPassword = asyncHandler(
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const validation = LoginRequestSchema.safeParse(req.body)
      if (!validation.success) {
        const response = apiResponse.error(
          HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
        )
        res.status(response.code).send(response)
        return
      }

      const { email, password } = validation.data

      const { data, error } = await createAuthClient().auth.signInWithPassword({
        email,
        password,
      })

      if (error) {
        // Don't expose the original error to the client. This is a security risk.
        // We also don't want to throw errors in the handler, because they will be caught by the asyncHandler and reported to Sentry.
        logger.error({ error }, 'Unable to signInWithPassword')
        // Supabase could not be reached: the client should retry, not ask for the password again.
        const response = apiResponse.error(
          isAuthRetryableFetchError(error)
            ? HttpErrors.ServiceUnavailable()
            : HttpErrors.Unauthorized('Unable to sign in')
        )
        res.status(response.code).send(response)
        return
      }

      // Never send the raw Supabase result: only the fields a client needs.
      const response = apiResponse.success<z.infer<typeof AuthTokenDataSchema>>(
        HttpStatusCode.OK,
        {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresIn: data.session.expires_in,
          user: { id: data.user.id, email: data.user.email },
        },
        'Sign in successful'
      )

      res.status(response.code).send(response)
    } catch (err) {
      next(err)
    }
  }
)

// Account status is not checked here, as at login: every route that needs sign-in checks it, so a
// suspended account's new token is refused there.
export const refreshSession = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const validation = RefreshRequestSchema.safeParse(req.body)
  if (!validation.success) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
    )
    res.status(response.code).send(response)
    return
  }

  const { data, error } = await createAuthClient().auth.refreshSession({
    refresh_token: validation.data.refreshToken,
  })

  if (error || !data.session || !data.user) {
    // The Supabase error names the cause; the client gets one generic reply.
    logger.warn({ error }, 'Unable to refresh session')
    // Supabase could not be reached: the client should retry, not sign in again.
    const response = apiResponse.error(
      isAuthRetryableFetchError(error)
        ? HttpErrors.ServiceUnavailable()
        : HttpErrors.Unauthorized('Unable to refresh session')
    )
    res.status(response.code).send(response)
    return
  }

  const response = apiResponse.success<z.infer<typeof AuthTokenDataSchema>>(
    HttpStatusCode.OK,
    {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresIn: data.session.expires_in,
      user: { id: data.user.id, email: data.user.email },
    },
    'Session refreshed'
  )
  res.status(response.code).send(response)
})
