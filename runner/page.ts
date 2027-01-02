// Software Factory – Seite der Konsole (ORRYX Design System: Tiefblau, Cyber-Gelb als einziger Akzent, 8-px-Raster)
// Eine HTML-Seite ohne Abhängigkeiten. Daten kommen aus /api/state und /api/config, siehe console.ts.
import { MAX_RUNS_PER_DAY } from "./automation.ts";
import { CHART_CSS, CHART_HTML, CHART_JS, KPI_HTML } from "./charts.ts";
import { LOGO_SVG } from "./icon.ts";
import { LEAD_NAME } from "./lead.ts";
import { IMPROVE_AT } from "./improve.ts";
import { ROLLOUT_AT, ROLLOUT_TEXT } from "./limits.ts";
import { HEAD_NAME, TEAM } from "./team.ts";
import { BLOCK } from "./tree.ts";

export const PAGE = /* html */ `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory · Konsole</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
:root{--tiefblau:#0A1949;--tiefblau-invert:#9BB3E5;--cyber-gelb:#FFC700;--signalrot:#C81E2D;--signalrot-invert:#FF6B6B;--taktikgruen:#37503C;--taktikgruen-invert:#89A487;--stahlgrau:#555A64;
--bg:#FFFFFF;--bg-elevated:#F7F7F2;--bg-sunken:#ECEDEE;--surface:#FFFFFF;--surface-2:#F4F5F7;--fg1:#0A1949;--fg2:#2A2F3A;--fg3:#555A64;--fg4:#8892A4;--border-1:#DDE3ED;--border-2:#C7CFDD;--border-strong:#0A1949;
--accent:#0A1949;--accent-fg:#FFFFFF;--accent-hover:#142363;--signal:#C81E2D;--success:#37503C;--focus:#FFC700;--run-bg:#0A1949;--run-fg:#FFFFFF;--ready-bg:#E3EAFA;--line:#8892A4;--flag-edge:#0A1949;
--font-sans:"Aptos",-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;--font-mono:"Aptos Mono","JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace;
--radius-sm:4px;--radius-md:6px;--radius-pill:999px}
@media (prefers-color-scheme:dark){:root{--bg:#0A1949;--bg-elevated:#0E1F5A;--bg-sunken:#07103A;--surface:#0E1F5A;--surface-2:#14266B;--fg1:#FFFFFF;--fg2:#E0E6F4;--fg3:#9BB3E5;--fg4:#6577A7;--border-1:rgba(155,179,229,.18);--border-2:rgba(155,179,229,.32);--border-strong:#9BB3E5;--accent:#FFC700;--accent-fg:#0A1949;--accent-hover:#FFD636;--signal:#FF6B6B;--success:#89A487;--run-bg:#A9C0F2;--run-fg:#0A1949;--ready-bg:#1B3178;--line:#7389C2;--flag-edge:#FFC700}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg2);font:15px/1.5 var(--font-sans)}
header{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;padding:32px 48px 16px;border-bottom:1px solid var(--border-1)}
.brand{display:flex;align-items:center;gap:16px}.brand svg{display:block;flex:none;color:var(--fg1)}
.eyebrow{font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3);margin:0 0 8px}
h1{font-size:32px;line-height:1.2;font-weight:700;letter-spacing:-.02em;color:var(--fg1);margin:0}
h2{font-size:20px;line-height:1.2;font-weight:600;color:var(--fg1);margin:0 0 16px}
nav{display:flex;gap:4px;padding:0 48px;border-bottom:1px solid var(--border-1)}
nav button{background:none;border:0;border-bottom:2px solid transparent;color:var(--fg3);font:inherit;font-weight:600;padding:12px 16px;cursor:pointer;transition:opacity .15s ease-out}
nav button:hover{opacity:.7}nav button[aria-selected=true]{color:var(--fg1);border-bottom-color:var(--cyber-gelb)}
main{padding:32px 48px 64px;max-width:1440px}
section[hidden]{display:none}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin-bottom:32px}
.tile{background:var(--surface);border:1px solid var(--border-1);border-radius:var(--radius-md);padding:16px}
.tile .v{font-size:32px;font-weight:700;color:var(--fg1);letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.tile .l{font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3)}
.tile .s{font-size:13px;color:var(--fg3)}
.card{background:var(--surface);border:1px solid var(--border-1);border-radius:var(--radius-md);padding:24px;margin-bottom:24px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3);padding:8px 12px;border-bottom:1px solid var(--border-2)}
td{padding:12px;border-bottom:1px solid var(--border-1);vertical-align:middle}tr:last-child td{border-bottom:0}
.mono{font-family:var(--font-mono);font-size:.92em}.muted{color:var(--fg3)}.empty{color:var(--fg3);padding:12px}
a{color:var(--fg1);text-underline-offset:3px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:3px 10px;border-radius:var(--radius-pill);border:1px solid var(--border-2);color:var(--fg2)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--fg4)}.dot.run{background:var(--success)}.dot.you{background:var(--cyber-gelb)}.dot.err{background:var(--signal)}
.bar{height:3px;background:var(--bg-sunken);overflow:hidden;border-radius:2px}.bar i{display:block;height:100%;background:var(--cyber-gelb)}
label.f{display:block;font-size:13px;font-weight:600;color:var(--fg1);margin-bottom:4px}
.hint{font-size:13px;color:var(--fg3);margin:4px 0 0}
select,input[type=text],input[type=number],input[type=time]{font:inherit;color:var(--fg1);background:var(--bg);border:1px solid var(--border-2);border-radius:var(--radius-md);padding:8px 10px;min-width:160px}
select:focus,input:focus,button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:24px}
.btn{font:inherit;font-weight:600;border-radius:var(--radius-md);padding:10px 20px;cursor:pointer;border:1px solid var(--accent);background:var(--accent);color:var(--accent-fg);transition:transform .08s ease-out,background .15s ease-out}
.btn:hover{background:var(--accent-hover)}.btn:active{transform:scale(.98)}.btn[disabled]{opacity:.5;cursor:default}
.actions{display:flex;align-items:center;gap:16px;margin-top:24px}
.msg{font-size:13px}.msg.ok{color:var(--success)}.msg.err{color:var(--signal)}
details.fold>summary{display:flex;align-items:baseline;gap:16px;cursor:pointer;list-style:none}details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary::before{content:"▸";color:var(--fg3);transition:transform .15s ease-out}details.fold[open]>summary::before{transform:rotate(90deg)}
details.fold>summary .eyebrow{margin:0}details.fold[open]>summary{margin-bottom:8px}
tr.sub td{padding-top:0}#t-run tr:has(+tr.sub) td{border-bottom:0}
.warn{color:var(--signal)}ol.steps{list-style:none;margin:0;padding:0;max-height:360px;overflow:auto}
ol.steps li{padding:4px 0;border-bottom:1px solid var(--border-1);font-size:13px;overflow-wrap:anywhere}ol.steps li:first-child{font-weight:600}
ol.steps .tool{display:inline-block;min-width:72px;color:var(--fg3)}ol.steps li.note{color:var(--fg3);font-style:italic}
td.prog{min-width:240px;width:30%}#t-run td.mono,#t-run .nw{white-space:nowrap}.prog .pct{font-size:22px;font-weight:700;color:var(--fg1);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.prog .eta{font-size:13px;color:var(--fg3);margin-left:10px}.prog .eta.late{color:var(--cyber-gelb)}
.pbar{display:flex;gap:3px;height:8px;margin:2px 0 6px}.pbar span{position:relative;background:var(--bg-sunken);border-radius:2px;overflow:hidden}
.pbar span i{position:absolute;inset:0 auto 0 0;background:var(--cyber-gelb)}.pbar span.cur{outline:1px solid rgba(255,199,0,.5)}
.plabels{display:flex;gap:3px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--fg4);white-space:nowrap}.plabels span{overflow:hidden;text-overflow:ellipsis}.plabels span.cur{color:var(--fg1);font-weight:700}
ul.tasks{list-style:none;margin:8px 0 0;padding:0;font-size:13px;max-height:360px;overflow:auto}ul.tasks li{padding:3px 0;color:var(--fg3)}
ul.tasks li.done{color:var(--fg2)}ul.tasks li.now{color:var(--fg1);font-weight:600}ul.tasks b{display:inline-block;width:20px;color:var(--success)}ul.tasks li.now b{color:var(--cyber-gelb)}
.seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}.seg label{display:block;border:1px solid var(--border-2);border-radius:var(--radius-md);padding:12px 16px;cursor:pointer}
.seg label:has(input:checked){border:2px solid var(--border-strong);background:var(--bg-elevated)}.seg b{color:var(--fg1)}.seg span{display:block;font-size:13px;color:var(--fg3);margin-left:24px}
.tg{display:inline-flex;border:1px solid var(--border-2);border-radius:var(--radius-pill);overflow:hidden;font-size:13px;white-space:nowrap}.tg label{padding:4px 12px;color:var(--fg3);cursor:pointer}
.tg input{position:absolute;opacity:0;pointer-events:none}.tg label:has(input:checked){background:var(--accent);color:var(--accent-fg);font-weight:600}.tg label:has(input:focus-visible){outline:2px solid var(--focus)}
.tg.sm{font-size:12px}.tg.sm label{padding:2px 8px}
.tg.off{opacity:.6}.tg.off label{cursor:default}
.btn.hold{background:none;color:var(--fg1);border-color:var(--border-2)}.btn.hold.on{background:var(--cyber-gelb);color:#0A1949;border-color:var(--cyber-gelb)}
.btn.stop{background:none;color:var(--signal);border-color:var(--signal)}.btn.stop.on{background:var(--signal);color:#fff}
.banner{border:1px solid var(--signal);color:var(--signal);border-radius:var(--radius-md);padding:8px 12px;margin-bottom:16px;font-weight:600}.banner.info{border-color:var(--border-2);color:var(--fg1)}.banner:empty{display:none}
.banner.news::before{content:"News";display:inline-block;margin-right:10px;padding:2px 10px;border-radius:var(--radius-pill);background:var(--cyber-gelb);color:#0A1949;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;vertical-align:1px}
.stamp{font-size:13px;color:var(--fg3);text-align:right}.stamp b{color:var(--fg1)}
header h1{font-size:28px}header{align-items:center}
.top{display:flex;flex-wrap:wrap;gap:16px;margin-bottom:24px}.top .card{margin:0;flex:1 1 340px;min-width:0;display:flex;flex-direction:column;gap:12px}.top .card:first-child{flex:999 1 480px}
.top h2,.ph h2{margin:0}.ph{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 24px;margin-bottom:12px}
.plan-dl{display:grid;grid-template-columns:minmax(72px,auto) minmax(0,1fr);gap:8px 12px;margin:0}.plan-dl dt{font-weight:700;color:var(--fg1)}.plan-dl dd{margin:0;white-space:pre-line;overflow-wrap:anywhere}
ul.turns{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}ul.turns a,ul.turns b{font-weight:700;color:var(--fg1);overflow-wrap:anywhere}
.foot{margin-top:auto;padding-top:12px;border-top:1px solid var(--border-1);font-size:14px;color:var(--fg3)}
a.btn{display:inline-block;text-decoration:none}
.legend{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:13px}.legend span{display:flex;align-items:center;gap:6px}.legend i{width:18px;height:12px;border-radius:3px;border:1.5px solid var(--line)}
.legend .run{background:var(--run-bg);border-color:var(--run-bg)}.legend .ready{background:var(--ready-bg)}.legend .wait{border-style:dashed}.legend .stuck{border-color:var(--signal)}
.treewrap{display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start;margin-bottom:24px}.scroll{flex:999 1 560px;min-width:0;overflow-x:auto;padding:6px}
.tree{position:relative}.tree svg.lines{position:absolute;left:0;top:0;pointer-events:none}.tree path.e{fill:none;stroke:var(--line);stroke-width:1.5;stroke-linejoin:round}
.tree path.e.hot{stroke:var(--cyber-gelb);stroke-width:2.5}.tree path.e.on{stroke:var(--fg1);stroke-width:2.5}.tree path.e.on.hot{stroke:var(--cyber-gelb)}.tree path.e.off{opacity:.3}
.band{position:absolute;left:0;right:0;border-top:1px solid var(--border-2);padding-top:8px;display:flex;gap:12px;align-items:baseline;white-space:nowrap}.band h3{margin:0;font-size:15px;color:var(--fg1)}
.blk{position:absolute;width:${BLOCK.w}px;height:${BLOCK.h}px}.blk.off{opacity:.45}
.blk>.b{width:100%;height:100%;padding:7px 8px 7px 10px;text-align:left;display:flex;flex-direction:column;border-radius:7px;border:1.5px solid var(--line);background:var(--bg);color:var(--fg1);font:inherit;font-size:13px;line-height:1.25;cursor:pointer;overflow:hidden}
.blk .t{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;hyphens:auto;overflow-wrap:break-word}.blk .s{margin-top:auto;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.blk b{font-size:14px;padding-right:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blk.run>.b{background:var(--run-bg);border-color:var(--run-bg);color:var(--run-fg)}.blk.ready>.b{background:var(--ready-bg)}.blk.wait>.b,.blk.idle>.b{border-style:dashed}.blk.stuck>.b{border-color:var(--signal)}
.blk.urgent>.b{box-shadow:0 0 0 1.5px var(--cyber-gelb)}.blk.flag>.b{box-shadow:0 0 0 3px var(--cyber-gelb)}.blk>.b[aria-pressed=true]{outline:2.5px solid var(--fg1);outline-offset:4px}
.blk>.f{position:absolute;right:0;top:0;width:32px;height:30px;padding:0;background:none;border:0;cursor:pointer;color:var(--line)}.blk.run>.f{color:var(--run-fg)}.blk.flag>.f path,.legend svg path{fill:var(--cyber-gelb);stroke:var(--flag-edge)}
aside.side{flex:1 1 240px;min-width:0;position:sticky;top:16px;background:var(--surface);border:1px solid var(--border-1);border-radius:var(--radius-md);padding:18px 20px;display:flex;flex-direction:column;gap:14px;overflow-wrap:anywhere}
aside.side h3{margin:0;font-size:18px;line-height:1.25;color:var(--fg1)}aside.side p{margin:0}aside.side b{color:var(--fg1)}aside.side input[type=date]{width:100%;min-height:40px;padding:0 10px;font:inherit;color:var(--fg1);background:var(--bg);border:1px solid var(--border-2);border-radius:var(--radius-md)}
.btn.flagbtn{background:none;color:var(--fg1);border:1.5px solid var(--cyber-gelb)}.btn.flagbtn.on{background:var(--cyber-gelb);color:#0A1949}
.proj{display:flex;flex-wrap:wrap;gap:8px}.proj:empty{display:none}.proj button{font:inherit;font-weight:600;padding:6px 14px;border-radius:var(--radius-pill);border:1px solid var(--border-2);background:none;color:var(--fg2);cursor:pointer}.proj button[aria-pressed=true]{background:var(--accent);color:var(--accent-fg)}
.rl{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;padding:12px 0;border-top:1px solid var(--border-1)}.rl>:first-child{flex:1 1 260px;min-width:0}.rl>:last-child{flex:1 1 260px;min-width:0}.rl select,.rl input[type=text]{width:100%}.rl strong{color:var(--fg1)}
#t-run{min-width:640px}.ox{overflow-x:auto}
@media(max-width:700px){#t-run{display:block;min-width:0}#t-run tr{display:flex;flex-wrap:wrap;gap:8px 16px;padding:12px 0}#t-run td{display:block;padding:0}#t-run td:first-child,#t-run td.prog,#t-run td[colspan]{width:100%;min-width:0}#t-run tr.sub{padding-top:0}#t-run tr:not(:has(+tr.sub)):not(:last-child){border-bottom:1px solid var(--border-1)}#t-run tr td{border-bottom:0}}
.narrow{max-width:900px}
${CHART_CSS}
@media (max-width:1340px){header,nav,main{padding-left:24px;padding-right:24px}}
@media (max-width:700px){header,nav,main{padding-left:16px;padding-right:16px}header{flex-wrap:wrap}.stamp{text-align:left}nav{overflow-x:auto}}
</style></head>
<body>
<header><div class="brand">${LOGO_SVG}<h1>Konsole</h1></div><div class="stamp" id="stamp">Lade …</div></header>
<nav role="tablist">
<button role="tab" aria-selected="true" data-tab="plan">Plan</button>
<button role="tab" aria-selected="false" data-tab="betrieb">Betrieb</button>
<button role="tab" aria-selected="false" data-tab="team">Team</button>
<button role="tab" aria-selected="false" data-tab="zahlen">Zahlen</button>
<button role="tab" aria-selected="false" data-tab="zugaenge">Zugänge</button>
</nav>
<main>
<section id="plan">
  <div class="banner" id="hold"></div>
  <div class="proj" id="proj" style="margin-bottom:16px"></div>
  <div class="top">
    <div class="card"><div class="ph" style="margin:0"><h2>${LEAD_NAME}, Projektleiter</h2><span class="muted" id="lead-at"></span></div><div id="lead"></div><div id="lead-chat" style="margin-top:auto"></div></div>
    <div class="card"><h2>Du bist dran</h2><ul class="turns" id="turns"></ul><p class="foot" id="turns-foot"></p></div>
  </div>
  <div class="card ox"><h2>Läuft gerade</h2><table><tbody id="t-run"></tbody></table></div>
  <div class="ph"><h2 id="plan-title">Abarbeitungsplan</h2><div class="legend">
    <span><i class="run"></i>läuft</span><span><i class="ready"></i>bereit</span><span><i class="wait"></i>wartet</span><span><i class="stuck"></i>stockt</span>
    <span><svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true"><path d="M2 1v14M2 2h10l-3 3.5L12 9H2" stroke-width="1.6" stroke-linejoin="round"></path></svg>dir zeitlich wichtig</span></div></div>
  <p class="msg" id="m-plan" role="status" style="margin:0 0 8px"></p>
  <div class="treewrap"><div class="scroll" id="scroll"><div class="tree" id="tree"></div></div><aside class="side" id="side" aria-live="polite"></aside></div>
  <p class="hint" id="plan-foot" style="margin-bottom:24px"></p>
  <div class="card" id="c-other"><h2>Aufgaben ohne Plan-Schritt</h2><table><tbody id="t-other"></tbody></table></div>
</section>
<section id="betrieb" hidden><div class="narrow">
  <div class="banner" id="hold2"></div>
  <div class="card"><h2>Dauerbetrieb</h2><p style="margin-top:-8px">Die Factory läuft rund um die Uhr, ${LEAD_NAME} entscheidet, was wann läuft. Du setzt die Grenzen.</p>
    <div class="grid2">
      <div><label class="f" for="a-runs">Höchstens Läufe in 24 Stunden</label><input type="number" id="a-runs" min="1" max="${MAX_RUNS_PER_DAY}"><p class="hint" id="u-runs"></p></div>
      <div><label class="f" for="a-cost">Kostenbremse in 24 Stunden ($)</label><input type="number" id="a-cost" min="1" max="1000" step="1"><p class="hint" id="u-cost"></p></div>
      <div><label class="f" for="f-par">Gleichzeitige Läufe auf dem Master</label><input type="number" id="f-par" min="1" max="8"><p class="hint">Je Lauf bis zu <span id="u-mem">3g</span> Speicher. Mehr als 2 erst mit mehr Speicher im Server.</p></div>
    </div>
    <p style="margin:24px 0 0"><label><input type="checkbox" id="a-merge"> <strong style="color:var(--fg1)">Automerge</strong> nach bestandener Abnahme</label></p>
    <p class="hint">Gilt für Projekte und Aufgaben, die unten bzw. am Block auf Automerge stehen. Ohne den Haken mergst du alles selbst.</p>
  </div>
  <div class="card ox" id="c-hosts" hidden><h2>Rechner</h2><table><thead><tr><th>Rechner</th><th>Plätze</th><th>7 Tage</th><th>Aktiv</th></tr></thead><tbody id="t-hosts"></tbody></table>
    <p class="hint">Zuerst füllt die Factory die Plätze des Masters, dann die der Zuarbeiter. Vor dem Ausschalten eines Zuarbeiters den Haken entfernen und speichern: Laufendes endet, Neues kommt nicht dazu. Geht er trotzdem mitten im Lauf aus, startet der Lauf auf einem anderen Rechner neu.</p></div>
  <div class="card"><h2>Projekte</h2><table><tbody id="t-repos"></tbody></table>
    <p class="hint">Neues Projekt anbinden: <span class="mono">sudo ./scripts/add-repo.sh &lt;owner/repo&gt;</span> auf dem Server.</p></div>
  <div class="card"><h2>Was die Factory von selbst regelt</h2>
    <p><b>Claude-Kontingent leer:</b> Sie pausiert, bis es wieder da ist, und macht dann weiter.</p>
    <p><b>Neue Version der Factory:</b> Sie sammelt neue Versionen und spielt sie einmal am Tag ein. Erst ab der eingestellten Uhrzeit startet sie nichts Neues, lässt Laufendes fertig werden und spielt ein. Sofort geht es auf dem Server mit <code>sudo factory-rollout</code>.</p>
    <p><b>${LEAD_NAME} meldet sich nicht:</b> Nach sechs Stunden ohne Einsatzplan siehst du das unter „Du bist dran“. Freigegebenes läuft weiter.</p>
    <p style="margin-bottom:0"><b>Fest, nicht abschaltbar:</b> Specs gibst du frei oder ${LEAD_NAME}, nie die Factory selbst. Sie deployt nie und hat keinen Zugriff auf Vault oder Produktion.</p></div>
  <details class="fold card"><summary><h2 style="margin:0">Im Einzelnen</h2><span class="muted">Freigaben je Phase, Zeitlimit, Speicher</span></summary>
    <div class="seg" role="radiogroup" aria-label="Freigaben">
      <label><input type="radio" name="a-mode" value="auto"> <b>Automatik</b><span>alles ohne Rückfrage, innerhalb der festen Grenzen. ${LEAD_NAME} darf nur so entscheiden</span></label>
      <label><input type="radio" name="a-mode" value="individual"> <b>Individuell je Phase</b><span>je Phase Automatik oder Freigabe durch dich</span></label>
    </div>
    <div class="ox"><table style="margin:16px 0"><thead><tr><th>Phase</th><th>Wo die Factory sonst anhält</th><th>Einstellung</th></tr></thead><tbody id="t-auto"></tbody></table></div>
    <div class="grid2">
      <div><label class="f" for="f-timeout">Zeitlimit pro Lauf (Minuten)</label><input type="number" id="f-timeout" min="10" max="480"></div>
      <div><label class="f" for="f-mem">Speicher pro Lauf</label><input type="text" id="f-mem" placeholder="3g"></div>
      <div><label class="f" for="f-poll">Abfrage-Intervall (Sekunden)</label><input type="number" id="f-poll" min="15" max="600"></div>
      <div><label class="f" for="f-rework">Rückgaben aus der Abnahme</label><input type="number" id="f-rework" min="0" max="5"><p class="hint">Danach entscheidest du.</p></div>
      <div><label class="f" for="f-rollout">Updates der Factory einspielen ab</label><input type="time" id="f-rollout" required><p class="hint">Einmal am Tag, deutsche Zeit.</p></div>
      <div><label class="f" for="f-improve">Data wertet die Zahlen aus ab</label><input type="time" id="f-improve"><p class="hint">Einmal am Tag, sobald ein Platz frei ist. Leer = aus.</p></div>
    </div></details>
  <div class="actions"><button class="btn" id="save-auto">Speichern</button><button class="btn hold" id="a-maint" aria-describedby="h-stop">Wartungsstopp</button><button class="btn stop" id="a-stop" aria-describedby="h-stop">Not-Aus</button><span class="msg" id="m-auto" role="status"></span></div>
  <p class="hint" id="h-stop"><b>Wartungsstopp:</b> Es startet nichts Neues, Laufendes wird fertig. Oben steht, wann der Server frei ist. Er gilt auch nach einem Neustart, bis ihn jemand aufhebt. <b>Not-Aus:</b> Bricht Laufendes sofort ab.</p>
</div></section>
<section id="team" hidden><div class="narrow">
  <div class="card"><h2>${LEAD_NAME}, Projektleiter</h2><p style="margin-top:-8px">Je Projekt wählbar. Name, Regeln und Befugnisse gelten für jeden Anbieter gleich.</p><div id="t-leads"></div></div>
  <div class="card"><h2>${HEAD_NAME}, Head of Software Factory</h2><p style="margin-top:-8px">Jedes Teammitglied übernimmt eine Phase und behält seinen Namen, auch mit einem anderen Modell. Du kannst Anbieter mischen, zum Beispiel für eine unabhängige Prüfung.</p>
    <div id="t-roles"></div><p class="hint" id="u-tokens" style="margin:0 0 12px"></p>
    <div class="rl"><div><label for="f-model"><strong>Standardmodell</strong><br><span class="muted">Für jede Phase ohne eigenes Modell</span></label></div><div><select id="f-model"></select></div></div>
    <div class="rl"><div><label for="f-gate"><strong>Halt nach dem Design</strong><br><span class="muted">Weiter geht es mit dem Label design-ok</span></label></div><div><select id="f-gate"><option value="spec">Wie in requirements.md</option><option value="always">Immer anhalten</option><option value="never">Nie anhalten</option></select></div></div>
    <div class="rl"><div><label for="f-dphase"><strong>Design als eigener Lauf</strong></label></div><div><select id="f-dphase"><option value="true">Ja</option><option value="false">Nein, mit der Umsetzung zusammen</option></select></div></div>
    <p class="hint">OpenAI-Modelle laufen über ChatGPT Plus und nehmen immer die neueste Version der Familie. Ist das Kontingent leer, übernimmt der API-Schlüssel, danach Claude. Eigene Namen, etwa <span class="mono">openai:gpt-6.2-sol</span>, über „Eigener Wert“.</p></div>
  <div class="actions"><button class="btn" id="save-roles">Speichern</button><span class="msg" id="m-roles" role="status"></span></div>
</div></section>
<section id="zahlen" hidden>
  <div class="tiles">
    <div class="tile"><div class="l">Läufe · 7 Tage</div><div class="v" id="k-runs">–</div><div class="s" id="k-fail"></div></div>
    <div class="tile"><div class="l">Abnahme bestanden</div><div class="v" id="k-acc">–</div><div class="s" id="k-dur"></div></div>
    <div class="tile"><div class="l">API-Kosten · 7 Tage</div><div class="v" id="k-cost">–</div><div class="s">rechnerisch, beim Abo nicht berechnet</div></div>
  </div>
  <div class="card" id="c-flow"><p class="eyebrow">Leistung · 30 Tage, je gemergter Aufgabe</p><div class="tiles" style="margin:0">
    <div class="tile"><div class="l">Gemergt</div><div class="v" id="f-merged">–</div><div class="s" id="f-lead"></div></div>
    <div class="tile"><div class="l">Abnahme beim 1. Mal</div><div class="v" id="f-pass">–</div><div class="s" id="f-pass-s"></div></div>
    <div class="tile"><div class="l">Rückfragen je Aufgabe</div><div class="v" id="f-q">–</div><div class="s">weniger = Specs klarer</div></div>
    <div class="tile"><div class="l">Kosten je Merge</div><div class="v" id="f-cost">–</div><div class="s">rechnerisch, beim Abo nicht berechnet</div></div>
  </div><p class="hint">Durchlaufzeit = vom Start des ersten Laufs bis zum Merge, Median. Wochentrend darunter.</p></div>
  ${KPI_HTML}
  ${CHART_HTML}
  <div class="card" id="c-report" hidden><div class="ph"><h2>Auswertung von Data</h2><span class="hint" id="report-day"></span></div>
    <div id="report-text" style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:12px"></div></div>
  <div class="card" id="c-act" style="overflow-x:auto"><p class="eyebrow">Außerhalb der Factory</p><table><thead><tr><th>Projekt</th><th>Schritt</th><th>Stand</th><th>Dauer</th></tr></thead><tbody id="t-act"></tbody></table>
  <p class="hint">Rollouts und andere Arbeiten, die sich von anderen Rechnern melden. Beendete bleiben 24 Stunden stehen.</p></div>
  <div class="card" id="c-nightly"><p class="eyebrow">Volle Testreihe</p><table><thead><tr><th>Projekt</th><th>Ergebnis</th><th>Letzter Lauf</th><th>Offene Fehler-Issues</th></tr></thead><tbody id="t-nightly"></tbody></table>
  <p class="hint">Läuft auf einem freien Platz, wenn sich der Hauptstand geändert hat, höchstens einmal am Tag, und immer vor einem Abnahme-Schritt. Einen Fehler klärt ${LEAD_NAME} im angelegten Issue.</p></div>
</section>
<section id="zugaenge" hidden>
  <div class="card"><table><tbody id="t-access"></tbody></table>
  <p class="hint">Die Konsole zeigt nur, ob ein Zugang gesetzt ist, nie den Inhalt.</p></div>
</section>
</main>
<script>
const $=(s)=>document.querySelector(s);
const esc=(t)=>String(t??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const POST=(body)=>({method:"POST",headers:{"Content-Type":"application/json","X-Factory-Console":"1"},body:JSON.stringify(body)});
const PHASE={spec:"Spec",check:"Prüfung",design:"Design",build:"Umsetzung",accept:"Abnahme",merge:"Zusammenführen"};
const TEAM=${JSON.stringify(TEAM)};
const PSHORT={spec:"Spec",check:"Prüfung",design:"Design",build:"Umsetzung",accept:"Abnahme",merge:"Zusammenführen"};
function prog(p){if(!p)return '<span class="muted">–</span>';
  const eta=p.overdue?'<span class="eta late">länger als üblich (sonst ~'+p.usualMinutes+' min)</span>':p.remainingMinutes!=null?'<span class="eta">noch ca. '+p.remainingMinutes+' min</span>':'<span class="eta">Restzeit noch unbekannt</span>';
  const how=p.basis==="tasks"?"Anteil abgehakter Aufgaben in tasks.md":"Laufzeit im Vergleich zur üblichen Dauer dieser Phase";
  return '<div title="Schätzung: '+esc(how)+'"><span class="pct">'+p.percent+' %</span>'+eta+'</div>'
    +'<div class="pbar">'+p.phases.map((x)=>'<span'+(x.current?' class="cur"':'')+' style="flex:'+x.weight+'"><i style="width:'+Math.round(x.fill*100)+'%"></i></span>').join("")+'</div>'
    +'<div class="plabels">'+p.phases.map((x)=>'<span'+(x.current?' class="cur"':'')+' style="flex:'+x.weight+'">'+esc(PSHORT[x.key]||x.key)+'</span>').join("")+'</div>';}
function taskList(key,p,openRuns){const t=p&&p.tasks;if(!t||!t.items.length)return "";const k="t:"+key;let cur=false;
  return '<details class="fold steps" data-key="'+esc(k)+'"'+(openRuns.has(k)?" open":"")+'><summary><span class="eyebrow">Aufgaben</span><span class="muted">'+t.done+' von '+t.total+' abgehakt · '+esc(t.file)+'</span></summary><ul class="tasks">'
    +t.items.map((x)=>{let c="",b="○";if(x.done){c="done";b="✓";}else if(!x.human&&!cur){cur=true;c="now";b="▸";}
      return '<li class="'+c+'" style="padding-left:'+(x.level*16)+'px"><b>'+b+'</b>'+esc(x.text)+'</li>';}).join("")+'</ul></details>';}
const clock=(t)=>{const d=new Date(t),today=new Date().toDateString()===d.toDateString();return (today?"":d.toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"})+" ")+d.toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"});};
const dur=(s)=>s==null?"–":s<90?s+" s":Math.round(s/60)+" min";
const link=(i)=>i.url?'<a href="'+esc(i.url)+'" target="_blank" rel="noopener">'+esc(i.repo.split("/")[1])+' #'+i.issue+'</a>':esc(i.repo)+' #'+i.issue;
document.querySelectorAll("nav button").forEach((b)=>b.addEventListener("click",()=>{
  document.querySelectorAll("nav button").forEach((x)=>x.setAttribute("aria-selected",String(x===b)));
  document.querySelectorAll("main section").forEach((s)=>s.hidden=s.id!==b.dataset.tab);
}));
async function api(path,opts){const r=await fetch(path,opts);const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error((d.errors||[r.statusText]).join(" · "));return d;}

// ---------- Plan: Baum und Seitenfeld ----------
let STATE=null,REPO="",SEL="",BUSY=false;
const project=()=>STATE&&(STATE.projects.find((p)=>p.repo===REPO)||STATE.projects.find((p)=>p.tree&&p.tree.nodes.length)||STATE.projects[0]);
const FLAG='<svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true"><path d="M2 1v14M2 2h10l-3 3.5L12 9H2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"></path></svg>';
/** Ein Block mit allen Vorgängern und Nachfolgern */
function chainOf(nodes,key){const by=new Map(nodes.map((n)=>[n.key,n])),set=new Set([key]);
  const up=(k)=>{for(const n of (by.get(k)||{needs:[]}).needs)if(by.has(n)&&!set.has(n)){set.add(n);up(n);}};
  const seen=new Set([key]),down=(k)=>{for(const n of nodes)if(n.needs.includes(k)&&!seen.has(n.key)){seen.add(n.key);down(n.key);}};
  up(key);down(key);return new Set([...set,...seen]);}
function renderTree(){const p=project();if(!p)return;
  const t=p.tree,box=$("#tree");
  if(!t){box.removeAttribute("style");box.innerHTML='<p class="empty">'+(p.state==="missing"?"In diesem Projekt fehlt PLAN.md. Die Factory nimmt hier keine neuen Aufgaben an.":"Plan gerade nicht lesbar"+(p.error?": "+esc(p.error):"."))+'</p>';$("#side").hidden=true;return;}
  $("#side").hidden=false;
  if(SEL&&!t.nodes.some((n)=>n.key===SEL))SEL="";
  const chain=SEL?chainOf(t.nodes,SEL):null,by=new Map(t.nodes.map((n)=>[n.key,n]));
  const act=document.activeElement&&box.contains(document.activeElement)?document.activeElement.id:"";
  box.style.width=t.width+"px";box.style.height=t.height+"px";
  const lines=t.edges.map((e)=>{const on=chain&&chain.has(e.from)&&chain.has(e.to),hot=by.get(e.from).urgent&&by.get(e.to).urgent;return {on,hot,h:'<path class="e'+(hot?" hot":"")+(on?" on":chain?" off":"")+'" d="'+e.d+'"></path>'};});
  lines.sort((a,b)=>(a.on?2:0)+(a.hot?1:0)-(b.on?2:0)-(b.hot?1:0));
  box.innerHTML=t.bands.map((b)=>'<div class="band" style="top:'+b.y+'px"><h3>'+esc(b.title)+'</h3><span class="muted">'+(b.open===1?"1 offener Schritt":b.open+" offene Schritte")+(b.current?" · aktuell":"")+'</span></div>').join("")
    +'<svg class="lines" width="'+t.width+'" height="'+t.height+'" aria-hidden="true">'+lines.map((l)=>l.h).join("")+'</svg>'
    +t.nodes.map((n,i)=>'<div class="blk '+n.kind+(n.flag?" flag":n.urgent?" urgent":"")+(chain&&!chain.has(n.key)?" off":"")+'" style="left:'+n.x+'px;top:'+n.y+'px">'
      +'<button type="button" class="b" id="b-'+i+'" data-key="'+esc(n.key)+'" aria-pressed="'+(n.key===SEL)+'"><b>'+esc(n.id||n.name)+'</b>'+(n.id?'<span class="t">'+esc(n.name)+'</span>':'')+'<span class="s">'+esc(n.short)+'</span></button>'
      +'<button type="button" class="f" id="f-'+i+'" data-flag="'+esc(n.key)+'" aria-pressed="'+n.flag+'" title="'+(n.flag?"Fahne entfernen":"Als zeitlich wichtig markieren")+'" aria-label="'+esc((n.id||n.title)+(n.flag?": Fahne entfernen":": als zeitlich wichtig markieren"))+'">'+FLAG+'</button></div>').join("");
  if(!t.nodes.length)box.innerHTML='<p class="empty">Alle Schritte sind gebaut.</p>';
  if(act)document.getElementById(act)?.focus();
  renderSide();}
function renderSide(){const p=project(),t=p.tree,n=t.nodes.find((x)=>x.key===SEL),side=$("#side");
  // Beim Eintippen eines Termins nicht neu zeichnen
  if(side.contains(document.activeElement)&&document.activeElement.type==="date"&&side.dataset.key===SEL)return;
  side.dataset.key=SEL;
  if(!n){side.innerHTML='<p>Klick auf einen Block: Seine ganze Kette leuchtet auf, und hier steht, worauf er wartet. Mit der Fahne markierst du, was dir zeitlich wichtig ist. Die Factory zieht es samt allen Vorgängern vor.</p>';return;}
  const name=(k)=>{const x=t.nodes.find((y)=>y.key===k);return esc(x&&x.id?x.id+" "+x.name:k);},list=(ks)=>ks.length?'<br>'+ks.map(name).join("<br>"):"<br>nichts";
  side.innerHTML='<div><h3>'+esc(n.id+" "+n.title)+'</h3>'+(n.refs.length?n.refs.map((r)=>'<a href="'+esc(r.url)+'" target="_blank" rel="noopener">Issue #'+r.number+'</a>').join(", "):'<a href="'+esc(p.planUrl)+'" target="_blank" rel="noopener">PLAN.md</a>')+'</div>'
    +'<p><b>Stand</b><br>'+esc(n.stand)+'</p><p><b>Wartet auf</b>'+list(n.needs)+'</p><p><b>Macht den Weg frei für</b>'+list(t.nodes.filter((x)=>x.needs.includes(n.key)).map((x)=>x.key))+'</p>'
    +'<button type="button" class="btn flagbtn'+(n.flag?" on":"")+'" id="s-flag" data-flag="'+esc(n.key)+'" aria-pressed="'+n.flag+'">'+(n.flag?"Zeitlich wichtig, aufheben":"Als zeitlich wichtig markieren")+'</button>'
    +(n.flag?'<div><label class="f" for="s-due">Wunschtermin, wenn es einen gibt</label><input type="date" id="s-due" value="'+esc(n.due)+'"></div><p><b>Wird vorgezogen:</b> '+esc([...n.pull,n.key].join(", "))+'</p>':"")
    +(n.mergeJobs.length?'<div><b>Merge</b><br>'+mergeToggle(p.repo,n.mergeJobs,n.mergeAuto,STATE.automation.merge==="auto")+'</div>':"");}
async function change(path,body){const m=$("#m-plan");if(BUSY)return;BUSY=true;m.className="msg";m.textContent="Speichere …";
  try{const d=await api(path,POST(body));m.className="msg ok";m.textContent=d.message;}catch(e){m.className="msg err";m.textContent=e.message;}
  BUSY=false;await loadState();}
document.addEventListener("click",(ev)=>{const f=ev.target.closest("[data-flag]"),b=ev.target.closest("[data-key].b"),r=ev.target.closest("[data-project]");
  if(f){const p=project(),n=p.tree.nodes.find((x)=>x.key===f.dataset.flag);if(!n)return;SEL=n.key;change("/api/plan/flag",{repo:p.repo,step:n.key,on:!n.flag});}
  else if(b){SEL=SEL===b.dataset.key?"":b.dataset.key;renderTree();}
  else if(r){REPO=r.dataset.project;SEL="";render();}});
document.addEventListener("change",(ev)=>{const c=ev.target,p=project();
  if(c.id==="s-due"){const y=c.value.slice(0,4);if(c.value&&y<"2000")return;c.blur();change("/api/plan/flag",{repo:p.repo,step:SEL,on:true,due:c.value});}
  else if(c.dataset&&c.dataset.merge)change("/api/plan/merge",{repo:c.dataset.repo,issues:c.dataset.merge.split(",").map(Number),auto:c.value==="1"});});
function mergeToggle(repo,nums,auto,allowed){const opt=(v,t)=>'<label><input type="radio" name="mg" value="'+(v?1:0)+'" data-merge="'+esc(nums.join(","))+'" data-repo="'+esc(repo)+'"'+(auto===v?" checked":"")+'>'+t+'</label>';
  return '<span class="tg sm" role="radiogroup" aria-label="Merge">'+opt(true,"Factory")+opt(false,"Ich selbst")+'</span>'+(auto&&!allowed?'<br><span class="warn" style="font-size:13px">Automerge ist unter Betrieb aus, du mergst selbst.</span>':"");}

// ---------- Übersicht ----------
const money=(n)=>(n||0).toFixed(0)+" $";
function render(){const s=STATE,p=project();if(!p)return;const a=s.automation,n=a.night||{};
  $("#proj").innerHTML=s.projects.length>1?s.projects.map((x)=>'<button type="button" data-project="'+esc(x.repo)+'" aria-pressed="'+(x===p)+'">'+esc(x.repo.split("/")[1])+(x.turns.length?" · "+x.turns.length:"")+'</button>').join(""):"";
  const mt=s.maintenance,hold=a.paused?"Not-Aus aktiv: Die Factory startet nichts. Fortsetzen unter Betrieb."+(mt?" "+mt.text:""):mt?mt.text:n.blocked?n.blocked+".":s.rolloutNext?s.rolloutNext+".":"";
  for(const b of ["#hold","#hold2"]){$(b).textContent=hold;$(b).classList.toggle("info",!a.paused);$(b).classList.toggle("news",!a.paused&&!mt&&(n.blocked===${JSON.stringify(ROLLOUT_TEXT)}||!n.blocked&&!!s.rolloutNext));}
  const d=p.dispatch,name=esc(s.leadName);
  $("#lead-at").innerHTML=d?'<a href="'+esc(d.url)+'" target="_blank" rel="noopener">Einsatzplan</a> von '+esc(clock(d.updatedAt))+' Uhr':"";
  const next=p.next.length?'<dt>Nächste Plätze</dt><dd>'+p.next.map((i)=>'<a href="'+esc(i.url)+'" target="_blank" rel="noopener">'+esc(i.step||"#"+i.number)+'</a>').join(", ")+'</dd>':"";
  $("#lead").innerHTML=(d?"":'<p style="margin:0 0 12px">'+(p.lead?name+" hat noch keinen Einsatzplan geschrieben. Bis dahin gilt die Reihenfolge im Plan.":name+" darf in diesem Projekt gerade nicht selbst entscheiden. Einschalten unter Betrieb: Modus Automatik und der Haken beim Projekt.")+'</p>')
    +'<dl class="plan-dl">'+(d?d.sections.map((x)=>'<dt>'+esc(x.title)+'</dt><dd>'+esc(x.text)+'</dd>').join(""):"")+next+'</dl>';
  $("#lead-chat").innerHTML=p.chatUrl?'<a class="btn" href="'+esc(p.chatUrl)+'" target="_blank" rel="noopener">Mit '+name+' sprechen</a>':'<span class="hint">Den Link zum Chat mit '+name+' trägst du unter Team ein.</span>';
  $("#turns").innerHTML=p.turns.map((t)=>'<li>'+(t.url?'<a href="'+esc(t.url)+'" target="_blank" rel="noopener">'+esc(t.text)+'</a>':'<b>'+esc(t.text)+'</b>')+'<br><span>'+esc(t.why)+'</span></li>').join("")||'<li>Gerade nichts.</li>';
  $("#turns-foot").textContent=p.withLead?(p.withLead===1?"Eine Aufgabe klärt":p.withLead+" Aufgaben klärt")+" gerade "+s.leadName+". Was dort länger als 24 Stunden stockt, erscheint hier.":p.lead?"Bei "+s.leadName+" liegt gerade nichts.":"";
  $("#plan-title").textContent=p.title||"Abarbeitungsplan "+p.repo.split("/")[1];
  $("#plan-foot").innerHTML=p.tree?'Ganz oben je Phase steht, was dort auf nichts wartet. '+p.tree.built+' fertig gebaute Schritte sind ausgeblendet. Quelle: <a href="'+esc(p.planUrl)+'" target="_blank" rel="noopener">PLAN.md</a>':"";
  const known=new Set(p.tree?p.tree.nodes.flatMap((x)=>x.refs.map((r)=>r.number)):[]);
  const other=s.issues.filter((i)=>i.repo===p.repo&&i.stage!=="done"&&!known.has(i.number));
  $("#c-other").hidden=!other.length;
  $("#t-other").innerHTML=other.map((i)=>'<tr><td>'+link({...i,issue:i.number})+' <span class="muted">'+esc(i.title)+'</span></td><td style="text-align:right"><span class="pill"><span class="dot '+(i.stage==="failed"?"err":i.human?"you":"")+'"></span>'+esc(i.stageName)+'</span></td></tr>').join("");
  renderTree();}
// Felder mit ungespeicherter Eingabe bleiben stehen, nur der Stand daneben läuft weiter
function renderHosts(hosts){$("#c-hosts").hidden=hosts.length<2;const box=$("#t-hosts"),names=hosts.map((h)=>h.name).join("|");
  const DOT={ready:"run",draining:"you",busy:"you",away:"err",off:""};
  const info=(h)=>'<span class="dot '+DOT[h.state]+'" style="display:inline-block;margin-right:8px"></span><strong style="color:var(--fg1)">'+esc(h.name)+'</strong><div class="muted">'+esc(h.text)+(h.cpus?" · "+h.cpus+" Kerne, "+h.memoryGb+" GB":"")+'</div>';
  const week=(h)=>h.runs+(h.runs===1?" Lauf, ":" Läufe, ")+String(h.hours).replace(".",",")+" h"+(h.lost?'<div class="muted">'+h.lost+' durch Ausfall verloren</div>':'');
  if(box.dataset.names!==names){box.dataset.names=names;
    box.innerHTML=hosts.map((h,i)=>'<tr><td></td><td class="nw"><span></span> von '+(h.worker?'<input type="number" min="0" max="8" style="min-width:72px;width:72px" data-wslots="'+esc(h.name)+'" aria-label="Plätze auf '+esc(h.name)+'" value="'+h.slots+'">':'<span></span>')+'</td><td></td><td>'+(h.worker?'<input type="checkbox" data-worker="'+esc(h.name)+'" aria-label="'+esc(h.name)+' nimmt Aufträge an"'+(h.enabled?" checked":"")+'>':'<span class="muted">immer</span>')+'</td></tr>').join("");}
  hosts.forEach((h,i)=>{const td=box.rows[i].cells;td[0].innerHTML=info(h);td[1].children[0].textContent=h.used;if(!h.worker)td[1].children[1].textContent=h.slots;td[2].innerHTML=week(h);});}
async function loadState(){
  try{
    const s=await api("/api/state");STATE=s;
    const a=s.automation,n=a.night||{};
    $("#k-runs").textContent=s.stats.runs;
    $("#k-fail").textContent=s.stats.failed+" fehlgeschlagen · "+s.stats.questions+" Rückfragen";
    $("#k-acc").textContent=s.stats.acceptTotal?s.stats.acceptPassed+" / "+s.stats.acceptTotal:"–";
    $("#k-dur").textContent=s.stats.buildMinutesAvg!=null?"Umsetzung im Schnitt "+s.stats.buildMinutesAvg+" min":"";
    $("#k-cost").textContent=s.stats.costUsd.toFixed(2)+" $";
    const f=s.flow||{};
    $("#f-merged").textContent=f.merged??"–";
    $("#f-lead").textContent=f.leadHoursMedian!=null?"Durchlaufzeit "+(f.leadHoursMedian<48?f.leadHoursMedian.toString().replace(".",",")+" h":Math.round(f.leadHoursMedian/24)+" Tage"):"";
    $("#f-pass").textContent=f.withAccept?Math.round(100*f.firstPass/f.withAccept)+" %":"–";
    $("#f-pass-s").textContent=f.withAccept?f.firstPass+" von "+f.withAccept:"";
    $("#f-q").textContent=f.questionsPerTask!=null?String(f.questionsPerTask).replace(".",","):"–";
    $("#f-cost").textContent=f.costPerMerge!=null?f.costPerMerge.toFixed(2).replace(".",",")+" $":"–";
    renderHistory(s.history);
    $("#c-report").hidden=!s.report;
    if(s.report){$("#report-day").textContent=s.report.day.split("-").reverse().join(".");$("#report-text").textContent=s.report.text;}
    const ago=(t)=>{if(!t)return "–";const a=Math.max(0,Math.round((Date.now()-Date.parse(t))/1000));return a<90?a+" s":Math.round(a/60)+" min";};
    const openRuns=new Set([...document.querySelectorAll("#t-run details[open]")].map((d)=>d.dataset.key));
    $("#t-run").innerHTML=s.running.length?s.running.map((j)=>{const key=j.repo+"#"+j.issue,a=j.activity||{steps:[]},idle=j.lastActivityAt?(Date.now()-Date.parse(j.lastActivityAt))/60000:0;
      return '<tr><td><span class="dot run" style="display:inline-block;margin-right:8px"></span>'+link(j)+'<div class="muted">'+esc(j.title)+'</div></td><td>'+(TEAM[j.phase]&&PHASE[j.phase]?'<strong style="color:var(--fg1)">'+esc(TEAM[j.phase])+'</strong><br>':'')+esc(PHASE[j.phase]||j.phase)+(j.progress&&j.progress.tasks&&j.progress.tasks.total?' <span class="muted nw">· Aufgabe '+Math.min(j.progress.tasks.done+1,j.progress.tasks.total)+' von '+j.progress.tasks.total+'</span>':j.step?' <span class="muted">· '+esc(j.step)+'</span>':'')+'</td><td class="prog">'+prog(j.progress)+'</td><td class="mono">'+(j.mode==="merge"?"ohne KI, Zusammenführen":esc(j.model))+(j.agent==="codex"?' <span class="muted">· '+(j.auth==="key"?"Schlüssel":"Plus")+'</span>':'')+(j.host?'<div class="'+(j.away?"warn":"muted")+'">auf '+esc(j.host)+(j.away?", nicht erreichbar":"")+'</div>':'')+'</td><td class="mono" title="Start '+esc(clock(j.startedAt))+'">'+j.minutes+' min</td></tr>'
      +'<tr class="sub"><td colspan="5">'+taskList(key,j.progress,openRuns)+'<details class="fold steps" data-key="'+esc(key)+'"'+(openRuns.has(key)?" open":"")+'><summary><span class="eyebrow">Schritte</span><span class="muted'+(idle>=10?" warn":"")+'">Letzte Aktion vor '+ago(j.lastActivityAt)+' · '+(a.toolCalls||0)+' Aktionen · '+(a.edited||0)+' Dateien geändert</span></summary>'
      +(a.steps.length?'<ol class="steps">'+a.steps.map((x)=>x.kind==="tool"?'<li><span class="tool mono">'+esc(x.tool)+'</span> <span class="mono">'+esc(x.text)+'</span></li>':'<li class="note">'+esc(x.text)+'</li>').join("")+'</ol>':'<p class="empty">Noch keine Schritte.</p>')
      +'</details></td></tr>';}).join(""):'<tr><td class="empty">Kein Lauf aktiv.</td></tr>';
    const ACT={running:["Läuft","run"],ok:["Fertig","run"],failed:["Fehlgeschlagen","err"],cancelled:["Abgebrochen","err"],lost:["Ohne Abschluss",""]};
    const act=(a)=>{const [label,cls]=a.stale?["Keine Meldung","you"]:ACT[a.state]||["Unbekannt",""],live=a.state==="running";
      return '<tr><td><span class="dot '+cls+'" style="display:inline-block;margin-right:8px"></span><strong style="color:var(--fg1)">'+esc(a.project)+'</strong><div class="muted">'+esc(a.title)+'</div></td>'
        +'<td>'+esc((live?a.step:a.summary||a.step)||"–")+'</td>'
        +'<td><span class="pill">'+esc(label)+'</span>'+(a.stale?'<div class="warn">seit '+ago(a.updatedAt)+'</div>':'')+'</td>'
        +'<td class="mono" title="Start '+esc(clock(a.startedAt))+'">'+(live?ago(a.startedAt):dur(Math.round((Date.parse(a.finishedAt||a.updatedAt)-Date.parse(a.startedAt))/1000))+'<div class="muted">'+esc(clock(a.finishedAt||a.updatedAt))+'</div>')+'</td></tr>';};
    const acts=[...s.activities.running,...s.activities.recent];
    $("#t-act").innerHTML=acts.length?acts.map(act).join(""):'<tr><td class="empty" colspan="4">'+(s.activities.enabled?'Gerade nichts gemeldet.':'Noch nicht eingerichtet: <span class="mono">sudo ./scripts/activity-token.sh</span> auf diesem Server.')+'</td></tr>';
    const NRES={passed:["Bestanden","run"],failed:["Fehlgeschlagen","err"],running:["Läuft","you"],lost:["Abgebrochen, startet neu","you"],unknown:["Unbekannt",""]};
    $("#t-nightly").innerHTML=(s.nightly||[]).map((n)=>{const [label,cls]=NRES[n.state]||NRES.unknown,dauer=n.startedAt&&n.finishedAt?dur(Math.round((Date.parse(n.finishedAt)-Date.parse(n.startedAt))/1000)):"";
      return '<tr><td><span class="dot '+cls+'" style="display:inline-block;margin-right:8px"></span><strong style="color:var(--fg1)">'+esc(n.repo.split("/")[1])+'</strong><div class="muted">'+esc(n.name)+'</div></td>'
        +'<td><span class="pill">'+esc(label)+'</span>'+(n.summary?'<div class="muted mono" style="font-size:13px">'+esc(n.summary)+'</div>':'')+(n.issueUrl?'<div><a href="'+esc(n.issueUrl)+'" target="_blank" rel="noopener">Issue dieses Laufs</a></div>':'')+'</td>'
        +'<td class="mono'+(n.stale?" warn":"")+'" title="'+esc(n.log?"Log: "+n.log:"")+'">'+(n.startedAt?esc(clock(n.finishedAt||n.startedAt)):"–")+(dauer?'<div class="muted">'+dauer+'</div>':'')+(n.stale?'<div>überfällig</div>':'')+'</td>'
        +'<td>'+(n.openIssues.length?n.openIssues.map((i)=>'<div><a class="mono" href="'+esc(i.url)+'" target="_blank" rel="noopener">#'+i.number+'</a> <span class="muted">'+esc(i.title)+'</span></div>').join("")+'<div><a class="muted" href="'+esc(n.issuesUrl)+'" target="_blank" rel="noopener">alle anzeigen</a></div>':'<span class="muted">keine</span>')+'</td></tr>';}).join("")||'<tr><td class="empty" colspan="4">Noch kein Lauf erfasst. Den Befehl nennt das Projekt in <span class="mono">.factory/setup.json</span> unter <span class="mono">suite</span>.</td></tr>';
    renderHosts(s.hosts||[]);
    $("#u-runs").textContent="Zuletzt "+(n.runs||0)+(n.running?", dazu "+n.running+" laufend":"");$("#u-cost").textContent="Zuletzt "+money(n.costUsd)+", rechnerisch";
    const mb=$("#a-maint");mb.textContent=s.maintenance?"Wartung beenden":"Wartungsstopp";mb.classList.toggle("on",!!s.maintenance);mb.dataset.on=s.maintenance?"1":"";
    const stop=$("#a-stop");stop.textContent=a.paused?"Fortsetzen":"Not-Aus";stop.classList.toggle("on",!!a.paused);stop.dataset.paused=a.paused?"1":"";
    $("#t-access").innerHTML=[["Claude",s.access.claude],["GitHub-Login",s.access.github],["PR-Vorschau",s.access.preview],["Meldungen von außen",s.access.activity]].concat(s.access.openai?[["OpenAI",s.access.openai]]:[],[["Updates der Factory",s.access.rolloutAt],["Letztes Auto-Rollout",s.access.rollout]]).map(([k,v])=>'<tr><td>'+k+'</td><td class="mono" style="text-align:right">'+esc(v)+'</td></tr>').join("");
    render();
    const age=s.lastTickAt?Math.round((Date.now()-Date.parse(s.lastTickAt))/1000):null;
    $("#stamp").innerHTML='Plätze <b>'+s.slots.used+' von '+s.slots.total+'</b> · 24 Stunden: <b>'+(n.runs||0)+' Läufe, '+money(n.costUsd)+'</b><br>'+(s.lastError?'<span class="warn">Letzter Durchlauf mit Fehler</span> · ':'')+(age==null?"Runner startet …":"Stand vor "+(age<90?age+" s":Math.round(age/60)+" min"));
  }catch(e){$("#stamp").textContent="Keine Verbindung: "+e.message;}
}

${CHART_JS}
// ---------- Betrieb und Team ----------
const AROLES=[["check","Prüfung","Rückfrage bei unklarer Spec, Fehlschlag","trifft Annahmen und schreibt sie ins Issue"],
  ["design","Design","Design-Review (Label design-ok), Fehlschlag","hält nur an, wenn die Spec „Design-Freigabe: ja“ verlangt"],
  ["build","Umsetzung","Rückfrage, Fehlschlag","Annahmen statt Rückfrage"],
  ["accept","Abnahme","Rückfrage, Fehlschlag","Annahmen statt Rückfrage, Rückgaben-Grenze bleibt"]];
let CFG=null,CHOICES=[],ALIASES=[],OPENAI=[];
const has=(list,r)=>(list||[]).some((x)=>x.toLowerCase()===r.toLowerCase());
function modelName(v){return (CHOICES.concat(ALIASES,OPENAI).find((m)=>m.value===v)||{label:v}).label;}
function tokenText(n){const [v,u]=n>=9.95e8?[n/1e9,"Mrd."]:n>=1e5?[n/1e6,"Mio."]:[n/1e3,"Tsd."];return "ca. "+v.toLocaleString("de-DE",{maximumFractionDigits:v<9.95?1:0})+" "+u+" Token";}
function usageText(u){return u&&u.tokens?"<b>"+tokenText(u.tokens)+"</b> im Monat":u&&u.runs?"Tokenverbrauch noch nicht gemessen":"Noch kein Lauf erfasst";}
function usageNote(u){const p=Object.values(u.phases),sum=p.reduce((a,x)=>a+(x.tokens||0),0);if(!sum)return "";
  return "Tokenverbrauch: "+(p.some((x)=>x.runs&&!x.tokens)?"bisher gemessen ":"zusammen ")+tokenText(sum)+" im Monat. "+(u.days<30?"Hochgerechnet aus erst "+u.days+(u.days===1?" Tag":" Tagen"):"Schnitt der letzten "+u.days+" Tage")+" auf 30 Tage, einschließlich wiederholt gelesenem Zwischenspeicher (Cache)."+(u.estimated?" Ältere Claude-Läufe sind aus ihren Kosten geschätzt.":"");}
function modelSelect(id,value,allowDefault){
  const opt=(m)=>'<option value="'+esc(m.value)+'"'+(m.value===value?" selected":"")+'>'+esc(m.label)+'</option>';
  const opts=(allowDefault?['<option value="">Standard</option>']:[]).concat(['<optgroup label="Claude">'+CHOICES.concat(ALIASES.filter((m)=>m.value===value)).map(opt).join("")+'</optgroup>'],
    OPENAI.length?['<optgroup label="OpenAI (neueste Version)">'+OPENAI.map(opt).join("")+'</optgroup>']:[]);
  const custom=value&&!CHOICES.concat(ALIASES,OPENAI).some((m)=>m.value===value);
  opts.push('<option value="__custom"'+(custom?" selected":"")+'>Eigener Wert …</option>');
  return '<select id="'+id+'" data-custom="'+esc(custom?value:"")+'">'+opts.join("")+'</select>';
}
function resolvedName(r,v){if(!r||r.agent!=="codex")return modelName(r?r.model:v);return r.model+(r.auth==="key"?" · Schlüssel":" · Plus");}
function readModel(sel){if(sel.value!=="__custom")return sel.value;const v=prompt("Modellname",sel.dataset.custom||"");return v===null?null:v.trim();}
async function loadConfig(){
  const d=await api("/api/config");CFG=d.config;CHOICES=d.choices;ALIASES=d.aliases;OPENAI=d.openai||[];
  $("#t-roles").innerHTML=d.roles.map((r)=>{const res=d.resolved&&d.resolved[r.key];return '<div class="rl"><div><label for="r-'+r.key+'"><strong>'+esc(r.person)+'</strong> · '+esc(r.name)+'<br><span class="muted">'+esc(r.what)+'</span></label><div class="hint">'+usageText(d.usage.phases[r.key])+'</div></div><div>'+modelSelect("r-"+r.key,(CFG.models||{})[r.key]||"",true)
    +'<div class="hint" title="'+esc(d.effective[r.key])+'">Läuft mit '+esc(resolvedName(res,d.effective[r.key]))+(res&&res.note?". "+esc(res.note):"")+'</div></div></div>';}).join("");
  $("#u-tokens").textContent=usageNote(d.usage);
  $("#t-leads").innerHTML=(CFG.repos||[]).map((r,i)=>{const l=(CFG.leads||{})[r]||{};return '<div class="rl"><div><label for="ld-'+i+'"><strong>'+esc(r.split("/")[1])+'</strong><br><span class="muted">Plant, klärt Rückfragen, ist dein Ansprechpartner</span></label></div><div><select id="ld-'+i+'"><option>Claude</option><option disabled>ChatGPT (noch nicht eingerichtet)</option></select>'
    +'<input type="text" inputmode="url" data-chat="'+esc(r)+'" aria-label="Link zum Chat für '+esc(r)+'" placeholder="Link zum Chat, https://claude.ai/…" value="'+esc(l.chatUrl||"")+'" style="margin-top:8px"></div></div>';}).join("");
  $("#f-model").outerHTML=modelSelect("f-model",CFG.model||"opus",false);
  $("#f-gate").value=CFG.designGate||"spec";$("#f-dphase").value=String(CFG.designPhase!==false);
  const A=Object.assign({mode:"individual",roles:{},maxRunsPerDay:80,maxCostPerDay:120},CFG.automation||{});
  document.querySelectorAll('input[name="a-mode"]').forEach((r)=>r.checked=r.value===A.mode);
  $("#t-auto").innerHTML=AROLES.map(([k,n,stop,auto])=>{const v=(A.roles||{})[k]==="auto"?"auto":"approve";
    return '<tr><td><strong style="color:var(--fg1)">'+n+'</strong></td><td class="muted">'+stop+'</td><td><span class="tg" data-role="'+k+'"><label><input type="radio" name="ar-'+k+'" value="auto"'+(v==="auto"?" checked":"")+'>Automatik</label><label><input type="radio" name="ar-'+k+'" value="approve"'+(v==="approve"?" checked":"")+'>Freigabe</label></span> <span class="muted" style="font-size:13px">'+auto+'</span></td></tr>';}).join("");
  $("#t-repos").innerHTML=(CFG.repos||[]).map((r)=>'<tr><td><strong style="color:var(--fg1)">'+esc(r.split("/")[1])+'</strong><div class="muted mono">'+esc(r)+'</div></td><td><label><input type="checkbox" data-lead="'+esc(r)+'"'+(has(A.leadRepos,r)?" checked":"")+'> ${LEAD_NAME} darf entscheiden</label><br><label><input type="checkbox" data-mdef="'+esc(r)+'"'+(has(A.mergeRepos,r)?" checked":"")+'> Automerge als Vorgabe</label></td></tr>').join("")||'<tr><td class="empty">Kein Projekt angebunden.</td></tr>';
  $("#a-merge").checked=A.merge==="auto";$("#a-runs").value=A.maxRunsPerDay;$("#a-cost").value=A.maxCostPerDay;syncAuto();
  $("#f-par").value=CFG.maxParallel??2;$("#f-timeout").value=CFG.jobTimeoutMinutes??90;$("#f-mem").value=CFG.containerMemory??"3g";$("#u-mem").textContent=CFG.containerMemory??"3g";$("#f-poll").value=CFG.pollSeconds??60;$("#f-rework").value=CFG.maxReworks??2;$("#f-rollout").value=CFG.rolloutAt??${JSON.stringify(ROLLOUT_AT)};$("#f-improve").value=CFG.improve?.at??${JSON.stringify(IMPROVE_AT)};
}
async function save(body,msg,btn){
  btn.disabled=true;msg.className="msg";msg.textContent="Speichere …";
  try{await api("/api/config",POST(body));msg.className="msg ok";msg.textContent="Gespeichert. Gilt ab dem nächsten Lauf.";await loadConfig();}
  catch(e){msg.className="msg err";msg.textContent=e.message;}
  btn.disabled=false;await loadState();
}
$("#save-roles").addEventListener("click",(ev)=>{
  const models={};for(const r of ["spec","check","design","build","accept","improve"]){const v=readModel($("#r-"+r));if(v===null)return;models[r]=v;}
  const model=readModel($("#f-model"));if(model===null)return;
  const leads={};document.querySelectorAll("[data-chat]").forEach((c)=>{leads[c.dataset.chat]={provider:"claude",chatUrl:c.value.trim()};});
  save({model,models,leads,designGate:$("#f-gate").value,designPhase:$("#f-dphase").value==="true"},$("#m-roles"),ev.currentTarget);
});
function syncAuto(){const all=$('input[name="a-mode"]:checked')?.value==="auto";
  document.querySelectorAll("#t-auto .tg[data-role]").forEach((t)=>{const ins=[...t.querySelectorAll("input")];
    if(all&&!t.classList.contains("off")){t.dataset.prev=ins.find((i)=>i.checked)?.value||"approve";ins.forEach((i)=>i.checked=i.value==="auto");}
    if(!all&&t.classList.contains("off")&&t.dataset.prev)ins.forEach((i)=>i.checked=i.value===t.dataset.prev);
    t.classList.toggle("off",all);ins.forEach((i)=>i.disabled=all);});}
document.querySelectorAll('input[name="a-mode"]').forEach((r)=>r.addEventListener("change",syncAuto));
$("#save-auto").addEventListener("click",(ev)=>{const mode=$('input[name="a-mode"]:checked')?.value||"individual";
  const automation={mode,merge:$("#a-merge").checked?"auto":"approve",maxRunsPerDay:+$("#a-runs").value,maxCostPerDay:+$("#a-cost").value,
    leadRepos:[...document.querySelectorAll("[data-lead]:checked")].map((c)=>c.dataset.lead),mergeRepos:[...document.querySelectorAll("[data-mdef]:checked")].map((c)=>c.dataset.mdef)};
  if(mode==="individual"){automation.roles={};for(const [k] of AROLES)automation.roles[k]=$('input[name="ar-'+k+'"]:checked')?.value||"approve";}
  const workers={};document.querySelectorAll("[data-worker]").forEach((c,i)=>{workers[c.dataset.worker]={enabled:c.checked,slots:+document.querySelectorAll("[data-wslots]")[i].value};});
  save({automation,...(Object.keys(workers).length?{workers}:{}),maxParallel:+$("#f-par").value,jobTimeoutMinutes:+$("#f-timeout").value,containerMemory:$("#f-mem").value.trim(),pollSeconds:+$("#f-poll").value,maxReworks:+$("#f-rework").value,rolloutAt:$("#f-rollout").value,improveAt:$("#f-improve").value},$("#m-auto"),ev.currentTarget);});
$("#a-maint").addEventListener("click",async(ev)=>{const b=ev.currentTarget,m=$("#m-auto");b.disabled=true;m.className="msg";m.textContent="Speichere …";
  try{const d=await api("/api/maintenance",POST({on:!b.dataset.on}));m.className="msg ok";m.textContent=d.message;}catch(e){m.className="msg err";m.textContent=e.message;}
  b.disabled=false;await loadState();});
$("#a-stop").addEventListener("click",(ev)=>save({automation:{paused:!ev.currentTarget.dataset.paused}},$("#m-auto"),ev.currentTarget));
loadState();loadConfig().catch((e)=>{$("#m-roles").className="msg err";$("#m-roles").textContent=e.message;});
setInterval(loadState,15000);
</script>
</body></html>`;
