#!/bin/bash
# Stage 0 probe: robots.txt + home page per candidate store, 2 s apart. Read-only.
UA="monitor-precios-demo/0.1 (portfolio project)"
OUT="$(dirname "$0")/out"
for d in "$@"; do
  curl -sL -A "$UA" -m 10 -o "$OUT/$d.robots.txt" -w "$d robots: %{http_code} -> %{url_effective}\n" "https://www.$d/robots.txt"
  sleep 2
  curl -sL -A "$UA" -m 10 -D "$OUT/$d.home.headers" -o "$OUT/$d.home.html" -w "$d home:   %{http_code} %{size_download}B -> %{url_effective}\n" "https://www.$d/"
  sleep 2
done
