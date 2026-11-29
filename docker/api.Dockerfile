# API + worker image (same code, different command). Build context: repository root.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY simulator/package.json simulator/
RUN npm ci --omit=dev -w apps/api -w apps/worker --include-workspace-root

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache tini && addgroup -S app && adduser -S app -G app
COPY --from=deps /app/node_modules ./node_modules
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
COPY database ./database
COPY docs/api ./docs/api
# tsx is a runtime dependency here (TypeScript executed directly); see DECISIONS.md D-12
RUN npm install --no-save --prefix /app tsx@4 && mkdir -p /app/storage/uploads && chown -R app:app /app/storage
USER app
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:4000/ready || exit 1
# SIGTERM is forwarded by tini so server.ts can drain connections (graceful shutdown)
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["npx", "tsx", "src/server.ts"]
