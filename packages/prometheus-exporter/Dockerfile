# prometheus-exporter Docker image

ARG ALPINE_VERSION=3.24
# Pinned alpine runtime base. NOTE: this digest is alpine:3.23's, so it must NOT
# be appended to the golang base tags (which reuse ${ALPINE_VERSION}).
ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6

FROM golang:1.27.5-alpine${ALPINE_VERSION} AS dev
WORKDIR /src/packages/prometheus-exporter
# air is pinned: @latest broke michael's build when v1.67.2 started requiring a
# newer Go than this base image ships (bump air and the golang tag together).
RUN go install github.com/air-verse/air@v1.67.1
COPY packages/prometheus-exporter/go.mod packages/prometheus-exporter/go.sum ./
RUN go mod download
COPY packages/prometheus-exporter/ ./
EXPOSE 3070
CMD ["air", "-c", ".air.toml"]

FROM golang:1.27.5-alpine${ALPINE_VERSION} AS builder
WORKDIR /app/packages/prometheus-exporter

COPY packages/prometheus-exporter/go.mod packages/prometheus-exporter/go.sum ./
RUN go mod download

COPY packages/prometheus-exporter/ ./
RUN CGO_ENABLED=0 go build -o /prometheus-exporter .

FROM ${ALPINE_IMAGE}

RUN apk add --no-cache dumb-init \
    && addgroup -g 1000 prometheus-exporter && adduser -u 1000 -G prometheus-exporter -s /bin/sh -D prometheus-exporter

USER prometheus-exporter

COPY --from=builder /prometheus-exporter /usr/local/bin/prometheus-exporter

ENV PROMETHEUS_EXPORTER_PORT=3070
EXPOSE 3070
CMD ["dumb-init", "prometheus-exporter"]
