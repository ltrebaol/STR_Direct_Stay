# A copy to try on your own computer. The live site runs on Cloudflare Workers and doesn't use this.
# The full image, because Cloudflare's local runtime needs the system's certificate list.
FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV PROPERTY_DIR=/property WRANGLER_SEND_METRICS=false
EXPOSE 8787
CMD ["node", "scripts/try-it.mjs"]
