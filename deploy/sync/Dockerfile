FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /opt/sync
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
ENV PATH="/opt/sync/node_modules/.bin:${PATH}" HOME=/state
USER 1000:1000
WORKDIR /vault
ENTRYPOINT ["ob"]
CMD ["sync", "--path", "/vault", "--continuous"]
