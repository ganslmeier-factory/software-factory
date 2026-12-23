#!/usr/bin/env python3
"""Meldet Arbeiten außerhalb der Factory an die Factory-Konsole (Karte „Außerhalb der Factory“).

Eine Datei, zwei Wege, ohne Abhängigkeiten außer Python ab 3.9:

* Befehl ``factory-activity`` für beliebige Programme und Handarbeit.
* Ansible-Callback: liegt die Datei in ``~/.ansible/plugins/callback/``, meldet sich jedes
  ``ansible-playbook`` von selbst, sofern das Projekt eine ``.factory/activity.json`` hat.

Rechner:  ``~/.config/software-factory/activity.json``  {"url": "http://<server>:8088", "token": "..."}
Projekt:  ``.factory/activity.json``                     {"project": "Mein Projekt"}

Melden darf nie stören: Das Senden läuft in einem eigenen Prozess, Fehler dort bleiben ohne Folgen
für die gemeldete Arbeit. Übertragen werden Projekt, Titel, Schritt, Ergebnis und Zeiten, nie Ausgaben.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import queue
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

DOCUMENTATION = """
name: factory_activity
type: notification
short_description: Meldet Playbook-Läufe an die Software Factory
description:
  - Schickt Start, aktuellen Schritt und Ergebnis an die Konsole der Software Factory.
  - Nur aktiv, wenn das Projekt eine C(.factory/activity.json) hat und der Rechner eingerichtet ist.
