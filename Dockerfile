FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /var/olgitbridge
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src/ src/
COPY hooks/ hooks/
COPY lib/ lib/
COPY config.js run-bridge LICENSE ./
RUN chmod 755 run-bridge hooks/pre-receive \
    && install -d -m 700 -o node -g node /var/olgitbridge/data
USER node
EXPOSE 5000
ENTRYPOINT ["/var/olgitbridge/run-bridge"]
