# syntax=docker/dockerfile:1
# Humanizer: one container, the API server also serves the built web app. Nothing is stored: no volume.
# Debian rather than Alpine: the PDF path needs LibreOffice and pdf2docx (PyMuPDF, OpenCV), built for glibc.
FROM node:26-bookworm-slim AS base
RUN npm install -g pnpm@10.34.9
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/protocol/package.json packages/protocol/
RUN pnpm install --frozen-lockfile
COPY apps/web apps/web
COPY apps/server apps/server
COPY packages packages
RUN pnpm --filter @humanizer/web build
# Keep only what the server needs at runtime.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --prod --frozen-lockfile --filter "@humanizer/server..."

FROM node:26-bookworm-slim AS run
# curl: Coolify runs its health check inside the container. LibreOffice Writer exports the corrected PDF; complete fonts, never the PDF's embedded subsets: Liberation (Arial,
# Times, Courier metrics), Carlito and Caladea (Calibri, Cambria metrics), DejaVu for everything else.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui python3 python3-venv libglib2.0-0 curl \
      fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
COPY apps/server/pdf/requirements.txt /tmp/pdf-requirements.txt
RUN python3 -m venv /opt/pdftool \
 && /opt/pdftool/bin/pip install --no-cache-dir -r /tmp/pdf-requirements.txt \
 && rm /tmp/pdf-requirements.txt
ENV NODE_ENV=production \
    PORT=8787 \
    WEB_DIST=/app/apps/web/dist \
    PDF_PYTHON=/opt/pdftool/bin/python \
    SOFFICE=soffice \
    HOME=/tmp
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/server ./apps/server
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
WORKDIR /app/apps/server
USER node
EXPOSE 8787
# 127.0.0.1, not localhost: on Alpine localhost resolved to ::1 and the first Annamour deploy failed its check.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--import", "tsx", "src/index.ts"]
