# OpenAPI Best Practices Guide

## Schema Organization Strategy

### 1. Core Entity Schemas

Define fundamental business objects once:

```typescript
// Primary entities
export const AccountSchema = z.object({...}).openapi("Account");
export const WorkspaceSchema = z.object({...}).openapi("Workspace");
export const ProfileSchema = z.object({...}).openapi("Profile");
```

### 2. Parameter Schemas

Standardize common parameter patterns:

```typescript
// Reusable parameter objects
export const UuidParamOnlySchema = z
  .object({
    id: z.uuid().describe("UUID identifier")
  })
  .openapi("UuidParamOnly");

export const WorkspaceHeaderSchema = z
  .object({
    "x-workspace-id": z.uuid().describe("Workspace ID for context")
  })
  .openapi("WorkspaceHeader");
```

### 3. Request/Response Data Schemas

Create composed data structures:

```typescript
// Complex response data
export const UserProfileDataSchema = z
  .object({
    account: AccountSchema,
    workspaces: z.array(UserWorkspaceInfoSchema),
    workspaceCount: z.number()
  })
  .openapi("UserProfileData");
```

### 4. Standardized Response Patterns

Eliminate repetitive response structures:

```typescript
// Pagination patterns
export const AccountsWithPaginationDataSchema = z
  .object({
    accounts: z.array(AccountSchema),
    pagination: PaginationSchema
  })
  .openapi("AccountsWithPaginationData");
```

## Zod vs $ref Decision Framework

### Choose Zod Schema Approach When:

- ✅ **Runtime validation is critical**
- ✅ **End-to-end type safety is priority**
- ✅ **Team is TypeScript-focused**
- ✅ **You want single source for validation + docs**

### Consider $ref Approach When:

- ⚠️ **API documentation is primary concern**
- ⚠️ **Need multi-language client generation**
- ⚠️ **Maximum OpenAPI ecosystem compatibility required**
- ⚠️ **Team includes non-TypeScript developers**

### Hybrid Approach Benefits:

- 🎯 **Best of both worlds**
- 🎯 **Keep Zod for validation in route handlers**
- 🎯 **Generate clean OpenAPI with proper $ref usage**
- 🎯 **Use tools like `openapi-typescript` for type generation**

## Implementation Guidelines

### Schema Naming Conventions

```typescript
// Entity schemas: [Entity]Schema
AccountSchema, WorkspaceSchema, ProfileSchema;

// Request schemas: [Entity][Action]Schema
LoginRequestSchema, SignupRequestSchema;

// Response data schemas: [Description]DataSchema
UserProfileDataSchema, AccountsWithPaginationDataSchema;

// Parameter schemas: [Description]Schema
UuidParamOnlySchema, WorkspaceHeaderSchema;

// Simple reference schemas: Simple[Entity]Schema
SimpleAccountSchema, SimpleWorkspaceSchema;
```

### Naming Pattern

`.openapi("Name")` on a schema is all it needs: the generator adds every named schema that a route
uses to `components`. Do not call `registry.register` for it.

Request bodies, params and queries go in `src/request-schemas.ts`, so validation and the spec read
the same object. Reply schemas go in `src/docs/openapi-schemas.ts`.

### Route Definition Pattern

```typescript
// Use named schemas instead of inline definitions
registry.registerPath({
  method: "post",
  path: "/login",
  request: {
    body: {
      content: {
        "application/json": {
          schema: LoginRequestSchema // ✅ Named schema
        }
      }
    }
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: SuccessResponseSchema.extend({
            data: AuthTokenDataSchema // ✅ Named schema
          })
        }
      }
    }
  }
});
```

## Migration Strategy for Existing APIs

### Phase 1: Audit Existing Schemas

1. Identify all inline schema definitions
2. Group similar patterns together
3. Count usage frequency of each pattern

### Phase 2: Create Named Schemas

1. Extract common patterns to named schemas
2. Use descriptive, consistent naming
3. Add proper OpenAPI metadata

### Phase 3: Replace Inline Definitions

1. Start with most frequently used patterns
2. Update route definitions to use named schemas
3. Verify with TypeScript checks and tests

### Phase 4: Optimize and Standardize

1. Look for opportunities to compose existing schemas
2. Create standardized response patterns
3. Add comprehensive documentation

## Tools and Ecosystem

### Recommended Tools

- **Validation**: Continue using Zod for runtime validation
- **Documentation**: `@asteasolutions/zod-to-openapi` for generation
- **Types**: Consider `openapi-typescript` for client type generation
- **Testing**: Use generated schemas for API contract testing

### Integration Points

- **CI/CD**: Validate OpenAPI spec in build pipeline
- **Documentation**: Auto-generate API docs from schemas
- **Testing**: Use schemas for request/response validation
- **Drift test**: `src/docs/openapi.test.ts` fails when a route is missing from the spec, the spec lists a route nothing serves, a route's middleware errors are not listed, or a reply no longer parses with its spec schema. The reply check covers only the routes listed in `cases`: add a case when you add or change a reply.
- **Monitoring**: Track schema compliance in production
