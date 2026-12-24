import type { AuthTokenDataSchema } from '@/docs/openapi-schemas.ts'
import { createDbAccount } from '@/handlers/accounts/accounts.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { violatedUniqueConstraint } from '@/helpers/pgErrors.ts'
import { isSupabaseUnavailable } from '@/helpers/supabaseErrors.ts'
import { logger } from '@/helpers/logger.ts'
import { asyncHandler } from '@/helpers/request.ts'
import type {
  LoginRequestSchema,
  RefreshRequestSchema,
  SignupRequestSchema,
} from '@/request-schemas.ts'
import { createAuthClient, getSupabaseAdmin } from '@/services/supabase.ts'
import * as Sentry from '@sentry/node'
import type { Session, User } from '@supabase/supabase-js'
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
    // Supabase unavailable or over a limit is only a warning on this line: the request logger still
    // writes the error line for the 503.
    const level = isSupabaseUnavailable(error) ? 'warn' : 'error'
    logger[level]({ err: error }, 'Unable to sign up with Supabase')
    return new Error('Unable to sign up', {
      cause: error,
    })
  }

  return { user: data.user, session: data.session }
}

export const signUp = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { email, password, fullName, phone } = req.body as z.infer<typeof SignupRequestSchema>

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
    // Supabase sends a registered, confirmed email nothing, so only another email can meet the
    // email limit: any other reply here would say that the email is not registered.
    if (
      code === 'user_already_exists' ||
      code === 'email_exists' ||
      code === 'over_email_send_rate_limit'
    ) {
      replySignupReceived()
      return
    }
    // errorHandler answers 503.
    // shortcut: while Supabase cannot send email (SMTP down) or the database is down, a new email
    // gets an error and a registered one does not. Accepted on purpose: the same "received" would
    // tell real people that a broken signup worked.
    if (isSupabaseUnavailable(signedUp.cause)) throw signedUp.cause
    // Don't expose the original error to the client. This is a security risk.
    throw HttpErrors.Unauthorized('Unable to sign up')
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
    const violated = violatedUniqueConstraint(err)
    // Delete only a user that this request created, so a retry starts clean. Supabase returns a
    // session only for a new user that needs no email confirmation: with confirmation on, a repeat
    // signup returns the existing user and no session. A conflict on accounts_pkey means the user's
    // own row exists, so the user is not new. Any other conflict is another row's email: the new
    // user is deleted, or they could sign in with no account.
    // shortcut: a stale accounts row with this email and no Supabase user still blocks signup,
    // fix when account deletion is built.
    if (session && violated !== 'accounts_pkey') {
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
    // A repeat signup of a user who has not confirmed yet: this user's own row exists.
    if (violated === 'accounts_pkey') {
      replySignupReceived()
      return
    }
    // Another row has this email (a seed, or a user deleted in Supabase). An error reply would
    // say that the email is known here, so reply as usual and report it: this person cannot sign in.
    if (violated === 'accounts_email_lower_unique') {
      logger.error(
        { err, userId: user.id },
        'Signup met an accounts row that already has its email'
      )
      Sentry.captureException(err)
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
      const { email, password } = req.body as z.infer<typeof LoginRequestSchema>

      const { data, error } = await createAuthClient().auth.signInWithPassword({
        email,
        password,
      })

      if (error) {
        if (isSupabaseUnavailable(error)) throw error
        // Don't expose the original error to the client. This is a security risk.
        logger.warn({ err: error }, 'Unable to signInWithPassword')
        throw HttpErrors.Unauthorized('Unable to sign in')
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
  const { refreshToken } = req.body as z.infer<typeof RefreshRequestSchema>

  const { data, error } = await createAuthClient().auth.refreshSession({
    refresh_token: refreshToken,
  })

  if (error || !data.session || !data.user) {
    if (isSupabaseUnavailable(error)) throw error
    // The Supabase error names the cause; the client gets one generic reply.
    logger.warn({ err: error }, 'Unable to refresh session')
    throw HttpErrors.Unauthorized('Unable to refresh session')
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
