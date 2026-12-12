# API image. Build from the repository root:  docker build -f apps/api/Dockerfile -t ai-tutor-api .
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci -w @ai-tutor/api --include-workspace-root
COPY tsconfig.base.json ./
COPY apps/api apps/api
RUN npm run build -w @ai-tutor/api

FROM node:22-bookworm-slim
# ffmpeg converts browser recordings (webm/opus, mp4/aac) to the 16 kHz WAV the pipeline scores.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci -w @ai-tutor/api --omit=dev && npm cache clean --force
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY apps/api/prompts apps/api/prompts
COPY apps/api/migrations apps/api/migrations
WORKDIR /app/apps/api
RUN mkdir -p data calibration && chown node:node data calibration
USER node
EXPOSE 8080
# The same image runs the background worker with:  node dist/worker.js   (JOB_RUNNER=hatchet)
# and applies migrations with:                    node dist/cli/migrate.js
CMD ["node", "dist/server.js"]
