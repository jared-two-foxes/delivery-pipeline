FROM rust:1-bookworm AS tools
RUN cargo install --locked --git https://github.com/jared-two-foxes/conductor.git \
 && cargo install --locked --git https://github.com/jared-two-foxes/executor.git \
 && cargo install --locked --git https://github.com/jared-two-foxes/review.git review-cli

FROM node:24-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/scaffold \
 && /opt/scaffold/bin/pip install git+https://github.com/jared-two-foxes/scaffold.git \
 && npm install --global @earendil-works/pi-coding-agent
COPY --from=tools /usr/local/cargo /usr/local/cargo
COPY --from=tools /usr/local/rustup /usr/local/rustup
ENV PATH="/opt/scaffold/bin:/usr/local/cargo/bin:${PATH}" \
    RUSTUP_HOME=/usr/local/rustup
WORKDIR /opt/delivery
COPY package.json package-lock.json ./
COPY mcp ./mcp
RUN npm ci --include=peer \
 && npm install --no-save --package-lock=false @sinclair/typebox@0.34
COPY pi ./pi
COPY src ./src
COPY skills ./skills
COPY scripts/ticket-worker/worker.mjs ./scripts/ticket-worker/worker.mjs
ENV PI_CODING_AGENT_DIR=/opt/pi-agent
RUN node mcp/start.mjs --check \
 && pi install /opt/delivery \
 && chmod -R a+rX /opt/pi-agent
ENTRYPOINT ["node", "/opt/delivery/scripts/ticket-worker/worker.mjs"]
