#!/usr/bin/env bash
# Checks after an update that a server on this computer runs and kept its settings and maps.
#
#   test/check-update.sh <settings.conf from before> <settings.conf> <name of a map that it had>
set -euo pipefail

before=$1 settings=$2 map_name=$3
WEB=http://127.0.0.1:8201
WAIT_S=600

wait_for() {
  timeout "$WAIT_S" bash -c "until $1; do sleep 3; done" 2> /dev/null || { echo "waited $WAIT_S seconds for: $1" >&2; exit 1; }
}

cmp "$before" "$settings"
wait_for "curl -fs -o /dev/null $WEB/"
curl -fsS -H "X-Upload-Key: $(sed -n 's/^upload_key = //p' "$settings" | tr -d '\r')" "$WEB/maps" | grep -F "\"$map_name\""
wait_for 'head -c 9 < /dev/tcp/127.0.0.1/8200 | grep -q TASSERVER'
echo 'ok - the server runs with its old settings and maps'
