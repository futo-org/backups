ARG ALPINE_VERSION=3.24

FROM amd64/node:26.15.1-alpine3.24@sha256:6a1f1c7fc7bc6951222e91d92f7495652d7eaea1188c3adc39bc3f82aa7ee061 AS node-amd64
FROM arm64v8/node:26.15.1-alpine3.24@sha256:c09ba67781af8031539764a253e37e5ae7c91307afdf45b6744897d5d3e56638 AS node-arm64
FROM node-${TARGETARCH} AS node-base

FROM node-base AS builder
WORKDIR /build
RUN npm install -g pnpm@10.28.1

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/mock-resend-provider/package.json ./packages/mock-resend-provider/
RUN pnpm install --frozen-lockfile --filter mock-resend-provider

COPY packages/mock-resend-provider ./packages/mock-resend-provider
RUN pnpm --filter mock-resend-provider build
RUN pnpm --filter mock-resend-provider deploy /deploy --prod --legacy

FROM node-base
WORKDIR /usr/src/app
COPY --from=builder /deploy ./
USER node
ENV NODE_ENV=production
EXPOSE 80
CMD ["node", "dist/index.js"]
