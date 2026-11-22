# syntax=docker/dockerfile:1
# One Lockstep image for the local architecture: node, python, uv, go and git, with Lockstep
# installed from an npm tarball. release/image.mjs builds it from a context that holds only this
# file and the tarball, and tags it lockstep:<version>. It is never pushed.
#
# Base images are pinned by the digest of their multi-architecture index, read with
# `docker image inspect --format '{{json .RepoDigests}}'` after a pull on 2026-11-18.
# node 26.7.0 is the pinned release toolchain (docs/install.md); go 1.26.11; uv 0.11.26.
ARG NODE_IMAGE=node:26.7.0-slim@sha256:5758d367d7b4f48b73a9bb3530e687e47efb289f3b43f9c0450a25225ae0db5d
ARG GO_IMAGE=golang:1.26@sha256:4165ee6bf3b7811fd7b40373290405c83d0167dcb87ee5f29c427cdcef45ff8f
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.11.26@sha256:3d868e555f8f1dbc324afa005066cd11e1053fc4743b9808ca8025283e65efa5

FROM ${GO_IMAGE} AS go
FROM ${UV_IMAGE} AS uv

FROM ${NODE_IMAGE}
# python3 runs the generated Python client in `check`; git is for `routes github:` and the kit's
# own checks. No compiler toolchain beyond go is installed.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates git python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
COPY --from=go /usr/local/go /usr/local/go
COPY --from=uv /uv /uvx /usr/local/bin/
# GOTOOLCHAIN=local: go never downloads another toolchain on its own.
ENV PATH=/usr/local/go/bin:$PATH \
    GOTOOLCHAIN=local \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

# The tarball is a build argument: its file name in the build context and its sha256, which is
# checked before npm reads it. --ignore-scripts: no install script of Lockstep or of a dependency runs.
ARG LOCKSTEP_TARBALL
ARG LOCKSTEP_TARBALL_SHA256
ARG LOCKSTEP_VERSION
COPY ${LOCKSTEP_TARBALL} /tmp/lockstep.tgz
RUN test -n "$LOCKSTEP_TARBALL_SHA256" \
 && echo "$LOCKSTEP_TARBALL_SHA256  /tmp/lockstep.tgz" | sha256sum --check --strict \
 && npm install --global --ignore-scripts --no-audit --no-fund /tmp/lockstep.tgz \
 && rm /tmp/lockstep.tgz \
 && test "$(lockstep --version)" = "lockstep $LOCKSTEP_VERSION"

LABEL org.opencontainers.image.title="lockstep" \
      org.opencontainers.image.version="${LOCKSTEP_VERSION}" \
      org.opencontainers.image.licenses="MIT"

RUN mkdir /work && chown node:node /work
USER node
WORKDIR /work
ENTRYPOINT ["lockstep"]
CMD ["help"]
