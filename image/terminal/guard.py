"""PreToolUse-Hook für Claude Code im Terminal der Konsole.

Entscheidet vor jedem Shell-Befehl:
  gesperrt  Mergen, Umgehen der Push-Sperre. Gilt immer.
  steuern   Eingriffe in die Factory (Labels, Kommentare, Not-Aus, Einstellungen). Rückfrage, außer der Autopilot ist an.
  fragen    Andere schreibende GitHub-Zugriffe (Repo löschen, Secrets, Token). Rückfrage, auch mit Autopilot.
Alles andere läuft nach den normalen Regeln weiter.

Den Autopilot schreibt nur der Factory-Dienst, der Container sieht die Datei schreibgeschützt.
Die Prüfung liest den Befehlstext. Sie fängt Versehen und übliche Wege ab, ist aber keine Sandbox: Ein Skript, das
GitHub auf eigene Faust anspricht, erkennt sie nicht.
"""
import json
import re
import shlex
import sys

AUTOPILOT = "/run/factory/autopilot.json"
RANK = {None: 0, "steuern": 1, "fragen": 2, "gesperrt": 3}
OPS = set(";|&()<>\n")

READ = {
    "issue": {"list", "view", "status"}, "pr": {"list", "view", "diff", "checks", "status", "checkout"},
    "repo": {"view", "list", "clone"}, "run": {"list", "view", "watch", "download"}, "workflow": {"list", "view"},
    "release": {"list", "view", "download"}, "label": {"list"}, "auth": {"status", "setup-git"}, "cache": {"list"},
}
FREE = {"pr": {"create", "edit", "comment", "ready"}}
READ_ANY = {"search", "status", "browse", "help", "version", "completion", "--version", "--help"}
STEER_LABEL = re.compile(r"^(factory(:.*)?|auto|design-ok|spec-ok)$", re.I)
MERGE_GQL = re.compile(r"mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch", re.I)
MERGE_PATH = re.compile(r"(/pulls/[^/]+/merge|/merges)/?$")


def option(args, *names):
    """Alle Werte einer Option: --label x, --label=x, -l x, -lx"""
    out = []
    for i, a in enumerate(args):
        for n in names:
            if a == n and i + 1 < len(args):
                out.append(args[i + 1])
            elif n.startswith("--") and a.startswith(n + "="):
                out.append(a[len(n) + 1:])
            elif not n.startswith("--") and a.startswith(n) and len(a) > 2:
                out.append(a[2:].lstrip("="))
    return out


def gh(args):
    # Globale Optionen vor dem Unterbefehl überspringen
    while args and args[0] in ("-R", "--repo") and len(args) > 1:
        args = args[2:]
    while args and args[0].startswith("--repo="):
        args = args[1:]
    if not args or args[0] in READ_ANY or "--help" in args:
        return None, ""
    sub, rest = args[0], args[1:]
    if sub == "api":
        return gh_api(rest)
    act = next((a for a in rest if not a.startswith("-")), "")
    what = f"gh {sub} {act}".strip()
    if sub == "pr" and act == "merge":
        return "gesperrt", "Gemergt wird immer vom Menschen."
    if act in READ.get(sub, ()) or act in FREE.get(sub, ()):
        return None, ""
    if sub == "issue":
        if act == "create":
            labels = [x.strip() for v in option(rest, "--label", "-l") for x in v.split(",")]
            if any(STEER_LABEL.match(x) or "$" in x or "`" in x for x in labels):
                return "steuern", f"{what} mit Label {', '.join(labels)}"
            return None, ""
        return "steuern", what
    if sub == "pr" and act in ("close", "reopen"):
        return "steuern", what
    return "fragen", what


def gh_api(rest):
    text = " ".join(rest)
    fields = option(rest, "-f", "-F", "--field", "--raw-field", "--input")
    method = (option(rest, "-X", "--method") or ["POST" if fields else "GET"])[-1].upper()
    if MERGE_GQL.search(text):
        return "gesperrt", "Gemergt wird immer vom Menschen."
    if any(a.strip("/") == "graphql" for a in rest):
        # Eine Abfrage aus einer Datei oder Variablen ist hier nicht lesbar
        hidden = any(re.search(r"^query=(@|.*\$\()", f) for f in fields) or option(rest, "--input")
        return ("fragen", "gh api graphql (schreibend)") if hidden or re.search(r"\bmutation\b", text) else (None, "")
    if method == "GET":
        return None, ""
    path = next((a for a in rest if "/" in a and not a.startswith("-")), "").split("?")[0]
    if MERGE_PATH.search(path):
        return "gesperrt", "Gemergt wird immer vom Menschen."
    return ("steuern" if re.search(r"/issues(/|$)", path) else "fragen"), f"gh api {method} {path}"


def git(args):
    if any("core.hookspath" in a.lower() for a in args) or ("push" in args and "--no-verify" in args):
        return "gesperrt", "Die Push-Sperre für den Standard-Branch lässt sich nicht umgehen."
    return None, ""


