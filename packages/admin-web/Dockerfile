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
ARG ALPINE_IMAGE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
ARG NGINX_IMAGE=docker.io/nginxinc/nginx-unprivileged:1.31-alpine@sha256:2ddec616f1cb58bcac057aa388f28cb81e35137641ef4226d321714499329bd1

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

FROM node:26.15.1-alpine${ALPINE_VERSION}@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS dev
WORKDIR /app
RUN apk add --no-cache bash && npm install -g pnpm@10.28.1
ENV NODE_ENV="development"

COPY --from=manifests /src ./
RUN pnpm install --frozen-lockfile

COPY . ./
RUN pnpm --filter @common/server build

EXPOSE 5174
CMD ["pnpm", "--filter", "admin-web", "dev", "--host", "0.0.0.0", "--port", "5174"]

FROM node:26.15.1-alpine${ALPINE_VERSION}@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS builder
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
