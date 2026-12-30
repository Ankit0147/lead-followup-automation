# Zero npm dependencies, so the image is just Node + source.
# Node 24 provides the built-in node:sqlite used by the DB layer.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/crm.sqlite

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public

# Run as the unprivileged node user; /app/data holds the SQLite file.
RUN mkdir -p /app/data && chown -R node:node /app
USER node
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

# JWT_SECRET must be supplied at runtime, e.g.
#   docker run -e JWT_SECRET='<a-long-random-secret>' -p 3000:3000 lead-followup-automation
CMD ["node", "src/server.js"]
