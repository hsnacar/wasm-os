FROM golang:alpine AS builder
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY backend/go.mod backend/go.sum ./backend/
RUN cd backend && go mod download
COPY backend/ ./backend/
RUN cd backend && CGO_ENABLED=0 go build -o /wasmos-server .

FROM debian:bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq ca-certificates curl git procps && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/wasmos
COPY --from=builder /wasmos-server /opt/wasmos/server
COPY web/ /opt/wasmos/web/
ENV BIND_ADDR=0.0.0.0:17420 WORKSPACE_DIR=/opt/wasmos/workspace WEB_DIR=/opt/wasmos/web PROFILE_FILE=/opt/wasmos/data/profiles.json
RUN mkdir -p /opt/wasmos/workspace /opt/wasmos/data
EXPOSE 17420
CMD ["/opt/wasmos/server"]
