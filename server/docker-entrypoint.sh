#!/bin/sh
# Starts bar-server.pl in the Docker image. Docker creates the data folder as root and its owner may edit
# the files, so this gives them back to the user without rights that the server runs as.
set -e
chown -R bar-server:bar-server /data
exec setpriv --reuid=bar-server --regid=bar-server --init-groups perl /opt/bar-server/bar-server.pl --data /data "$@"