"""

HEARTBEAT = 60  # Sekunden zwischen Lebenszeichen, die Konsole warnt nach 300 Sekunden Stille
MIN_INTERVAL = 2  # höchstens so oft einen neuen Schritt senden
TIMEOUT = 5
FINAL_RETRIES = (1, 3, 10, 30)  # Wartezeiten, z. B. wenn die Factory gerade neu startet
MANUAL_TTL = 2 * 3600  # start/step/end ohne Lebenszeichen: erst nach zwei Stunden Stille warnen


class ReportError(Exception):
    """Meldung kam nicht an."""


# ---------- Einstellungen ----------


def settings() -> dict | None:
    """Adresse und Token dieses Rechners. Umgebungsvariablen gehen vor."""
    path = os.environ.get("FACTORY_ACTIVITY_CONFIG") or "~/.config/software-factory/activity.json"
    try:
        data = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    url = os.environ.get("FACTORY_ACTIVITY_URL") or data.get("url")
    token = os.environ.get("FACTORY_ACTIVITY_TOKEN") or data.get("token")
    return {"url": str(url), "token": str(token)} if url and token else None


def project_name(start: str | os.PathLike) -> str | None:
    """Projektname aus der nächsten .factory/activity.json oberhalb von `start`."""
    here = Path(start).resolve()
    for folder in (here, *here.parents):
        try:
            data = json.loads((folder / ".factory" / "activity.json").read_text(encoding="utf-8"))
        except OSError:
            continue
        except ValueError:
            return None
        name = data.get("project") if isinstance(data, dict) else None
        return name if isinstance(name, str) and name.strip() else None
    return None


# ---------- Senden ----------


def post(conf: dict, report: dict) -> None:
    target = urlsplit(conf["url"])
    if target.scheme not in ("http", "https") or not target.hostname:
        raise ReportError(f"Ungültige Adresse: {conf['url']}")
    kind = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    try:
        conn = kind(target.hostname, target.port, timeout=TIMEOUT)
        try:
            conn.request(
                "POST",
                target.path.rstrip("/") + "/api/activity",
                body=json.dumps(report).encode(),
                headers={
                    "Authorization": f"Bearer {conf['token']}",
                    "Content-Type": "application/json",
                },
            )
            res = conn.getresponse()
            body = res.read(2000).decode("utf-8", "replace")
        finally:
            conn.close()
    except (OSError, ValueError, http.client.HTTPException) as e:
        raise ReportError(f"Factory nicht erreichbar: {e}") from e
    if res.status != 200:
        raise ReportError(f"Factory lehnt ab ({res.status}): {body[:200]}")


def sender(stdin) -> None:
    """Eigener Prozess: liest JSON-Zeilen, sendet den Stand und Lebenszeichen.

    Endet die Eingabe ohne Abschluss, ist die gemeldete Arbeit abgebrochen (Strg+C, Absturz).
    """
    conf = settings()
    lines: queue.Queue = queue.Queue()

    def read() -> None:
        for line in stdin:
            lines.put(json.loads(line))
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    began = time.monotonic()
    report: dict = {}

    def send() -> bool:
        if not conf:
            return False
        try:
            post(conf, {**report, "elapsedSeconds": round(time.monotonic() - began)})
            return True
        except ReportError:
            return False

    while report.get("state", "running") == "running":
        updates = []
        try:
            updates.append(lines.get(timeout=HEARTBEAT))
            time.sleep(0 if not report else MIN_INTERVAL)
            while True:
                updates.append(lines.get_nowait())
        except queue.Empty:
            pass
        for update in updates:
            if update is not None:
                report.update(update)
            elif report.get("state", "running") == "running":
                report["state"] = "cancelled"
        if not report.get("id"):
            return
        done = send()
    for wait in FINAL_RETRIES:
        if done:
            return
        time.sleep(wait)
        done = send()


class Reporter:
    """Startet den Sendeprozess und reicht Änderungen weiter. Wirft nie."""

    def __init__(self, project: str, title: str) -> None:
        self._proc = None
        try:
            self._proc = subprocess.Popen(
                [sys.executable, os.path.realpath(__file__), "_sender"],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,  # Strg+C trifft nur die Arbeit, nicht die Abschlussmeldung
            )
        except OSError:
            return
        self.update(id=uuid.uuid4().hex, project=project, title=title, state="running")

    def update(self, **fields: str) -> None:
        if not self._proc:
            return
        try:
            self._proc.stdin.write((json.dumps(fields) + "\n").encode())
            self._proc.stdin.flush()
        except (OSError, ValueError):
            self._proc = None

    def end(self, state: str, summary: str = "") -> None:
        self.update(state=state, summary=summary)
        if self._proc:
            try:
                self._proc.stdin.close()
            except OSError:
                pass
            self._proc.returncode = 0  # läuft allein zu Ende, keine Warnung über offenen Prozess
            self._proc = None


# ---------- Ansible-Callback ----------

try:
    from ansible.plugins.callback import CallbackBase
except ImportError:
    CallbackBase = None

if CallbackBase is not None:

    class CallbackModule(CallbackBase):
        CALLBACK_VERSION = 2.0
        CALLBACK_TYPE = "notification"
        CALLBACK_NAME = "factory_activity"
        CALLBACK_NEEDS_ENABLED = False

        def __init__(self, *args, **kwargs) -> None:
            super().__init__(*args, **kwargs)
            self._reporter = None
            self._title = ""

        def v2_playbook_on_start(self, playbook) -> None:
            path = Path(str(playbook._file_name))
            project = project_name(path.parent)
            if not project or not settings():
                return
            self._title = path.name
            try:
                from ansible import context

                if context.CLIARGS.get("check"):
                    self._title += " (Probelauf)"
            except Exception:  # Zusatzangabe, darf den Lauf nie stören
                pass
            self._reporter = Reporter(project, self._title)

        def v2_playbook_on_play_start(self, play) -> None:
            if self._reporter:
                hosts = play.hosts if isinstance(play.hosts, list) else [play.hosts]
                hosts = ", ".join(str(h) for h in hosts)
                self._reporter.update(title=f"{self._title} · {hosts}"[:120])

        def _step(self, task) -> None:
            if not self._reporter:
                return
            # Der Name einer no_log-Aufgabe kann Werte enthalten, die niemand sehen soll
            if task.no_log:
                role = getattr(task, "_role", None)
                step = f"{role.get_name()} : (verdeckt)" if role else "(verdeckt)"
            else:
                step = str(task.get_name())
            self._reporter.update(step=step[:160])

        def v2_playbook_on_task_start(self, task, is_conditional) -> None:
            self._step(task)

        def v2_playbook_on_handler_task_start(self, task) -> None:
            self._step(task)

        def v2_playbook_on_stats(self, stats) -> None:
            if not self._reporter:
                return
            total = {"ok": 0, "changed": 0, "failures": 0, "unreachable": 0}
            for host in stats.processed:
                for key, value in stats.summarize(host).items():
                    if key in total:
                        total[key] += value
            bad = total["failures"] or total["unreachable"]
            self._reporter.end(
                "failed" if bad else "ok",
                f"ok={total['ok']} changed={total['changed']} "
                f"failed={total['failures']} unreachable={total['unreachable']}",
            )
            self._reporter = None


# ---------- Befehl ----------


def cmd_run(args, project: str) -> int:
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        sys.exit("Befehl fehlt: factory-activity run --title Titel -- befehl …")
    reporter = Reporter(project, args.title)
    try:
        child = subprocess.Popen(command)
    except OSError as e:
        reporter.end("failed", "Befehl nicht startbar")
        print(f"factory-activity: {e}", file=sys.stderr)
        return 127
    interrupted = False
    while True:
        try:
            code = child.wait()
            break
        except KeyboardInterrupt:  # das Programm bekommt Strg+C selbst und beendet sich
            interrupted = True
    if interrupted or code < 0:
        reporter.end("cancelled")
    else:
        reporter.end("ok" if code == 0 else "failed", "" if code == 0 else f"Exit-Code {code}")
    return code if code >= 0 else 128 - code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="factory-activity", description="Meldet Arbeiten an die Factory-Konsole."
    )
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("check", help="Adresse, Token und Projekt prüfen")
    run = sub.add_parser("run", help="Befehl ausführen und melden (Exit-Code bleibt erhalten)")
    start = sub.add_parser("start", help="Arbeit von Hand beginnen, gibt die id aus")
    for p in (run, start):
        p.add_argument("--title", required=True)
        p.add_argument("--project", help="Standard: project aus .factory/activity.json")
    run.add_argument("command", nargs=argparse.REMAINDER)
    step = sub.add_parser("step", help="aktuellen Schritt melden")
    step.add_argument("id")
    step.add_argument("text")
    end = sub.add_parser("end", help="Arbeit beenden")
    end.add_argument("id")
    end.add_argument("state", choices=["ok", "failed", "cancelled"])
    end.add_argument("--summary", default="")
    args = parser.parse_args(argv)

    project = getattr(args, "project", None) or project_name(os.getcwd())
    if args.action in ("run", "start") and not project:
        parser.error("Projekt fehlt: --project oder .factory/activity.json")
    if args.action == "run":
        return cmd_run(args, project)

    conf = settings()
    try:
        if not conf:
            raise ReportError("Nicht eingerichtet, siehe scripts/install-activity-client.sh")
        if args.action == "check":
            post(conf, {"ping": True})
            print(f"Verbindung zu {conf['url']} steht. Projekt hier: {project or 'keins'}")
        elif args.action == "start":
            ident = uuid.uuid4().hex
            report = {"id": ident, "project": project, "title": args.title}
            post(conf, {**report, "ttlSeconds": MANUAL_TTL})
            print(ident)
        elif args.action == "step":
            post(conf, {"id": args.id, "step": args.text})
        else:
            post(conf, {"id": args.id, "state": args.state, "summary": args.summary})
    except ReportError as e:
        print(f"factory-activity: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["_sender"]:
        sender(sys.stdin)
    else:
        sys.exit(main())
