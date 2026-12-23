# Debugging

## VS Code

[`.vscode/launch.json`](../.vscode/launch.json) has two configurations.

To start the API with the debugger:

1. Set a breakpoint in a TypeScript file.
2. Open Run and Debug, and select "Debug API with tsx".
3. Press F5.

To attach to an API that already runs:

1. Start it with the inspector. You can also run the task "pnpm: dev with debugging".

   ```bash
   pnpm tsx --inspect src/server.ts
   ```

2. Select "Attach to Running Server" and press F5. VS Code connects to port 9229.

Neither one restarts when you change a file. `pnpm dev` does, but it has no debugger.

## Chrome

1. Start the API. It stops on the first line and waits.

   ```bash
   pnpm tsx --inspect-brk src/server.ts
   ```

2. Open `chrome://inspect` and select "Open dedicated DevTools for Node".

## Logs

The app writes JSON logs. `pnpm dev` makes them easier to read.

- `LOG_LEVEL` sets how much you see. The default is `debug`, or `info` in production.
- Each request has an id. The app takes it from the `x-request-id` header, or makes a new one. Search for the id to find the lines of a request.
- Every request has a `request completed` line at `info`. A server error (5xx) has a `request errored` line at `error` instead. For an unexpected error, that line holds the cause.
- Most refused requests (4xx) also have a line at `warn` with the reason. A refused login logs its reason at `error` instead.
- Some detail lines have no request id. Examples are the lines for a bad token, a rate limit and a failed login.

### SQL

To log each query with its parameters, set `LOG_SQL=true`. The lines are at `debug` level. The parameters hold personal data, so startup fails if you set it in production.

To see the SQL of one query without running it, call `.toSQL()`:

```typescript
console.log(db.select().from(accounts).toSQL())
```

## Tokens

`pnpm token-test` reads a Supabase access token. It needs `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.

```bash
# Make sure that the token is valid, and show what is in it
pnpm token-test --token=<jwt-token> --show-payload --check-expiry

# Show what is in it, without a check
pnpm token-test --token=<jwt-token> --decode-only
```
