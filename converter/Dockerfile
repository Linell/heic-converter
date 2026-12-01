FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends libheif-examples libheif-plugin-libde265 heif-thumbnailer time && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY index.js client.js channels.js ./
COPY functions ./functions
EXPOSE 8080
CMD ["/usr/local/bin/node", "/app/index.js"]
