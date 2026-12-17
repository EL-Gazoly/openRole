FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY contracts ./contracts
RUN npx tsc -p tsconfig.json

FROM node:22-alpine
ARG SERVICE
ARG VERSION=dev
ENV NODE_ENV=production SERVICE=${SERVICE} APP_VERSION=${VERSION}
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist/shared ./dist/shared
COPY --from=build /app/dist/${SERVICE} ./dist/${SERVICE}
COPY contracts ./contracts
USER node
CMD ["sh", "-c", "exec node dist/${SERVICE}/main.js"]
