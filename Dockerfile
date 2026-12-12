FROM node:22-alpine AS base

# corepack picks the pnpm version from "packageManager" in package.json
RUN corepack enable

WORKDIR /app

# install deps first so we can cache them
COPY package*.json pnpm-lock.yaml ./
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

FROM runner AS dev

WORKDIR /app

COPY --from=builder --chown=express:express /app/.env /app/.env

CMD ["node", "./dist/server.mjs"]

FROM runner AS prod

WORKDIR /app

# Set here, not in base: NODE_ENV=production during the install would skip the build tools.
ENV NODE_ENV=production

CMD ["node", "./dist/server.mjs"]
