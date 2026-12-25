# Zenith's business dashboard: the built interface and the server that keeps each person's session.
#
#   docker build -f zenith-dashboard-admin/Dockerfile -t zenith-dashboard-admin .     (from the repository's root)
#   docker run -p 4041:4041 -v ./dashboard.json:/config/dashboard.json:ro zenith-dashboard-admin
#
# In a container the dashboard listens on every interface, so it needs TLS: a proxy in front (`trustProxy`), or `sslKey`
# and `sslCert`.

# 1. Interface.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS interface
WORKDIR /repo/zenith-dashboard-admin
COPY zenith-dashboard-admin/package.json zenith-dashboard-admin/package-lock.json ./
RUN npm ci --ignore-scripts
COPY zenith-dashboard-core/src /repo/zenith-dashboard-core/src
COPY zenith-dashboard-admin/ ./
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
COPY zenith-dashboard-admin/server/ zenith-dashboard-admin/server/
RUN deno cache --frozen --config zenith-dashboard-admin/server/deno.json zenith-dashboard-admin/server/main.ts \
 && chmod -R a+rX "$DENO_DIR"
COPY --from=interface /repo/zenith-dashboard-admin/dist zenith-dashboard-admin/dist

ENV ZENITH_DASHBOARD_HOST=0.0.0.0 ZENITH_DASHBOARD_CONFIG_FILE=/config/dashboard.json
EXPOSE 4041
# The image's own `deno` user.
USER 1993:1993
ENTRYPOINT ["deno", "run", "--cached-only", "--frozen", "--allow-net", "--allow-read", "--allow-env", "--allow-write=/config", \
  "--config", "zenith-dashboard-admin/server/deno.json", "zenith-dashboard-admin/server/main.ts"]
