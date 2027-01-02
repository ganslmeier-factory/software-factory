// Software Factory – Karte „Verlauf“ im Reiter Zahlen: kleine Diagramme als SVG, ohne Abhängigkeiten.
// Dazu „Kernzahlen je Woche“ mit denselben Bausteinen. Daten aus history.ts über /api/state. Die Teile werden in page.ts eingesetzt.

export const CHART_CSS = `.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:32px 24px;margin-top:20px}.charts figure{margin:0;min-width:0;position:relative}
.charts figcaption{font-size:14px;font-weight:600;color:var(--fg1)}.charts .sub{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;color:var(--fg3);min-height:36px;align-content:flex-start}
.charts .key{display:inline-flex;align-items:center;gap:5px}.charts .key i{width:10px;height:10px;border-radius:2px}
.charts svg{display:block;width:100%;height:170px;border-radius:var(--radius-sm)}.charts svg:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.charts text{font-size:11px;fill:var(--fg3);font-variant-numeric:tabular-nums}.charts .grid{stroke:var(--border-1)}.charts .base{stroke:var(--border-2)}.charts .hair{stroke:var(--fg3)}
.c-main{fill:var(--run-bg);background:var(--run-bg)}.c-bad{fill:var(--signal);background:var(--signal)}.c-rest{fill:var(--fg4);background:var(--fg4)}.c-dot{fill:var(--fg4);fill-opacity:.6}.c-med{stroke:var(--fg1);stroke-width:2;stroke-linecap:round}
.c-slow{stroke:var(--signal);stroke-width:2;stroke-linecap:round}.charts .key i.line{width:14px;height:2px;border-radius:1px}.charts .key i.c-med{background:var(--fg1)}.charts .key i.c-slow{background:var(--signal)}
.charts .val{font-weight:700;fill:var(--fg1)}.charts .upd{fill:var(--cyber-gelb);stroke:var(--flag-edge);stroke-width:1;stroke-linejoin:round}.upd-key{display:inline-block;vertical-align:-1px;margin-right:4px}
#k-updates ul{margin:0;padding-left:18px}#k-updates td{vertical-align:top}
.now{opacity:.55}
.tip{position:absolute;z-index:2;pointer-events:none;background:var(--surface);border:1px solid var(--border-2);border-radius:var(--radius-md);padding:8px 10px;font-size:12px;line-height:1.45;color:var(--fg3);white-space:nowrap}.tip b{color:var(--fg1)}
#h-table{overflow-x:auto}#k-table th{white-space:nowrap;letter-spacing:.06em}#k-table td,#h-table td{white-space:nowrap;padding:6px 12px;font-variant-numeric:tabular-nums}#h-table th{white-space:nowrap;letter-spacing:.06em}`;

/** Sechs Kernzahlen, immer je Woche */
export const KPI_HTML = `<div class="card" id="c-kpi"><div class="ph"><h2>Kernzahlen je Woche</h2><span class="hint" style="margin:0"><svg class="upd-key" width="12" height="10" viewBox="0 0 12 10" aria-hidden="true"><path d="M1 1h10L6 9Z" fill="var(--cyber-gelb)" stroke="var(--flag-edge)" stroke-linejoin="round"></path></svg>Update der Factory eingespielt</span></div>
  <div class="charts" id="k-charts"></div>
  <p class="hint" style="margin-top:20px">Woche = Montag bis Sonntag, die laufende ist blasser. Bei wenigen Aufgaben kann eine einzelne den Wert stark verschieben, die Anzahl steht beim Zeigen auf die Woche.</p>
  <details class="fold" style="margin-top:16px"><summary><span class="eyebrow">Als Tabelle</span></summary><div id="k-table" class="ox"></div></details>
  <details class="fold" style="margin-top:16px"><summary><span class="eyebrow">Was wann live ging</span></summary><div id="k-updates" class="ox"></div></details>
  <details class="fold" style="margin-top:16px"><summary><span class="eyebrow">So wird gezählt</span></summary><ul class="hint">
    <li><b>Abnahme beim 1. Mal:</b> Aufgaben, deren erste Abnahme in die Woche fiel. Abgebrochene und von selbst wiederholte Läufe zählen nicht als Urteil.</li>
    <li><b>Fehler nach der Abnahme:</b> Issues mit Label bug oder Titel „Bug“, Fehler der vollen Testreihe und Nacharbeiten an fertigen Schritten, am Tag der Meldung, geteilt durch die in der Woche gemergten Aufgaben. Nacharbeiten können auch geänderte Wünsche sein. Fehler ohne Kennzeichnung fehlen.</li>
    <li><b>Eingriffe des Menschen:</b> selbst geschriebene Kommentare, Label design-ok und von Hand gemergte Pull Requests der Factory. Was innerhalb von 30 Minuten zur selben Aufgabe kommt, ist ein Eingriff. Was Claude unter deinem Namen kommentiert oder freigibt, zählt nicht, Merges lassen sich nicht unterscheiden. Entscheidungen im Chat sieht die Factory nicht.</li>
    <li><b>Kosten je Aufgabe:</b> alle Läufe bis zum Merge samt Nachbesserungen, rechnerisch zum API-Preis. Läufe ohne Kostenangabe, etwa nach dem Zeitlimit, fehlen darin.</li>
    <li><b>Durchlaufzeit:</b> vom Start des ersten Laufs bis zum Merge. Die langsamsten 10 % beginnen beim angezeigten Wert, unter zehn Aufgaben ist das die langsamste.</li>
    <li><b>Stromverbrauch:</b> Zählerstand des Energiemessers, gemeldet von Home Assistant. Er umfasst alles, was am Messer hängt, auch was neben der Factory auf den Rechnern läuft. Die Zahl zeigt also nicht den Verbrauch der Factory allein. Beim Zeigen auf die Woche steht, über wie viele Stunden gemessen wurde und die mittlere Leistung.</li></ul></details></div>`;

