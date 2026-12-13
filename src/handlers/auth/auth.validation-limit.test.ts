import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

// validateRequest runs after the limiter, so a rejected body still counts as a failed request.
it('given six malformed login bodies from one address, when the sixth arrives, then 429', async () => {
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    statuses.push((await request(ctx.app).post('/login').send({})).status)
  }

  expect(statuses).toEqual([400, 400, 400, 400, 400, 429])
})
