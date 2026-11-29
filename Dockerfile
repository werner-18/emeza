# E-Meza API image: builds the React app from frontend/, then runs Express +
# Socket.IO from backend/. Used by Railway/Fly/a plain VPS. Render can use
# render.yaml instead.
#
# Build from the REPOSITORY ROOT (the image needs both folders):
#   docker build -t e-meza .
#   docker run -p 3001:3001 --env-file backend/.env -v e-meza-data:/data e-meza

FROM node:20-bookworm-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install
COPY frontend ./
RUN npm run build

FROM node:20-bookworm-slim
WORKDIR /app/backend
ENV NODE_ENV=production \
    PORT=3001 \
    UPLOAD_DIR=/data/uploads
COPY backend/package.json backend/package-lock.json* ./
RUN (npm ci --omit=dev || npm install --omit=dev) && npm cache clean --force
COPY backend ./
# The API serves the SPA from ../frontend/dist when that build exists.
COPY --from=web /app/frontend/dist /app/frontend/dist
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 3001
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "server/index.js"]
