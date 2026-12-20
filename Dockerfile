# Образ стенда. Код монтируется в /app, зависимости ставит make setup.
FROM node:26-alpine

RUN apk add --no-cache make curl postgresql-client

WORKDIR /app
