# Node to run the engine, Docker's own command and its compose part, rsync for backups, and smartctl for the health of disks.
FROM docker:cli AS cli
FROM node:22-bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends rsync smartmontools >/dev/null && rm -rf /var/lib/apt/lists/*
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
