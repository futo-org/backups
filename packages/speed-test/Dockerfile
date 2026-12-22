# speed-test Docker image

ARG ALPINE_VERSION=3.24
# Pinned alpine runtime base. NOTE: this digest is alpine:3.23's, so it must NOT
# be appended to the golang base tags (which reuse ${ALPINE_VERSION}).
ARG ALPINE_IMAGE=alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6

FROM golang:1.27.5-alpine${ALPINE_VERSION} AS dev
WORKDIR /src/packages/speed-test
# air is pinned: @latest broke michael's build when v1.67.2 started requiring a
# newer Go than this base image ships (bump air and the golang tag together).
RUN go install github.com/air-verse/air@v1.67.1
COPY packages/hybridjwt/ /src/packages/hybridjwt/
COPY packages/speed-test/go.mod packages/speed-test/go.sum ./
RUN go mod download
COPY packages/speed-test/ ./
EXPOSE 3050
CMD ["air", "-c", ".air.toml"]

FROM golang:1.27.5-alpine${ALPINE_VERSION} AS builder
WORKDIR /app/packages/speed-test

COPY packages/hybridjwt/ /app/packages/hybridjwt/
COPY packages/speed-test/go.mod packages/speed-test/go.sum ./
RUN go mod download

COPY packages/speed-test/ ./
RUN CGO_ENABLED=0 go build -o /speed-test .

FROM ${ALPINE_IMAGE}

RUN apk add --no-cache dumb-init \
    && addgroup -g 1000 speed-test && adduser -u 1000 -G speed-test -s /bin/sh -D speed-test

USER speed-test

COPY --from=builder /speed-test /usr/local/bin/speed-test

ENV SPEED_TEST_PORT=3050
EXPOSE 3050
CMD ["dumb-init", "speed-test"]
