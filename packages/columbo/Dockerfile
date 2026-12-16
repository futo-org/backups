ARG ALPINE_VERSION=3.24
# Pinned alpine runtime base. NOTE: this digest is alpine:3.23's, so it must NOT
# be appended to the golang base tag (which reuses ${ALPINE_VERSION}).
ARG ALPINE_IMAGE=alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

FROM golang:1.27.5-alpine${ALPINE_VERSION} AS builder
WORKDIR /app
RUN apk add --no-cache git

COPY packages/columbo/go.mod packages/columbo/go.sum ./
RUN go mod download

COPY packages/columbo/ ./
COPY .git /repository/.git
RUN go run ./cmd/embed-repository -repo /repository -output internal/source/embedded
RUN CGO_ENABLED=0 go build -o /columbo .

FROM ${ALPINE_IMAGE}

RUN apk add --no-cache dumb-init \
    && addgroup -g 1000 columbo && adduser -u 1000 -G columbo -s /bin/sh -D columbo

USER columbo

COPY --from=builder /columbo /usr/local/bin/columbo

ENV COLUMBO_PORT=3060
ENV GOMEMLIMIT=320MiB
EXPOSE 3060
CMD ["dumb-init", "columbo"]
