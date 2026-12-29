// Software Factory – Karte „Verlauf“ im Reiter Zahlen: kleine Diagramme als SVG, ohne Abhängigkeiten.
// Daten aus history.ts über /api/state. Die Teile werden in page.ts eingesetzt.

export const CHART_CSS = `.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:32px 24px;margin-top:20px}.charts figure{margin:0;min-width:0;position:relative}
.charts figcaption{font-size:14px;font-weight:600;color:var(--fg1)}.charts .sub{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;color:var(--fg3);min-height:36px;align-content:flex-start}
.charts .key{display:inline-flex;align-items:center;gap:5px}.charts .key i{width:10px;height:10px;border-radius:2px}
.charts svg{display:block;width:100%;height:170px;border-radius:var(--radius-sm)}.charts svg:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.charts text{font-size:11px;fill:var(--fg3);font-variant-numeric:tabular-nums}.charts .grid{stroke:var(--border-1)}.charts .base{stroke:var(--border-2)}.charts .hair{stroke:var(--fg3)}
.c-main{fill:var(--run-bg);background:var(--run-bg)}.c-bad{fill:var(--signal);background:var(--signal)}.c-rest{fill:var(--fg4);background:var(--fg4)}.c-dot{fill:var(--fg4);fill-opacity:.6}.c-med{stroke:var(--fg1);stroke-width:2;stroke-linecap:round}
.now{opacity:.55}
.tip{position:absolute;z-index:2;pointer-events:none;background:var(--surface);border:1px solid var(--border-2);border-radius:var(--radius-md);padding:8px 10px;font-size:12px;line-height:1.45;color:var(--fg3);white-space:nowrap}.tip b{color:var(--fg1)}
#h-table{overflow-x:auto}#h-table td{white-space:nowrap;padding:6px 12px;font-variant-numeric:tabular-nums}#h-table th{white-space:nowrap;letter-spacing:.06em}`;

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
  {title:"Dauer der Umsetzung",note:"Minuten, Punkt = Lauf, Strich = Median ab 3",dots:(b)=>b.buildMinutes,tip:(b)=>[["Läufe",b.buildMinutes.length],...spread(b.buildMinutes,mins)]}];
