FROM alpine:3.20

RUN apk add --no-cache g++ musl-dev \
    && adduser -D -u 1001 runner

WORKDIR /sandbox
USER runner