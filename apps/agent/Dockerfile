# Voice agent image. Build from the repository root:  docker build -f apps/agent/Dockerfile -t ai-tutor-agent .
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci -w @ai-tutor/agent --include-workspace-root
COPY tsconfig.base.json ./
COPY apps/agent apps/agent
RUN npm run build -w @ai-tutor/agent

FROM node:22-bookworm-slim
# ffmpeg encodes each learner turn as Opus in WebM before upload.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci -w @ai-tutor/agent --omit=dev && npm cache clean --force
COPY --from=build /repo/apps/agent/dist apps/agent/dist
WORKDIR /app/apps/agent
# Downloads the turn detector and VAD model files into the image, so a new process starts without them.
RUN chown -R node:node /app/apps/agent
USER node
RUN node dist/src/main.js download-files
CMD ["node", "dist/src/main.js", "start"]
