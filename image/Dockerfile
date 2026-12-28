# Job-Image: Jeder Factory-Job läuft in einem eigenen Container aus diesem Image.
# Enthält Claude Code, GitHub CLI, git, Node und einen Chromium für Screenshots/E2E-Tests.
FROM mcr.microsoft.com/playwright:v1.65.0-noble

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends git jq curl ca-certificates gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update -qq && apt-get install -y -qq gh \
 && rm -rf /var/lib/apt/lists/*

# Playwright als globales Paket (Browser sind im Basis-Image schon vorhanden)
RUN npm install -g playwright@1.65.0 && npm cache clean --force
ENV NODE_PATH=/usr/lib/node_modules

# Codex CLI von OpenAI als zweiter Agent (OpenAI-Modelle pro Rolle). Version kommt von scripts/build-image.sh.
ARG CODEX_VERSION=latest
RUN npm install -g "@openai/codex@$CODEX_VERSION" && npm cache clean --force

# Factory-Werkzeuge, Playbook und Workflow
COPY image/bin/ /usr/local/bin/
COPY image/entrypoint.sh /factory/entrypoint.sh
COPY image/preview.sh /factory/preview.sh
COPY image/improve.sh /factory/improve.sh
COPY image/expertise.sh image/codex-stream.mjs image/plan-merge.mjs image/merge-results.mjs /factory/
COPY playbooks/factory.md /factory/playbook.md
COPY playbooks/improve.md /factory/improve.md
COPY playbooks/rollen/ /factory/rollen/
COPY workflows/ /factory/workflows/
COPY local-skills/kiro-spec/template.md /factory/workflows/kiro/templates/requirements.md
RUN chmod +x /usr/local/bin/factory-* /usr/local/bin/gh /factory/entrypoint.sh /factory/preview.sh /factory/improve.sh

# Claude Code als normaler Nutzer installieren (offizieller Installer)
USER pwuser
ENV HOME=/home/pwuser
# Version kommt von scripts/build-image.sh. Ändert sie sich, wird ab hier neu gebaut, sonst greift der Cache.
ARG CLAUDE_CODE_VERSION=latest
RUN curl -fsSL https://claude.ai/install.sh | bash -s -- "$CLAUDE_CODE_VERSION"
# Python-Projekte: uv (verwaltet Python-Versionen und Pakete selbst)
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH=/home/pwuser/.local/bin:$PATH

# Daran erkennt scripts/build-image.sh abgelöste Job-Images beim Aufräumen
LABEL sf.image=job

WORKDIR /work
ENTRYPOINT ["/factory/entrypoint.sh"]
