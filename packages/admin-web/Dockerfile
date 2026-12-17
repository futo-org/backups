# admin-web Docker image
# The admin SPA: SvelteKit adapter-static served by unprivileged nginx, which
# also proxies /api to yucca-admin-api so the UI, the OIDC callback and the
# session cookies share one origin.
#
# References:
# ===========
# https://svelte.dev/docs/kit/adapter-static
# https://github.com/nginx/docker-nginx-unprivileged

ARG ALPINE_VERSION=3.24
ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6
ARG NGINX_IMAGE=docker.io/nginxinc/nginx-unprivileged:1.31-alpine@sha256:2ddec616f1cb58bcac057aa388f28cb81e35137641ef4226d321714499329bd1

FROM amd64/node:26.15.1-alpine3.24@sha256:6a1f1c7fc7bc6951222e91d92f7495652d7eaea1188c3adc39bc3f82aa7ee061 AS node-amd64
FROM arm64v8/node:26.15.1-alpine3.24@sha256:c09ba67781af8031539764a253e37e5ae7c91307afdf45b6744897d5d3e56638 AS node-arm64
FROM node-${TARGETARCH} AS node-base

# Manifest stage: keep only package.jsons + workspace files so the pnpm-install
# layer is cached on lockfile/manifest changes only (not every src edit).
FROM ${ALPINE_IMAGE} AS manifests
WORKDIR /src
COPY . ./
RUN find . -type d -name node_modules -prune -exec rm -rf {} + && \
    find . -type f \
      ! -name 'package.json' \
      ! -name 'pnpm-lock.yaml' \
      ! -name 'pnpm-workspace.yaml' \
      ! -name '.npmrc' \
      -delete && \
    find . -type d -empty -delete

FROM node-base AS dev
WORKDIR /app
RUN apk add --no-cache bash && npm install -g pnpm@10.28.1
ENV NODE_ENV="development"

COPY --from=manifests /src ./
RUN pnpm install --frozen-lockfile

COPY . ./
RUN pnpm --filter @common/server build

EXPOSE 5174
CMD ["pnpm", "--filter", "admin-web", "dev", "--host", "0.0.0.0", "--port", "5174"]

FROM node-base AS builder
WORKDIR /build-stage
COPY --from=manifests /src ./
RUN npm install -g pnpm@10.28.1 && pnpm install --frozen-lockfile --filter admin-web...
COPY . ./
RUN pnpm --filter @common/server build && \
    NODE_ENV=production pnpm --filter admin-web build

FROM ${NGINX_IMAGE}
COPY packages/admin-web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /build-stage/packages/admin-web/build /usr/share/nginx/html
EXPOSE 8080
