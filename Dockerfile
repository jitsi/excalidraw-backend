FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build

WORKDIR /excalidraw-backend

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# Keep the Debian packages current; the base image is rebuilt less often.
RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    # npm and corepack are not needed to run the server.
    /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

WORKDIR /excalidraw-backend

COPY --from=build --chown=node:node /excalidraw-backend/package*.json ./
COPY --from=build --chown=node:node /excalidraw-backend/node_modules ./node_modules
COPY --from=build --chown=node:node /excalidraw-backend/dist ./dist

USER node

EXPOSE 80
EXPOSE 9090

CMD ["node", "dist/index.js"]
