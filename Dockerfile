FROM node:22-bookworm-slim

WORKDIR /app

# Install Python 3.11+ with a dedicated virtual environment so dependencies
# are resolved from /opt/venv even with PYTHONNOUSERSITE=1 and no VIRTUAL_ENV.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv

COPY python/requirements.txt ./python/requirements.txt
RUN /opt/venv/bin/pip install --no-cache-dir -r python/requirements.txt

# Copy Bun to honor the repository's bun.lock (no package-lock.json exists).
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

# Build dist/index.html so server.ts enters production static mode instead of
# starting Vite dev middleware.
RUN npm run build

ENV NODE_ENV=production
ENV PYTHON_BIN=/opt/venv/bin/python3
ENV PORT=3000

EXPOSE 3000

CMD ["npm", "start"]
