# syntax=docker/dockerfile:1

# ---- 1. Install all dependencies (cached unless a package.json / lockfile changes)
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci

# ---- 2. Production build of the API (tsc) and the web app (vite)
FROM deps AS build
COPY . .
RUN npm run build

# ---- 3. Production-only dependencies for the API
FROM node:22-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace apps/api && npm cache clean --force

# ---- 4. Runtime image: the API serves the built web app from the same origin
FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3002 \
    DATA_DIR=/app/data \
    WEB_DIST_DIR=/app/apps/web/dist \
    KB_DIR=/app/apps/api/kb
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY apps/api/kb ./apps/api/kb
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 3002
CMD ["node", "apps/api/dist/index.js"]
