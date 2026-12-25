# Image für das Claude-Terminal der Konsole: Job-Image plus tmux (Sitzung überlebt den geschlossenen Tab),
# Python (PTY-Brücke, Prüfung der Befehle) und feste Regeln, die der Nutzer im Container nicht ändern kann.
# Gebaut vom Runner (runner/terminal.ts), Build-Kontext ist das Factory-Repo.
ARG FACTORY_BASE=software-factory-job:latest
FROM ${FACTORY_BASE}
USER root
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends tmux python3 && rm -rf /var/lib/apt/lists/*
COPY image/terminal/ /factory/terminal/
COPY local-skills/ /factory/local-skills/
COPY image/terminal/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod -R go-w /factory /etc/claude-code \
 && chmod +x /factory/terminal/session.sh /factory/terminal/git-hooks/run /factory/terminal/factory \
 && ln -s /factory/terminal/factory /usr/local/bin/factory \
 && cd /factory/terminal/git-hooks \
 && for h in pre-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge post-rewrite pre-push; do ln -s run "$h"; done
USER pwuser
# Als Umgebungsvariable gilt der Hook-Ordner auch dann, wenn ein Repo selbst core.hooksPath setzt (z. B. husky)
ENV LANG=C.UTF-8 CLAUDE_CONFIG_DIR=/work/claude \
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/factory/terminal/git-hooks
WORKDIR /work
ENTRYPOINT ["sleep", "infinity"]
