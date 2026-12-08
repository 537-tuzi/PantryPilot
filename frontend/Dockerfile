# 构建上下文为仓库根目录（见 deploy/docker-compose.yml）
FROM node:20-alpine AS builder

WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/index.html frontend/tsconfig*.json frontend/vite.config.ts frontend/eslint.config.mjs ./
COPY frontend/src ./src
COPY frontend/tests ./tests
ARG VITE_APP_TIMEZONE=Asia/Shanghai
ENV VITE_APP_TIMEZONE=${VITE_APP_TIMEZONE}
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
