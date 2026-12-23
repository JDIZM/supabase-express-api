# Docs

Start with the [project README](../README.md). These pages have the detail.

| Page | What it covers |
| --- | --- |
| [Database](database.md) | Tables, foreign keys, emails, migrations and sample data |
| [Security](security.md) | Sign-in, roles, invitations, rate limits, row-level security, keys, the audit log and log redaction |
| [Deployment](deployment.md) | Docker, production configuration, CI, migrations and releases |
| [Debugging](debugging.md) | Debugger, logs, SQL and tokens |
| [Upgrading](upgrading.md) | Breaking changes in each major version |
| [OpenAPI best practices](OPENAPI_BEST_PRACTICES.md) | How to write the schemas for the generated API document |

The reference for each route is the generated OpenAPI document. The app serves it at `/docs` when `NODE_ENV` is not `production`.
