FROM node:22-alpine

RUN adduser -D -u 1001 runner

WORKDIR /sandbox
USER runner