export const CHART_HTML = `<div class="card" id="c-hist"><div class="ph"><h2>Verlauf</h2><span class="tg" role="radiogroup" aria-label="Zeitraum"><label><input type="radio" name="h-range" value="14" checked>14 Tage</label><label><input type="radio" name="h-range" value="30">30 Tage</label><label><input type="radio" name="h-range" value="w">Wochen</label></span></div>
  <div class="charts" id="h-charts"></div>
  <p class="hint" style="margin-top:20px">Der letzte Abschnitt ist blasser, weil der Zeitraum noch läuft. Einzelne Tage schwanken stark, ob es besser wird, zeigt sich erst über mehrere.</p>
  <details class="fold" style="margin-top:16px"><summary><span class="eyebrow">Als Tabelle</span></summary><div id="h-table"></div></details></div>`;

export const CHART_JS = `// ---------- Verlauf ----------
let HIST=null,HKEY="",HRANGE="14";
const num=(v,d)=>v.toLocaleString("de-DE",{minimumFractionDigits:d||0,maximumFractionDigits:d||0});
const median=(a)=>{const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const hrs=(v)=>num(v,v<10?1:0)+" h",mins=(v)=>num(v)+" min",usd=(v)=>num(v,2)+" $";
const dm=(d)=>d.slice(8)+"."+d.slice(5,7)+".";
const spread=(a,f)=>!a.length?[]:a.length<3?[["Einzelwerte",[...a].sort((x,y)=>x-y).map(f).join(", ")]]:[["Median",f(median(a))],["Spanne",f(Math.min(...a))+" bis "+f(Math.max(...a))]];
const energyTip=(b)=>!b.energy?[["nicht gemessen",""]]:[["Verbrauch",num(b.energy.kwh,2)+" kWh"],...(b.energy.hours?[["Leistung im Mittel",num(b.energy.kwh/b.energy.hours*1000)+" W"]]:[]),["gemessen",num(b.energy.hours)+" Stunden"],...(b.merged?[["je gemergter Aufgabe",num(b.energy.kwh/b.merged,2)+" kWh"]]:[])];
/** bars: Balken aus gestapelten Teilen [Wert, Farbklasse], von unten. dots: Einzelwerte. null = damals nicht erfasst */
const CHARTS=[
  {title:"Läufe",keys:[["c-main","ohne Fehlschlag"],["c-bad","fehlgeschlagen"]],bars:(b)=>[[b.runs-b.failed,"c-main"],[b.failed,"c-bad"]],
    tip:(b)=>[["Läufe",b.runs],["fehlgeschlagen",b.failed],["Rückfragen",b.questions]]},
  {title:"Abnahme beim 1. Mal",keys:[["c-main","bestanden"],["c-rest","nicht bestanden"]],bars:(b)=>[[b.firstPassed,"c-main"],[b.firstAccepts-b.firstPassed,"c-rest"]],
    tip:(b)=>[["bestanden",b.firstPassed+" von "+b.firstAccepts]]},
  {title:"API-Kosten",note:"rechnerisch, in Dollar",bars:(b)=>[[b.costUsd,"c-main"]],tip:(b)=>[["Kosten",usd(b.costUsd)]]},
  {title:"Gemergte Aufgaben",since:true,bars:(b)=>b.merged==null?null:[[b.merged,"c-main"]],
    tip:(b)=>b.merged==null?[["damals noch nicht erfasst",""]]:[["gemergt",b.merged],...(b.mergeCosts.length?[["Kosten je Merge",usd(b.mergeCosts.reduce((x,y)=>x+y,0)/b.mergeCosts.length)]]:[])]},
  {title:"Durchlaufzeit bis zum Merge",note:"Stunden, Punkt = Aufgabe, Strich = Median ab 3",since:true,dots:(b)=>b.merged==null?null:b.leadHours,tip:(b)=>b.merged==null?[["damals noch nicht erfasst",""]]:[["Aufgaben",b.leadHours.length],...spread(b.leadHours,hrs)]},
  {title:"Dauer der Umsetzung",note:"Minuten, Punkt = Lauf, Strich = Median ab 3",dots:(b)=>b.buildMinutes,tip:(b)=>[["Läufe",b.buildMinutes.length],...spread(b.buildMinutes,mins)]},
  {title:"Stromverbrauch",energy:true,frac:true,bars:(b)=>b.energy?[[b.energy.kwh,"c-main"]]:null,tip:energyTip}];
/** Kernzahlen: bars mit Beschriftung (label), null = keine Grundlage. max = feste Obergrenze, frac = Achse auch unter 1 */
const nd=(v,d)=>v.toLocaleString("de-DE",{maximumFractionDigits:d});
const noMerge=(b)=>[[b.merged==null?"Merges damals nicht erfasst":"keine Aufgabe gemergt",""]];
const KPIS=[
  {title:"Abnahme beim 1. Mal bestanden",note:"Anteil in Prozent",max:100,val:(b)=>b.kpi.firstPassPct,label:(v)=>v+" %",tip:(b)=>b.firstAccepts?[["bestanden",b.firstPassed+" von "+b.firstAccepts]]:[["keine Abnahme",""]]},
  {title:"Fehler nach der Abnahme",note:"je gemergter Aufgabe",frac:true,val:(b)=>b.kpi.defectsPerMerge,label:(v)=>nd(v,2),
    tip:(b)=>!b.defects?[["noch nicht abgefragt",""]]:[["als Fehler gemeldet",b.defects.bug],["volle Testreihe",b.defects.suite],["Nacharbeiten",b.defects.followup],["gemergte Aufgaben",b.merged??0]]},
  {title:"Eingriffe des Menschen",note:"je gemergter Aufgabe",frac:true,val:(b)=>b.kpi.interventionsPerMerge,label:(v)=>nd(v,2),
    tip:(b)=>b.interventions==null?[["noch nicht abgefragt",""]]:[["Eingriffe",b.interventions],["gemergte Aufgaben",b.merged??0]]},
  {title:"Kosten je gemergter Aufgabe",note:"Dollar, rechnerisch, mit Nachbesserungen",val:(b)=>b.kpi.costPerMerge,label:(v)=>nd(v,v<10?1:0)+" $",
    tip:(b)=>b.kpi.costPerMerge==null?(b.merged?[["Kosten nicht erfasst",""]]:noMerge(b)):[["im Schnitt",usd(b.kpi.costPerMerge)],["Aufgaben mit Kosten",b.mergeCosts.length+" von "+b.merged],...(b.uncostedRuns?[["Läufe ohne Kostenangabe",b.uncostedRuns]]:[])]},
  {title:"Durchlaufzeit bis zum Merge",keys:[["c-med line","Median"],["c-slow line","langsamste 10 %"]],note:"Stunden, Punkt = Aufgabe",dots:(b)=>b.leadHours,slow:(b)=>b.kpi.leadP90,
    tip:(b)=>!b.leadHours.length?(b.merged?[["Beginn nicht erfasst",""]]:noMerge(b)):[["Median",hrs(b.kpi.leadMedian)],[b.leadHours.length<10?"die langsamste":"langsamste 10 % ab",hrs(b.kpi.leadP90)],["Aufgaben",b.leadHours.length]]},
  {title:"Stromverbrauch",energy:true,frac:true,val:(b)=>b.energy?b.energy.kwh:null,label:(v)=>nd(v,v<10?1:0),tip:energyTip}];
KPIS.forEach((c)=>{if(c.val)c.bars=(b)=>{const v=c.val(b);return v==null?null:[[v,"c-main"]];};});
function niceStep(max,frac){const raw=max/3,p=Math.pow(10,Math.floor(Math.log10(raw)));return Math.max(frac?0.01:1,[1,2,5,10].find((m)=>m*p>=raw)*p);}
const hrows=()=>!HIST?[]:HRANGE==="w"?HIST.weeks:HIST.days.slice(-Number(HRANGE));
const hname=(b,last,week)=>(week?"Woche ab "+dm(b.start):dm(b.start))+(last?(week?" (läuft noch)":" (heute)"):"");
/** Updates der Factory je Abschnitt, x = Lage darin von 0 bis 1 */
function updatesOf(rows,week){const out=rows.map(()=>[]);for(const r of HIST.rollouts||[]){const i=rows.findLastIndex((b)=>b.start<=r.day);if(i<0)continue;
  const d=(Date.parse(r.day)-Date.parse(rows[i].start))/864e5;if(!week&&d)continue;out[i].push((d+r.part)/(week?7:1));}return out;}
function drawChart(c,fig,rows,week){
  const svg=fig.querySelector("svg"),W=svg.clientWidth,H=170,L=34,R=4,T=c.label?28:16,B=22,ups=updatesOf(rows,week);if(!W)return;
  const vals=rows.map((b)=>c.bars?c.bars(b):c.dots(b)),top=Math.max(0,...vals.map((v)=>!v?0:c.bars?v.reduce((a,p)=>a+p[0],0):Math.max(0,...v)));
  const step=c.max?c.max/4:niceStep(top||1,c.frac),max=c.max||Math.max(step,Math.ceil(top/step-1e-9)*step),band=(W-L-R)/rows.length,y=(v)=>H-B-(H-B-T)*v/max,mid=(i)=>L+band*(i+.5);
  let h="";
  for(let k=0,v=0;v<=max*1.001;v=++k*step)h+='<line class="'+(v?"grid":"base")+'" x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v)+'" y2="'+y(v)+'"></line><text x="'+(L-6)+'" y="'+(y(v)+4)+'" text-anchor="end">'+nd(v,2)+'</text>';
  const every=Math.ceil(48/band);
  rows.forEach((b,i)=>{if((rows.length-1-i)%every===0)h+='<text x="'+Math.min(mid(i),W-R-15)+'" y="'+(H-5)+'" text-anchor="middle">'+dm(b.start)+'</text>';});
  h+='<line class="hair" y1="'+T+'" y2="'+(H-B)+'" visibility="hidden"></line>';
  const w=Math.min(24,Math.max(3,band-Math.max(2,band*.3)));
  vals.forEach((v,i)=>{if(!v)return;const x=mid(i)-w/2;let g="";
    if(c.bars){const parts=v.filter((p)=>p[0]>0);let sum=0;
      parts.forEach((p,k)=>{const y0=y(sum)-(k?2:0);sum+=p[0];const y1=Math.min(y(sum),y0-1),end=k===parts.length-1,r=end?Math.min(4,w/2,y0-y1):0;
        g+='<path class="'+p[1]+'" d="M'+x+' '+y0+'V'+(y1+r)+'Q'+x+' '+y1+' '+(x+r)+' '+y1+'H'+(x+w-r)+'Q'+(x+w)+' '+y1+' '+(x+w)+' '+(y1+r)+'V'+y0+'Z"></path>';});
    }else{if(v.length>2){const half=Math.min(14,band/2-1);if(c.slow){const q=y(c.slow(rows[i]));g+='<line class="c-slow" x1="'+(mid(i)-half)+'" x2="'+(mid(i)+half)+'" y1="'+q+'" y2="'+q+'"></line>';}const m=y(median(v));g+='<line class="c-med" x1="'+(mid(i)-half)+'" x2="'+(mid(i)+half)+'" y1="'+m+'" y2="'+m+'"></line>';}
      g=v.map((n)=>'<circle class="c-dot" cx="'+mid(i)+'" cy="'+y(n)+'" r="4"></circle>').join("")+g;}
    if(c.label)g+='<text class="val" x="'+mid(i)+'" y="'+(y(v[0][0])-5)+'" text-anchor="middle">'+c.label(v[0][0])+'</text>';
    h+='<g'+(i===rows.length-1?' class="now"':'')+'>'+g+'</g>';});
  let lastX=-9;ups.forEach((a,i)=>[...a].sort((p,q)=>p-q).forEach((f)=>{const x=Math.min(W-R-5,Math.max(L+5,L+band*(i+f)));if(x-lastX<4)return;lastX=x;h+='<path class="upd" d="M'+(x-4)+' 2h8l-4 7Z"></path>';}));
  if(!vals.some((v)=>v&&(c.label?true:c.bars?v.some((p)=>p[0]>0):v.length)))h+='<text x="'+(L+(W-L-R)/2)+'" y="'+(H-B)/2+'" text-anchor="middle">Noch keine Werte</text>';
  svg.setAttribute("viewBox","0 0 "+W+" "+H);svg.innerHTML=h;
  const tip=fig.querySelector(".tip"),hair=svg.querySelector(".hair");
  const show=(i)=>{fig.dataset.i=i;hair.setAttribute("x1",mid(i));hair.setAttribute("x2",mid(i));hair.setAttribute("visibility","visible");
    tip.innerHTML='<b>'+esc(hname(rows[i],i===rows.length-1,week))+'</b>'+c.tip(rows[i]).concat(ups[i].length?[[ups[i].length===1?"Update der Factory":"Updates der Factory",ups[i].length]]:[]).map(([k,v])=>'<br>'+(v===""?'':'<b>'+esc(v)+'</b> ')+esc(k)).join("");tip.hidden=false;
    tip.style.top=svg.getBoundingClientRect().top-fig.getBoundingClientRect().top+"px";const tw=tip.offsetWidth,x=mid(i);tip.style.left=Math.max(0,Math.min(W-tw,x+12+tw>W?x-12-tw:x+12))+"px";};
  const hide=()=>{delete fig.dataset.i;tip.hidden=true;hair.setAttribute("visibility","hidden");};
  svg.onpointermove=svg.onpointerdown=(e)=>show(Math.max(0,Math.min(rows.length-1,Math.floor((e.clientX-svg.getBoundingClientRect().left-L)/band))));
  svg.onpointerleave=svg.onblur=hide;svg.onfocus=()=>{if(fig.dataset.i==null&&svg.matches(":focus-visible"))show(rows.length-1);};
  svg.onkeydown=(e)=>{const d={ArrowLeft:-1,ArrowRight:1}[e.key];if(e.key==="Escape")hide();if(!d)return;e.preventDefault();show(Math.max(0,Math.min(rows.length-1,Number(fig.dataset.i??rows.length-1)+d)));};
  if(fig.dataset.i!=null)show(Math.min(Number(fig.dataset.i),rows.length-1));else hide();
}
const when=(t)=>new Date(t).toLocaleString("de-DE",{timeZone:"Europe/Berlin",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
const table=(head,rows)=>'<table><thead><tr>'+head.map((x)=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'+rows.map((r)=>'<tr>'+r.map((x)=>'<td>'+esc(x)+'</td>').join("")+'</tr>').join("")+'</tbody></table>';
function drawKpis(){if(!HIST)return;const rows=HIST.weeks,or=(v,f)=>v==null?"–":f(v);
  document.querySelectorAll("#k-charts figure").forEach((f,i)=>drawChart(KPIS[i],f,rows,true));
  $("#k-table").innerHTML=table(["Woche","1. Abnahme bestanden","Gemergt","Fehler","Fehler je Aufgabe","Eingriffe","Eingriffe je Aufgabe","Kosten je Aufgabe","Median","Langsamste 10 %","Strom"],rows.map((b,i)=>[hname(b,i===rows.length-1,true),
    b.firstAccepts?b.kpi.firstPassPct+" % ("+b.firstPassed+" von "+b.firstAccepts+")":"–",b.merged??"nicht erfasst",b.defects?b.defects.bug+b.defects.suite+b.defects.followup:"–",or(b.kpi.defectsPerMerge,(v)=>nd(v,2)),b.interventions??"–",or(b.kpi.interventionsPerMerge,(v)=>nd(v,2)),or(b.kpi.costPerMerge,usd),or(b.kpi.leadMedian,hrs),or(b.kpi.leadP90,hrs),or(b.energy,(e)=>num(e.kwh,1)+" kWh")]).reverse());
  const ups=[...(HIST.rollouts||[])].reverse();
  $("#k-updates").innerHTML=ups.length?'<table><tbody>'+ups.map((u)=>'<tr><td class="mono" style="white-space:nowrap">'+esc(when(u.at))+'</td><td><ul>'+(u.titles.length?u.titles:["Titel nicht lesbar"]).map((t)=>'<li>'+esc(t)+'</li>').join("")+'</ul></td></tr>').join("")+'</tbody></table>':'<p class="hint">Kein Update im Protokoll des Servers gefunden.</p>';}
function drawHistory(){const rows=hrows(),week=HRANGE==="w";if(!rows.length)return;
  document.querySelectorAll("#h-charts figure").forEach((f,i)=>drawChart(CHARTS[i],f,rows,week));
  const since=HIST.mergedSince?"erfasst ab "+dm(HIST.mergedSince):"noch kein Merge erfasst";
  document.querySelectorAll("#h-charts .since").forEach((e)=>{e.textContent=since;});
  const med=(a,f)=>a.length>2?f(median(a)):a.length?a.map(f).join(", "):"–";
  $("#h-table").innerHTML='<table><thead><tr>'+[HRANGE==="w"?"Woche":"Tag","Läufe","Fehlgeschlagen","Rückfragen","1. Abnahme bestanden","Kosten","Gemergt","Kosten je Merge","Durchlaufzeit","Umsetzung","Strom"].map((x)=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'
    +rows.map((b,i)=>'<tr>'+[hname(b,i===rows.length-1,week),b.runs,b.failed,b.questions,b.firstAccepts?b.firstPassed+" von "+b.firstAccepts:"–",usd(b.costUsd),b.merged??"nicht erfasst",b.mergeCosts.length?usd(b.mergeCosts.reduce((x,y)=>x+y,0)/b.mergeCosts.length):"–",med(b.leadHours,hrs),med(b.buildMinutes,mins),b.energy?num(b.energy.kwh,1)+" kWh":"–"].map((x)=>'<td>'+esc(x)+'</td>').join("")+'</tr>').reverse().join("")+'</tbody></table><p class="hint">Zeiten: Median ab drei Werten, sonst die Einzelwerte.</p>';}
/** Was am Messer hängt, kommt mit der Meldung. Bleibt sie drei Stunden aus, steht der letzte Zeitpunkt da. */
function drawEnergyNote(){const e=HIST.energy;document.querySelectorAll(".charts .energy").forEach((x)=>{x.textContent=!e?"kWh, noch keine Meldung von Home Assistant":"kWh, gesamt für "+(e.label||"alles am Messer")+", nicht nur die Factory"+(Date.now()-Date.parse(e.lastAt)>108e5?". Letzte Meldung "+when(e.lastAt):"");});}
/** Neu zeichnen nur bei neuen Zahlen, sonst verschwände der Hinweis unter dem Mauszeiger alle 15 Sekunden */
function renderHistory(h){const key=JSON.stringify(h);if(!h||key===HKEY)return;HKEY=key;HIST=h;drawEnergyNote();drawKpis();drawHistory();}
for(const [box,list] of [["#k-charts",KPIS],["#h-charts",CHARTS]])$(box).innerHTML=list.map((c)=>'<figure><figcaption>'+c.title+'</figcaption><div class="sub">'+(c.keys||[]).map(([k,n])=>'<span class="key"><i class="'+k+'"></i>'+n+'</span>').join("")+(c.note?'<span>'+c.note+'</span>':'')+(c.since?'<span class="since"></span>':'')+(c.energy?'<span class="energy"></span>':'')+'</div><svg tabindex="0" role="img" aria-label="'+c.title+' im Verlauf, Pfeiltasten wechseln den Zeitraum, alle Werte stehen in der Tabelle darunter"></svg><div class="tip" role="status" hidden></div></figure>').join("");
document.querySelectorAll('input[name="h-range"]').forEach((r)=>r.addEventListener("change",()=>{HRANGE=r.value;document.querySelectorAll("#h-charts figure").forEach((f)=>delete f.dataset.i);drawHistory();}));
new ResizeObserver(()=>{drawKpis();drawHistory();}).observe($("#h-charts"));
`;