function niceStep(max){const raw=max/3,p=Math.pow(10,Math.floor(Math.log10(raw)));return Math.max(1,[1,2,5,10].find((m)=>m*p>=raw)*p);}
const hrows=()=>!HIST?[]:HRANGE==="w"?HIST.weeks:HIST.days.slice(-Number(HRANGE));
const hname=(b,last)=>(HRANGE==="w"?"Woche ab "+dm(b.start):dm(b.start))+(last?(HRANGE==="w"?" (läuft noch)":" (heute)"):"");
function drawChart(c,fig,rows){
  const svg=fig.querySelector("svg"),W=svg.clientWidth,H=170,L=34,R=4,T=10,B=22;if(!W)return;
  const vals=rows.map((b)=>c.bars?c.bars(b):c.dots(b)),top=Math.max(0,...vals.map((v)=>!v?0:c.bars?v.reduce((a,p)=>a+p[0],0):Math.max(0,...v)));
  const step=niceStep(top||1),max=Math.max(step,Math.ceil(top/step)*step),band=(W-L-R)/rows.length,y=(v)=>H-B-(H-B-T)*v/max,mid=(i)=>L+band*(i+.5);
  let h="";
  for(let v=0;v<=max;v+=step)h+='<line class="'+(v?"grid":"base")+'" x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v)+'" y2="'+y(v)+'"></line><text x="'+(L-6)+'" y="'+(y(v)+4)+'" text-anchor="end">'+num(v)+'</text>';
  const every=Math.ceil(48/band);
  rows.forEach((b,i)=>{if((rows.length-1-i)%every===0)h+='<text x="'+Math.min(mid(i),W-R-15)+'" y="'+(H-5)+'" text-anchor="middle">'+dm(b.start)+'</text>';});
  h+='<line class="hair" y1="'+T+'" y2="'+(H-B)+'" visibility="hidden"></line>';
  const w=Math.min(24,Math.max(3,band-Math.max(2,band*.3)));
  vals.forEach((v,i)=>{if(!v)return;const x=mid(i)-w/2;let g="";
    if(c.bars){const parts=v.filter((p)=>p[0]>0);let sum=0;
      parts.forEach((p,k)=>{const y0=y(sum)-(k?2:0);sum+=p[0];const y1=Math.min(y(sum),y0-1),end=k===parts.length-1,r=end?Math.min(4,w/2,y0-y1):0;
        g+='<path class="'+p[1]+'" d="M'+x+' '+y0+'V'+(y1+r)+'Q'+x+' '+y1+' '+(x+r)+' '+y1+'H'+(x+w-r)+'Q'+(x+w)+' '+y1+' '+(x+w)+' '+(y1+r)+'V'+y0+'Z"></path>';});
    }else{if(v.length>2){const m=y(median(v)),half=Math.min(14,band/2-1);g+='<line class="c-med" x1="'+(mid(i)-half)+'" x2="'+(mid(i)+half)+'" y1="'+m+'" y2="'+m+'"></line>';}
      g=v.map((n)=>'<circle class="c-dot" cx="'+mid(i)+'" cy="'+y(n)+'" r="4"></circle>').join("")+g;}
    h+='<g'+(i===rows.length-1?' class="now"':'')+'>'+g+'</g>';});
  if(!vals.some((v)=>v&&(c.bars?v.some((p)=>p[0]>0):v.length)))h+='<text x="'+(L+(W-L-R)/2)+'" y="'+(H-B)/2+'" text-anchor="middle">Noch keine Werte</text>';
  svg.setAttribute("viewBox","0 0 "+W+" "+H);svg.innerHTML=h;
  const tip=fig.querySelector(".tip"),hair=svg.querySelector(".hair");
  const show=(i)=>{fig.dataset.i=i;hair.setAttribute("x1",mid(i));hair.setAttribute("x2",mid(i));hair.setAttribute("visibility","visible");
    tip.innerHTML='<b>'+esc(hname(rows[i],i===rows.length-1))+'</b>'+c.tip(rows[i]).map(([k,v])=>'<br>'+(v===""?'':'<b>'+esc(v)+'</b> ')+esc(k)).join("");tip.hidden=false;
    tip.style.top=svg.getBoundingClientRect().top-fig.getBoundingClientRect().top+"px";const tw=tip.offsetWidth,x=mid(i);tip.style.left=Math.max(0,Math.min(W-tw,x+12+tw>W?x-12-tw:x+12))+"px";};
  const hide=()=>{delete fig.dataset.i;tip.hidden=true;hair.setAttribute("visibility","hidden");};
  svg.onpointermove=svg.onpointerdown=(e)=>show(Math.max(0,Math.min(rows.length-1,Math.floor((e.clientX-svg.getBoundingClientRect().left-L)/band))));
  svg.onpointerleave=svg.onblur=hide;svg.onfocus=()=>{if(fig.dataset.i==null&&svg.matches(":focus-visible"))show(rows.length-1);};
  svg.onkeydown=(e)=>{const d={ArrowLeft:-1,ArrowRight:1}[e.key];if(e.key==="Escape")hide();if(!d)return;e.preventDefault();show(Math.max(0,Math.min(rows.length-1,Number(fig.dataset.i??rows.length-1)+d)));};
  if(fig.dataset.i!=null)show(Math.min(Number(fig.dataset.i),rows.length-1));else hide();
}
function drawHistory(){const rows=hrows();if(!rows.length)return;
  document.querySelectorAll("#h-charts figure").forEach((f,i)=>drawChart(CHARTS[i],f,rows));
  const since=HIST.mergedSince?"erfasst ab "+dm(HIST.mergedSince):"noch kein Merge erfasst";
  document.querySelectorAll("#h-charts .since").forEach((e)=>{e.textContent=since;});
  const med=(a,f)=>a.length>2?f(median(a)):a.length?a.map(f).join(", "):"–";
  $("#h-table").innerHTML='<table><thead><tr>'+[HRANGE==="w"?"Woche":"Tag","Läufe","Fehlgeschlagen","Rückfragen","1. Abnahme bestanden","Kosten","Gemergt","Kosten je Merge","Durchlaufzeit","Umsetzung"].map((x)=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'
    +rows.map((b,i)=>'<tr>'+[hname(b,i===rows.length-1),b.runs,b.failed,b.questions,b.firstAccepts?b.firstPassed+" von "+b.firstAccepts:"–",usd(b.costUsd),b.merged??"nicht erfasst",b.mergeCosts.length?usd(b.mergeCosts.reduce((x,y)=>x+y,0)/b.mergeCosts.length):"–",med(b.leadHours,hrs),med(b.buildMinutes,mins)].map((x)=>'<td>'+esc(x)+'</td>').join("")+'</tr>').reverse().join("")+'</tbody></table><p class="hint">Zeiten: Median ab drei Werten, sonst die Einzelwerte.</p>';}
/** Neu zeichnen nur bei neuen Zahlen, sonst verschwände der Hinweis unter dem Mauszeiger alle 15 Sekunden */
function renderHistory(h){const key=JSON.stringify(h);if(!h||key===HKEY)return;HKEY=key;HIST=h;drawHistory();}
$("#h-charts").innerHTML=CHARTS.map((c)=>'<figure><figcaption>'+c.title+'</figcaption><div class="sub">'+(c.keys||[]).map(([k,n])=>'<span class="key"><i class="'+k+'"></i>'+n+'</span>').join("")+(c.note?'<span>'+c.note+'</span>':'')+(c.since?'<span class="since"></span>':'')+'</div><svg tabindex="0" role="img" aria-label="'+c.title+' im Verlauf, Pfeiltasten wechseln den Zeitraum, alle Werte stehen in der Tabelle darunter"></svg><div class="tip" role="status" hidden></div></figure>').join("");
document.querySelectorAll('input[name="h-range"]').forEach((r)=>r.addEventListener("change",()=>{HRANGE=r.value;document.querySelectorAll("#h-charts figure").forEach((f)=>delete f.dataset.i);drawHistory();}));
new ResizeObserver(()=>drawHistory()).observe($("#h-charts"));
`;
