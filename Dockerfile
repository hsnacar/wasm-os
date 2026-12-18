FROM alpine:3.20
RUN apk add --no-cache ca-certificates zsh git htop nano curl jq iproute2 procps bind-tools nginx ufw && mkdir -p /run/nginx
WORKDIR /app
COPY backend/server-linux /app/server
COPY web /app/web
RUN mkdir -p /workspace
ENV WORKSPACE_DIR=/
ENV WEB_DIR=/app/web
EXPOSE 8080
CMD ["/app/server"]
