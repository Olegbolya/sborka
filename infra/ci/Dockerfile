# Образ для проверок CI на своём сервере (ADR-188): всё, что на машинах GitHub было в готовом виде, — своё PostgreSQL 16 и Redis
# внутри контейнера, Node, pnpm, ffmpeg, shellcheck, nginx и системные библиотеки Chromium. Контейнер живёт в своей сети, поэтому
# порты и базы сервера ему не видны, а ему — чужие процессы и папки. Собирается один раз на сервере скриптом run.sh.
FROM ubuntu:24.04
ARG PLAYWRIGHT_VERSION
ARG NODE_VERSION=22.23.5
ARG PNPM_VERSION=10.34.7
ARG GITLEAKS_VERSION=8.24.3
ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates curl git gnupg sudo xz-utils build-essential python3 openssl jq rsync openssh-client age \
    postgresql-16 postgresql-client-16 redis-server ffmpeg imagemagick shellcheck nginx \
    fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" | tar -xJ -C /usr/local --strip-components=1 \
 && npm install -g "pnpm@${PNPM_VERSION}" \
 && npm cache clean --force
# Поиск секретов: тот же gitleaks, что запускал gitleaks-action, но внутри образа (действие не ставится на общий раннер).
RUN curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" | tar -xz -C /usr/local/bin gitleaks
# Системные библиотеки Chromium той версии Playwright, что в pnpm-lock.yaml; сам браузер скачивается при первом запуске и
# хранится в томе blokum-ci-pw.
RUN test -n "${PLAYWRIGHT_VERSION}" \
 && npx --yes "playwright@${PLAYWRIGHT_VERSION}" install-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm
WORKDIR /work
