# The client-access image (BE-01, BE-19): build from the repository root with
#   docker build -f deploy/client-access/Dockerfile -t client-access:<commit> .
# The container's command is the execution role; configuration comes from the environment only.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY vendor ./vendor
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
COPY api/v1 ./api/v1
COPY vendor/dartbot/package.json ./vendor/dartbot/package.json
# Readable for the non-root user whatever mode the files have in the checkout (the contract is read-only there).
RUN chmod -R a+rX /app/api /app/migrations /app/vendor /app/dist
USER node
ENTRYPOINT ["node", "dist/src/entry.js", "client-access"]
CMD ["api"]
