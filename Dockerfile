# 前端产物 web/dist 由 Go 二进制内嵌（webui_embed.go），所以先构建 web。
FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
COPY web/vendor ./vendor
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.26.10-alpine AS server
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /web/dist ./web/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/banana-lab ./cmd/server

FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata
# 运行时从工作目录读 config.yaml（models 注册表），部署时挂载进来。
WORKDIR /app
COPY --from=server /out/banana-lab /app/banana-lab
ENV STORAGE_ROOT=/data
EXPOSE 8080 8081
ENTRYPOINT ["/app/banana-lab"]
