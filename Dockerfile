# Rook on Fly.io: code in /app, everything Rook writes (database, memos, anchor key) in /data, a persistent volume.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save tsx@4 && npm cache clean --force
COPY src ./src
COPY tsconfig.json ./
ENV NODE_ENV=production PORT=8787
WORKDIR /data
EXPOSE 8787
CMD ["node", "--import", "/app/node_modules/tsx/dist/esm/index.mjs", "/app/src/cli.ts", "bot"]