def factory(args):
    if not args or args[0] in ("status", "help", "--help"):
        return None, ""
    return "steuern", "factory " + " ".join(args)


def worst(*found):
    return max(found, key=lambda f: RANK[f[0]], default=(None, ""))


def strip_heredocs(cmd):
    """Text in Heredocs ist kein Befehl, außer eine Shell oder ein Interpreter liest ihn."""
    def repl(m):
        line = cmd[cmd.rfind("\n", 0, m.start()) + 1:m.start()]
        return m.group(0) if re.search(r"\b(ba|z|da)?sh\b|\bpython3?\b|\bnode\b", line) else m.group("head") + "\n"
    return re.sub(r"(?P<head><<-?\s*(['\"]?)(?P<tag>\w+)\2[^\n]*)\n.*?^\s*(?P=tag)\b", repl, cmd, flags=re.S | re.M)


def tokens(cmd):
    lex = shlex.shlex(cmd, posix=True, punctuation_chars=";|&()<>\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = ""
    return list(lex)


def classify(cmd, depth=0):
    cmd = strip_heredocs(cmd.replace("\\\n", " "))
    found = []
    if re.search(r"\bapi\.github\.com\b", cmd):
        found.append(("fragen", "direkter Zugriff auf api.github.com"))
    if re.search(r"\b(GH_TOKEN|GITHUB_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)\b", cmd):
        found.append(("fragen", "Befehl berührt Zugangsdaten"))
    if re.search(r"/run/factory|FACTORY_URL|\bfactory-host\b", cmd):
        found.append(("steuern", "direkter Zugriff auf die Factory"))
    if "GIT_CONFIG_" in cmd:
        found.append(("gesperrt", "Die Push-Sperre für den Standard-Branch lässt sich nicht umgehen."))
    try:
        toks = tokens(cmd)
    except ValueError:
        # Nicht lesbar, etwa ein einzelnes Anführungszeichen: lieber fragen, wenn GitHub oder die Factory vorkommt
        if re.search(r"\bgh\b|\bgit\b.*\bpush\b|\bfactory\b", cmd, re.S):
            found.append(("fragen", "Befehl ist nicht eindeutig lesbar"))
        return worst(*found)
    segments, cur = [], []
    for t in toks:
        if t and set(t) <= OPS:
            segments.append(cur)
            cur = []
        else:
            cur.append(t)
    segments.append(cur)
    for seg in segments:
        words = [t.rsplit("/", 1)[-1] for t in seg if not re.match(r"^\w+=", t)]
        runs_text = bool(words) and (words[0] in SHELLS or words[0] in WRAPPERS)  # bash -c "…", eval "…"
        for i, t in enumerate(seg):
            name = t.lstrip("`").rsplit("/", 1)[-1].lstrip("$(")
            if name in ("gh", "git", "factory"):
                # Nur an Befehlsposition: am Anfang, nach VAR=x oder nach einem Programm, das einen Befehl startet
                before = [p for p in seg[:i] if not re.match(r"^\w+=", p)]
                if before and before[0].rsplit("/", 1)[-1] not in WRAPPERS:
                    continue
                found.append({"gh": gh, "git": git, "factory": factory}[name](seg[i + 1:]))
                break
        for t in seg:
            nested = "$(" in t or "`" in t
            if depth < 4 and t != cmd and (nested or (runs_text and re.search(r"\s", t))) and re.search(r"\b(gh|git|factory)\b", t):
                inner = re.findall(r"\$\((.*)\)|`([^`]*)`", t, flags=re.S) if nested else [(t, "")]
                found += [classify(a or b, depth + 1) for a, b in inner]
    return worst(*found)


SHELLS = {"bash", "sh", "zsh", "dash", "su", "script"}
WRAPPERS = {"env", "sudo", "time", "timeout", "nohup", "nice", "xargs", "command", "exec", "eval", "if", "then", "else",
            "do", "while", "until", "!", "{", "watch", "builtin", "stdbuf", "setsid", "for", "elif"}


def autopilot():
    try:
        with open(AUTOPILOT, encoding="utf8") as f:
            return json.load(f).get("on") is True
    except (OSError, ValueError, AttributeError):
        return False


def decide(command, auto):
    kind, what = classify(command)
    if kind == "gesperrt":
        return "deny", what
    if kind == "fragen":
        return "ask", f"Schreibender GitHub-Zugriff: {what}. Dafür fragt Claude immer."
    if kind == "steuern" and not auto:
        return "ask", f"Autopilot ist aus. Claude möchte die Factory steuern: {what}"
    return None


def main():
    try:
        command = json.load(sys.stdin).get("tool_input", {}).get("command")
        result = decide(command, autopilot()) if isinstance(command, str) else None
    except Exception as e:  # Fehler hier darf keinen Eingriff durchlassen
        result = ("ask", f"Prüfung fehlgeschlagen ({type(e).__name__}), bitte selbst ansehen.")
    if result:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": result[0], "permissionDecisionReason": result[1]}}))


if __name__ == "__main__":
    main()
