# Zenith's dashboard for developers: the built interface and the server that keeps the credentials.
#
#   docker build -f zenith-dashboard-dev/Dockerfile -t zenith-dashboard-dev .     (from the repository's root)
#   docker run -p 4040:4040 -v ./dashboard.json:/config/dashboard.json:ro zenith-dashboard-dev
#
# In a container the dashboard listens on every interface, so its configuration needs users with hashed passwords and,
# unless a proxy with TLS is in front (`trustProxy`), `sslKey` and `sslCert`.

# 1. Interface.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS interface
WORKDIR /repo/zenith-dashboard-dev
COPY zenith-dashboard-dev/package.json zenith-dashboard-dev/package-lock.json ./
RUN npm ci --ignore-scripts
COPY zenith-dashboard-core/src /repo/zenith-dashboard-core/src
COPY zenith-dashboard-dev/ ./
RUN npm run build

# 2. Server.
FROM denoland/deno:2.9.10@sha256:1a0ab94dea00a082299e85063c19ffb821ab797f3c5f7539212a866bb1ebe34c
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o 1993 -g 1993 /config
WORKDIR /app
COPY zenith-backend/src/security/internal-token.ts zenith-backend/src/security/
COPY zenith-dashboard-core/server/ zenith-dashboard-core/server/
COPY zenith-dashboard-dev/server/ zenith-dashboard-dev/server/
RUN deno cache --frozen --config zenith-dashboard-dev/server/deno.json zenith-dashboard-dev/server/main.ts \
 && chmod -R a+rX "$DENO_DIR"
COPY --from=interface /repo/zenith-dashboard-dev/dist zenith-dashboard-dev/dist

ENV ZENITH_DASHBOARD_HOST=0.0.0.0 ZENITH_DASHBOARD_CONFIG_FILE=/config/dashboard.json
EXPOSE 4040
# The image's own `deno` user.
USER 1993:1993
ENTRYPOINT ["deno", "run", "--cached-only", "--frozen", "--allow-net", "--allow-read", "--allow-env", "--allow-write=/config", \
  "--config", "zenith-dashboard-dev/server/deno.json", "zenith-dashboard-dev/server/main.ts"]
