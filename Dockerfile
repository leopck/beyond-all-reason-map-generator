# syntax=docker/dockerfile:1
# Serves the generator as a static site on port 8100. Maps are built in the visitor's browser.
#
#   docker build -t bar-map-generator .
#   docker run --rm -p 8100:8100 bar-map-generator

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html join.html ./
COPY public ./public
COPY src ./src
COPY test ./test
RUN npm run build

FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8100
