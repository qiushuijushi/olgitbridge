#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
image=olgitbridge:production
case "${1:-}" in
  '') docker build --platform linux/amd64 -t "$image" . ;;
  --use-local-image) ;; # Validate an already built image before saving it.
  *) echo "Usage: $0 [--use-local-image]" >&2; exit 2 ;;
esac
test "$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image")" = linux/amd64
docker run --rm --network none -v "$repo:/source:ro" --entrypoint sh "$image" -ec '
  for item in src hooks lib config.js run-bridge package.json package-lock.json LICENSE; do
    diff -qr "$item" "/source/$item"
  done'
docker run --rm --network none -e HOME=/tmp -v "$repo/test:/var/olgitbridge/test:ro" --entrypoint npm "$image" test

mkdir -p dist
stage=$(mktemp -d "$repo/dist/.package-XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -R deploy/. "$stage/"
cp docker-compose.yml "$stage/"
docker image inspect -f '{{.Id}}' "$image" > "$stage/IMAGE_ID"
docker save "$image" | gzip -1 > "$stage/bridge-image.tar.gz"
gzip -t "$stage/bridge-image.tar.gz"
(
  cd "$stage"
  find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum -c SHA256SUMS
)
out="$repo/dist/olgitbridge"
mkdir -p "$out/nginx" "$out/overleaf"
for item in README.md install.sh docker-compose.yml IMAGE_ID bridge-image.tar.gz nginx/git.conf \
  overleaf/{settings-upload.js,upload-size.conf,compose.override.yml} SHA256SUMS; do
  mv -f -- "$stage/$item" "$out/$item"
done
echo "Offline deployment: $out"
