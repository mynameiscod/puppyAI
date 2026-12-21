FROM node:24-alpine AS base
WORKDIR /app
# The test database is not needed in an image.
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/

FROM base AS build
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM base AS deps
RUN npm ci --omit=dev -w server --no-audit --no-fund

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app ./
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
# Owned by the app user, so the volume mounted here is writable.
RUN mkdir -p /app/media && chown node:node /app/media
WORKDIR /app/server
USER node
EXPOSE 4100
CMD ["node", "dist/index.js"]
