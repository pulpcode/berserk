#!/bin/sh
set -eu

mkdir -p /tmp/profile /tmp/downloads

exec /usr/local/bin/chrome-headless-shell \
  --remote-debugging-port=9222 \
  --remote-debugging-address=127.0.0.1 \
  --proxy-server=http://127.0.0.1:18080 \
  --proxy-bypass-list="<-loopback>" \
  --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1" \
  --user-data-dir=/tmp/profile \
  --no-sandbox \
  --disable-dev-shm-usage \
  --disable-background-networking \
  --disable-sync \
  --no-first-run \
  --disable-default-apps \
  --disable-extensions \
  --disable-translate \
  --metrics-recording-only \
  --use-gl=angle \
  --use-angle=swiftshader \
  --enable-unsafe-swiftshader \
  --enable-webgl \
  --ignore-gpu-blocklist \
  --lang=zh-CN \
  --window-size=1280,800 \
  about:blank
