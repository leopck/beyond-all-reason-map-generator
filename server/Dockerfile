# syntax=docker/dockerfile:1
# The private server as an image. compose.yaml runs it. SPADS and the game are not part of the image: the
# first start downloads them into /data, where they update themselves.

FROM debian:trixie-slim
COPY debian-packages.txt /tmp/
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive xargs apt-get install -y -qq < /tmp/debian-packages.txt \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 1000 --home-dir /data --create-home bar-server
COPY docker-entrypoint.sh /usr/local/bin/bar-server
COPY bar-server.pl /opt/bar-server/
COPY lib /opt/bar-server/lib
COPY plugins /opt/bar-server/plugins
ENV HOME=/data LC_ALL=C.UTF-8
ENTRYPOINT ["bar-server"]
