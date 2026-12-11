FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG VERSION
WORKDIR /app
RUN npm install --ignore-scripts --omit=dev --no-audit --no-fund --save-exact "@ma7dev/obsidian-mcp@${VERSION}" \
    && npm cache clean --force
WORKDIR /app/node_modules/@ma7dev/obsidian-mcp
USER 1000:1000
ENV NODE_ENV=production HOST=0.0.0.0 PORT=18741
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/http.js"]
