import {
  AuthTokenDataSchema,
  LoginRequestSchema,
  SignupRequestSchema,
} from '@/docs/openapi-schemas.ts'
import { createDbAccount } from '@/handlers/accounts/accounts.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { logger } from '@/helpers/logger.ts'
import { asyncHandler } from '@/helpers/request.ts'
import { getSupabaseAdmin, supabase } from '@/services/supabase.ts'
import type { User } from '@supabase/supabase-js'
import type { NextFunction, Request, Response } from 'express'
import type { z } from 'zod'

export const signUpWithSupabase = async (
  email: string,
  password: string
): Promise<User | Error> => {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
  })

  if (error || !data?.user) {
    logger.error({ error }, 'Unable to sign up with Supabase')
    return new Error('Unable to sign up', {
      cause: error,
    })
  }

  return data.user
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

  const user = await signUpWithSupabase(email, password)

  if (!user || user instanceof Error) {
    // Don't expose the original error to the client. This is a security risk.
    // eg "code": "user_already_exists"
    // We also don't want to throw errors in the handler, because they will be caught by the asyncHandler and reported to Sentry.
    const response = apiResponse.error(HttpErrors.Unauthorized('Unable to sign up'))
    res.status(response.code).send(response)
    return
  }

  // Let Supabase provide us the UUID for the account.
  let dbAccountId: string
  try {
    dbAccountId = await createDbAccount({ email, fullName, phone, uuid: user.id })
  } catch (err) {
    // A unique violation (23505) means an accounts row already exists, so this request did not
    // create the user: never delete it. Otherwise the user has no account and could not sign up
    // again, so remove it and let a retry start clean.
    // shortcut: a stale accounts row with this email and no Supabase user still blocks signup,
    // fix when account deletion is built.
    if ((err as { cause?: { code?: string } }).cause?.code !== '23505') {
      try {
        const { error } = await getSupabaseAdmin().auth.admin.deleteUser(user.id)
        if (error) throw error
      } catch (cleanupError) {
        logger.error(
          { cleanupError, userId: user.id },
          'Unable to delete the Supabase user after a failed account insert'
        )
      }
    }
    throw err
  }

  const response = apiResponse.success<string>(
    HttpStatusCode.OK,
    `Account created in DB with id: ${dbAccountId}`,
    'Signup successful'
  )

  res.status(response.code).send(response)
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

      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      })

      if (error) {
        // Don't expose the original error to the client. This is a security risk.
        // We also don't want to throw errors in the handler, because they will be caught by the asyncHandler and reported to Sentry.
        logger.error({ error }, 'Unable to signInWithPassword')
        const response = apiResponse.error(HttpErrors.Unauthorized('Unable to sign in'))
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
