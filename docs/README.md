# Docs

Some of these describe what the API does; one is only partly built. **The table says which is which**, and that one repeats it in a status block at the top of the file.

| Document | What it is |
| --- | --- |
| [FEATURES.md](FEATURES.md) | What the API actually does today |
| [OPENAPI_BEST_PRACTICES.md](OPENAPI_BEST_PRACTICES.md) | Conventions the generated document follows |
| [GITHUB_ACTIONS_MIGRATIONS.md](GITHUB_ACTIONS_MIGRATIONS.md) | **Partly implemented.** `verify-migrations` runs; applying migrations to a real database does not |

The API's own reference is the generated OpenAPI document, served at
`/docs` in non-production environments.
