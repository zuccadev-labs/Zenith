# Zenith backend: one standalone binary (deno compile) on a minimal, non-root runtime.
#
#   docker build -t zenith-backend zenith-backend/
#   docker run -p 1409:1409 -e APP1_MASTER_KEY=… -e MONGO_URI=… zenith-backend
#
# The engine-auth facade verifies tokens through FFI with libzutool_auth_core (engine-auth 0.2.0) or
# the older libzutool_auth: mount the libraries and point `engineAuth.libDir` (or SYNCBIN_LIB_DIR) at them.

# 1. Build — Debian (glibc), the same libc as the runtime image.
FROM denoland/deno:2.9.10@sha256:1a0ab94dea00a082299e85063c19ffb821ab797f3c5f7539212a866bb1ebe34c AS builder

WORKDIR /app

# Dependencies first, so source changes reuse this layer. --frozen: exactly what deno.lock says,
# with its integrity hashes; a deno.json that no longer matches the lock fails the build.
COPY deno.json deno.lock ./
RUN deno install --frozen

COPY src/ src/
COPY apps.config.ts config-loader.ts ./

# mod.ts loads apps.config.ts and config-loader.ts with a computed import(), which `deno compile`
# cannot follow: --include embeds them (without it the binary failed at startup: "Module not found").
# Same permissions as `deno task compile`, plus FFI for the engine-auth binding and
# Deno KV (cloud.ts opens it at startup).
RUN deno compile --unstable-kv --allow-net --allow-read --allow-env --allow-write --allow-sys --allow-ffi \
      --include apps.config.ts --include config-loader.ts \
      --no-check --output zenith-server src/mod.ts --mode=production

# 2. Runtime — Debian slim, not distroless: @node-rs/argon2 picks its glibc build by reading
# /usr/bin/ldd, which distroless lacks, and then fails loading the musl one.
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

# Debian security updates on top of the base image (Trivy fails the CI on fixed CRITICAL/HIGH).
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 10001 zenith \
 && useradd --system --uid 10001 --gid 10001 --home-dir /data --create-home zenith
WORKDIR /app
COPY --from=builder /app/zenith-server /app/zenith-server

# Deno KV and runtime data live in /data. With a read-only root filesystem, mount /data
# writable and /tmp writable *with exec*: native addons are extracted there and loaded.
# Uploaded file contents (ZENITH_FILES_DIR) and the cells' storage (ZENITH_CELLS_DIR) too: /app is read-only for the
# zenith user, and without the second one the server did not boot.
ENV ZENITH_MODE=production DENO_DIR=/data HOME=/data ZENITH_FILES_DIR=/data/files ZENITH_CELLS_DIR=/data/cells
VOLUME ["/data"]
# 1409: the API. 9090: Prometheus metrics, only when ZENITH_METRICS_PORT=9090 (the Helm chart sets it).
EXPOSE 1409 9090
# Numeric, so Kubernetes can verify runAsNonRoot without reading /etc/passwd.
USER 10001:10001

ENTRYPOINT ["/app/zenith-server"]
