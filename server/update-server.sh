#!/usr/bin/env bash
# Gets the newest version of this server and starts it. Your links, settings and maps stay.
#
#   ./update-server.sh          from the website
#   ./update-server.sh <url>    from another address
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then exec sudo bash "${BASH_SOURCE[0]}" "$@"; fi

# This file gets replaced while it runs, so Bash has to read all of it first.
update() {
  local url=${1:-https://leopck.github.io/beyond-all-reason-map-generator/bar-server.tar.gz}
  if pgrep -u bar-server -f spring-dedicated > /dev/null 2>&1; then
    echo 'A game is running. Update when it is over, or end it with: sudo systemctl stop bar-server' >&2
    exit 1
  fi
  local download
  download=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$download'" EXIT
  echo 'Downloading the newest version.'
  if ! curl -fsSL -o "$download/bar-server.tar.gz" "$url" || ! tar xzf "$download/bar-server.tar.gz" -C "$download"; then
    echo 'The update could not be downloaded. The server is still the old version.' >&2
    exit 1
  fi
  bash "$download/bar-server/start-server.sh"
  exit
}

update "$@"
