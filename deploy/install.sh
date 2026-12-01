#!/usr/bin/env bash
# Install a verified offline package and recreate only the Git Bridge.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd -P)
root=/data/web/olgitbridge
dest=$root/deploy
container=olgitbridge-prod-olgitbridge-1
if [[ $EUID != 0 || $src == "$dest" ]]; then
  echo "Run sudo bash ~/olgitbridge/install.sh from the uploaded package." >&2
  exit 1
fi
cd "$src"
sha256sum -c SHA256SUMS
docker info >/dev/null
if command -v docker-compose >/dev/null; then compose=(docker-compose); else compose=(docker compose); fi
install -d -m 0750 "$dest" "$dest/nginx" "$dest/overleaf"
install -d -m 0700 "$root/backups"

previous=
if docker container inspect "$container" >/dev/null 2>&1; then
  previous=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
  if [[ ! -d "$previous" ]]; then
    echo "Existing Compose directory missing. Check the current deployment before replacing it." >&2
    exit 1
  fi
  for file in .env docker-compose.override.yml; do
    if [[ -f "$previous/$file" && ! -e "$dest/$file" ]]; then
      install -m 0600 "$previous/$file" "$dest/$file"
    fi
  done
fi
compose+=(--project-directory "$dest" -p olgitbridge-prod)
extra=()
if [[ -f "$dest/docker-compose.override.yml" ]]; then extra=(-f "$dest/docker-compose.override.yml"); fi
state=$("${compose[@]}" -f "$src/docker-compose.yml" "${extra[@]}" config --format json | python3 -c '
import json, subprocess, sys
svc = json.load(sys.stdin)["services"]["olgitbridge"]
env = svc["environment"]
if svc["image"] != "olgitbridge:production" or (env["BRIDGE_MAX_FILE_MIB"], env["BRIDGE_MAX_PROJECT_MIB"]) != ("64", "256"):
    sys.exit("Local Compose override changes the release image or the 64/256 MiB limits")
vol = next(v for v in svc["volumes"] if v["target"] == "/var/olgitbridge/data")
if vol["type"] != "bind":
    sys.exit("Expected a host bind mount for Bridge state")
if sys.argv[2]:
    old = json.loads(subprocess.check_output(["docker", "inspect", sys.argv[1]]))[0]
    mount = next(v for v in old["Mounts"] if v["Destination"] == vol["target"])
    env = dict(entry.split("=", 1) for entry in old["Config"]["Env"])
    if mount["Type"] != "bind" or mount["Source"] != vol["source"] or env.get("OVERLEAF_URL") != svc["environment"]["OVERLEAF_URL"]:
        sys.exit("Set BRIDGE_STATE_DIR and OVERLEAF_URL in deploy/.env to match the existing container")
print(vol["source"])
' "$container" "$previous")
if [[ -n "$previous" ]]; then
  test -d "$state/repos"
  old_id=$(docker inspect -f '{{.Image}}' "$container")
  if [[ $old_id != "$(cat IMAGE_ID)" ]] || ! cmp -s SHA256SUMS "$dest/SHA256SUMS"; then
    files=()
    for file in docker-compose.yml docker-compose.override.yml .env overleaf nginx; do
      if [[ -e "$previous/$file" ]]; then files+=("$file"); fi
    done
    if (( ${#files[@]} )); then
      tar -C "$previous" -czf "$root/backups/config-previous.tar.gz.partial" "${files[@]}"
      mv -f "$root/backups/config-previous.tar.gz.partial" "$root/backups/config-previous.tar.gz"
    fi
    docker tag "$old_id" olgitbridge:previous
  fi
elif [[ ! -e "$state" ]]; then
  install -d -m 0700 -o 1000 -g 1000 "$state"
fi
docker load -i bridge-image.tar.gz
test "$(docker image inspect -f '{{.Id}}' olgitbridge:production)" = "$(cat IMAGE_ID)"
docker run --rm --pull never --network none --read-only -v "$state:/var/olgitbridge/data" \
  --entrypoint sh olgitbridge:production -ec 'test -w /var/olgitbridge/data'
for file in README.md install.sh docker-compose.yml IMAGE_ID bridge-image.tar.gz nginx/git.conf \
  overleaf/{settings-upload.js,upload-size.conf,compose.override.yml} SHA256SUMS; do
  install -m 0644 "$file" "$dest/$file.new"
  mv -f "$dest/$file.new" "$dest/$file"
done
cd "$dest"
"${compose[@]}" -f docker-compose.yml "${extra[@]}" up -d --no-build --pull never --force-recreate olgitbridge
echo "Bridge installed. Apply the Overleaf and HTTPS settings in $dest/README.md."
