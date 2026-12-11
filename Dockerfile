FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY server/package*.json ./server/
RUN npm install --omit=dev && cd server && npm install --omit=dev

COPY server ./server
COPY web ./web
COPY index.html ./index.html

ENV NODE_ENV=production
ENV PORT=4000
ENV ENABLE_HTTPS=false

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1

CMD ["node", "server/src/index.js"]
