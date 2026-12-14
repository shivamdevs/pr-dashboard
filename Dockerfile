# pr-dashboard as a container. It has no packages to install: Bun runs the source.
#
#   docker run -d --name pr-dashboard -p 127.0.0.1:4280:4280 \
#     -v pr-dashboard:/data -v "$HOME/.config/pr-dashboard/tokens:/run/secrets/tokens:ro"
#     ghcr.io/shivamdevs/pr-dashboard
#
# GitHub tokens come from PRDASH_TOKENS or the file PRDASH_TOKENS_FILE points at (one per
# line; see the README). Tracked repositories and groups are kept in /data.
FROM oven/bun:1-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

ARG VERSION=dev
ENV NODE_ENV=production \
    PORT=4280 \
    PRDASH_BIND=0.0.0.0 \
    PRDASH_HOME=/data \
    PRDASH_TOKENS_FILE=/run/secrets/tokens \
    PRDASH_VERSION=$VERSION

RUN mkdir -p /data && chown bun:bun /data
VOLUME /data
USER bun
EXPOSE 4280
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:4280/api/health >/dev/null || exit 1

LABEL org.opencontainers.image.source="https://github.com/shivamdevs/pr-dashboard" \
      org.opencontainers.image.description="A dashboard of your GitHub pull requests across accounts and repositories"

CMD ["bun", "src/server.ts"]
