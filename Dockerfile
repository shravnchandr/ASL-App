# Multi-stage Docker build for ASL Dictionary
# Stage 1: Build React frontend
FROM node:22-alpine AS frontend-builder

WORKDIR /app/frontend

# Copy package files
COPY package*.json ./

# Install ALL dependencies (including devDependencies for build)
RUN npm ci

# Copy source code
COPY src ./src
COPY public ./public
COPY index.html ./
COPY tsconfig*.json ./
COPY vite.config.ts ./
COPY eslint.config.js ./

# Set NODE_ENV to production for optimizations
ENV NODE_ENV=production

# Build frontend with production optimizations
RUN npm run build

# Stage 2: Python runtime with FastAPI
FROM python:3.11-slim

WORKDIR /app

# curl for the health check only. No compiler: every compiled package in
# requirements.txt (asyncpg, pydantic-core, uvloop, httptools, greenlet, ...) has a
# prebuilt Linux wheel for Python 3.11, and gcc would add ~150 MB to an image that
# must fit Artifact Registry's 0.5 GB free storage
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

# Fail the build rather than compile anything from source
ENV PIP_ONLY_BINARY=:all:

# Copy Python requirements
COPY requirements.txt ./

# Install Python dependencies
RUN pip install --no-cache-dir -r requirements.txt

# Copy Python application
COPY app.py ./
COPY config.py ./
COPY logger.py ./
COPY auth.py ./
COPY cache.py ./
COPY deps.py ./
COPY middleware.py ./
COPY routes ./routes
COPY db ./db
COPY python_code ./python_code

# Copy built frontend from previous stage
COPY --from=frontend-builder /app/frontend/dist ./dist

# Non-root user. The code stays root-owned and read-only to it; only logs/ and
# the SQLite directory docker-compose mounts a volume on (a new volume copies
# its owner) are writable. A `chown -R /app` here would copy every file into a
# new layer, ~85 MB of duplicated frontend
RUN useradd -m -u 1000 appuser \
    && mkdir -p logs data \
    && chown appuser:appuser logs data

USER appuser

# Listens on $PORT (Cloud Run sets it, usually 8080), else 8000
ENV PORT=8000
# SQLite in the one directory appuser can write (the code in /app is read-only to
# it), so a bare `docker run` works. Cloud Run (Neon) and docker-compose set their own
ENV DATABASE_URL=sqlite+aiosqlite:////app/data/asl_feedback.db
EXPOSE 8000

# Health check (using curl instead of requests library); Cloud Run ignores it
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD curl -f "http://localhost:${PORT}/health" || exit 1

# Run the application; exec so uvicorn receives the platform's stop signal
CMD exec python -m uvicorn app:app --host 0.0.0.0 --port "${PORT}"
