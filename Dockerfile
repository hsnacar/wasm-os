FROM golang:1.22-alpine AS builder
WORKDIR /src
COPY backend/go.mod ./
COPY backend/main.go ./
RUN CGO_ENABLED=0 go build -o /out/server main.go

FROM alpine:3.20
RUN apk add --no-cache ca-certificates zsh git
WORKDIR /app
COPY --from=builder /out/server /app/server
COPY web /app/web
RUN mkdir -p /workspace
ENV WORKSPACE_DIR=/workspace
ENV WEB_DIR=/app/web
EXPOSE 8080
CMD ["/app/server"]
