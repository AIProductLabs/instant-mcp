# syntax=docker/dockerfile:1

# The official Instant MCP image: the npm package on a Node.js LTS base.
#
# The image installs a package that has already been published (or, in CI, the
# tarball packed from a pull request). It never compiles the source, so there
# is one build path: the one that produces the npm package.
#
#   docker build --build-arg INSTANT_MCP_VERSION=1.2.3 -t instant-mcp .
#
# See docs/how-to/run-with-docker.md for how to run it, and "Container image"
# in CONTRIBUTING.md for how it is published.

# ---- install: fetch the package and its runtime dependencies --------------
# Runs on the build machine's own architecture. The package and all of its
# dependencies are plain JavaScript (checked below), so the same files are
# copied into the image for every architecture and nothing is emulated.
FROM --platform=$BUILDPLATFORM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS install

# The version to install, and the version label of the image. Required.
ARG INSTANT_MCP_VERSION
# What npm installs. The default is the published version. CI sets a path
# under /context (the build context) to install a tarball made by `npm pack`.
ARG INSTANT_MCP_PACKAGE=instant-mcp@${INSTANT_MCP_VERSION}

WORKDIR /opt/instant-mcp
# No dependency needs its install script, so none runs (see "Dependencies" in
# CONTRIBUTING.md). The build fails if the installed version is not the one
# asked for, or if a dependency ships a compiled add-on, which would be for
# the wrong architecture in one of the images.
RUN --mount=type=bind,target=/context,readonly \
    set -eu; \
    if [ -z "${INSTANT_MCP_VERSION:-}" ]; then \
      echo "Set the version: --build-arg INSTANT_MCP_VERSION=<x.y.z>" >&2; exit 1; \
    fi; \
    echo '{ "private": true }' > package.json; \
    npm install --omit=dev --ignore-scripts --no-audit --no-fund --prefer-online \
      "${INSTANT_MCP_PACKAGE}"; \
    installed="$(node -p "require('./node_modules/instant-mcp/package.json').version")"; \
    if [ "${installed}" != "${INSTANT_MCP_VERSION}" ]; then \
      echo "Installed instant-mcp ${installed}, expected ${INSTANT_MCP_VERSION}" >&2; exit 1; \
    fi; \
    if find node_modules -name '*.node' | grep -q .; then \
      echo "A dependency ships a compiled add-on; install per architecture instead" >&2; exit 1; \
    fi; \
    rm -rf /root/.npm

# ---- the image -------------------------------------------------------------
# Nothing runs in this stage: it is the base image plus the installed files.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389

ARG INSTANT_MCP_VERSION
LABEL org.opencontainers.image.title="Instant MCP" \
      org.opencontainers.image.description="Turn an API you already have into a small, safe set of tools for an AI agent." \
      org.opencontainers.image.version="${INSTANT_MCP_VERSION}" \
      org.opencontainers.image.source="https://github.com/AIProductLabs/instant-mcp" \
      org.opencontainers.image.url="https://github.com/AIProductLabs/instant-mcp" \
      org.opencontainers.image.documentation="https://github.com/AIProductLabs/instant-mcp/blob/main/docs/how-to/run-with-docker.md" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.vendor="AI Product Labs"

ENV NODE_ENV=production \
    PATH=/opt/instant-mcp/node_modules/.bin:$PATH

COPY --from=install /opt/instant-mcp /opt/instant-mcp

# The "node" user of the base image, by number so that a platform can check
# that the image does not run as root without reading /etc/passwd.
USER 1000:1000

# A relative --config path, and relative paths inside a configuration, are
# read from here. Mount the configuration at /config/instant-mcp.yaml.
WORKDIR /config

# The default port. PORT changes it; the health check follows PORT.
EXPOSE 3000

# Node.js is the only tool the check needs; the base image has no curl.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# `docker run <image> <command> ...` runs any instant-mcp command. With no
# command the image serves /config/instant-mcp.yaml over HTTP on every
# interface, which instant-mcp refuses unless the configuration sets
# server.auth: the container then exits with the reason on stderr.
ENTRYPOINT ["instant-mcp"]
CMD ["serve", "--config", "/config/instant-mcp.yaml", "--transport", "http", "--host", "0.0.0.0"]
