FROM node:24-alpine AS base

# corepack picks the pnpm version from "packageManager" in package.json
RUN corepack enable

WORKDIR /app

# install deps first so we can cache them
# pnpm-workspace.yaml holds the install-script allowlist and the release-age rule
COPY package*.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS builder

WORKDIR /app

COPY . .

RUN mkdir dist

RUN pnpm build

FROM base AS runner

WORKDIR /app

RUN addgroup --system --gid 1001 express
RUN adduser --system --uid 1001 express

COPY --from=builder --chown=express:express /app/node_modules /app/node_modules
COPY --from=builder --chown=express:express /app/dist /app/dist
COPY --from=builder --chown=express:express /app/package.json /app/package.json

USER express

EXPOSE 4000

FROM runner AS prod

WORKDIR /app

# Set here, not in base: NODE_ENV=production during the install would skip the build tools.
ENV NODE_ENV=production

# wget is part of the alpine image. The shell reads PORT when the check runs.
HEALTHCHECK --timeout=5s CMD wget -q -Y off -O /dev/null "http://127.0.0.1:${PORT:-4000}/health" || exit 1

CMD ["node", "./dist/server.mjs"]
