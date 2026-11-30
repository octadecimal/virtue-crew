FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci
COPY client/ client/
COPY server/ server/
RUN npm --ignore-scripts run build --workspace server && npm run build --workspace client && npm ci --omit=dev --workspace server
COPY changelog.json server/dist/changelog.json

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DB_PATH=/data/virtue-crew.sqlite
RUN install -d -o node -g node /data
COPY LICENSE ./
COPY --from=build /app/node_modules/ node_modules/
COPY --from=build /app/server/package.json server/package.json
COPY --from=build /app/server/dist/ server/dist/
COPY --from=build /app/client/dist/ client/dist/
USER node
EXPOSE 8080
CMD ["node", "server/dist/main.js"]
