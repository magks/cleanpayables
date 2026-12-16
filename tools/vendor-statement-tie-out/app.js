import { parseCSV, pick, toCents, toISO, money, esc, toCSV, download, wireFile } from '../../assets/csv.js';
const $=id=>document.getElementById(id);
const norm=s=>s.toUpperCase().replace(/[\s\-]/g,'').replace(/\d+/g,d=>String(Number(d)));
const sign=t=>t==='invoice'?1:-1;
function load(text,side){return parseCSV(text).map(r=>{let t=(pick(r,'type')||'invoice').toLowerCase();t=/pay|check|chk|ach/.test(t)?'payment':/credit|cm/.test(t)?'credit':'invoice';return {side,line:r._line,date:toISO(pick(r,'date','line_date','entry_date')),inv:pick(r,'invoice_number','invoice','reference','ref','number'),cents:Math.abs(toCents(pick(r,'amount','total'))),type:t}}).filter(x=>x.cents>0)}
function run(){
  const S=load($('s').value,'statement'),L=load($('l').value,'ledger');const days=Number($('days').value)||0;const ex=[];
  const seen=new Set();for(const x of S){const k=[x.type,norm(x.inv),x.cents].join('|');if(seen.has(k)&&x.inv){x.dup=true;ex.push({kind:'Duplicate statement line',s:x,diff:sign(x.type)*x.cents})}seen.add(k)}
  const sOpen=S.filter(x=>!x.dup),lOpen=[...L];
  for(const x of [...sOpen]){if(!x.inv)continue;const n=norm(x.inv);const ss=sOpen.filter(y=>y.type===x.type&&y.inv&&norm(y.inv)===n),ll=lOpen.filter(y=>y.type===x.type&&y.inv&&norm(y.inv)===n);
    if(ss.length===1&&ll.length===1){const y=ll[0];sOpen.splice(sOpen.indexOf(x),1);lOpen.splice(lOpen.indexOf(y),1);if(y.cents!==x.cents)ex.push({kind:'Amount mismatch',s:x,l:y,diff:sign(x.type)*(x.cents-y.cents)})}}
  const dd=(a,b)=>Math.abs(Date.parse(a)-Date.parse(b))/864e5;
  for(const x of [...sOpen]){const c=lOpen.filter(y=>y.type===x.type&&y.cents===x.cents&&dd(x.date,y.date)<=days);if(c.length!==1)continue;const y=c[0];const back=sOpen.filter(z=>z.type===y.type&&z.cents===y.cents&&dd(z.date,y.date)<=days);if(back.length!==1)continue;sOpen.splice(sOpen.indexOf(x),1);lOpen.splice(lOpen.indexOf(y),1)}
  for(const x of sOpen)ex.push({kind:'Missing in your books',s:x,diff:sign(x.type)*x.cents});for(const y of lOpen)ex.push({kind:'Missing on statement',l:y,diff:-sign(y.type)*y.cents});
  const bal=a=>a.reduce((t,x)=>t+sign(x.type)*x.cents,0);const sb=bal(S),lb=bal(L);const d=sb-lb;
  const cell=x=>x?esc(x.date)+' · '+esc(x.inv||'(no #)')+' · '+x.type+' · '+money(x.cents):'';
  let h='<div class="stats"><div class="panel"><div class="note">Statement balance</div><div class="big">'+money(sb)+'</div></div><div class="panel"><div class="note">Your ledger balance</div><div class="big">'+money(lb)+'</div></div><div class="panel"><div class="note">Difference</div><div class="big '+(d?'bad':'ok')+'">'+money(d)+'</div></div></div>';
  h+='<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">'+(ex.length?'What explains the difference':'Everything ties out')+'</b>'+(ex.length?'<button class="btn ghost" id="exp">Export CSV</button>':'')+'</div>';
  if(ex.length){h+='<table><tr><th>Issue</th><th>Statement line</th><th>Your ledger</th><th class="num">Effect</th></tr>'+ex.map(e=>'<tr><td><span class="pill'+(e.kind.startsWith('Missing on')?' w':'')+'">'+e.kind+'</span></td><td>'+cell(e.s)+'</td><td>'+cell(e.l)+'</td><td class="num">'+money(e.diff)+'</td></tr>').join('')+'</table>';
    const tot=ex.reduce((t,e)=>t+e.diff,0);h+='<p class="note">Explained: '+money(tot)+(tot===d?' — matches the full difference.':' of '+money(d)+'.')+'</p>'}
  $('out').innerHTML=h+'</div>';
  $('exp')?.addEventListener('click',()=>download('statement-tie-out.csv',toCSV([['issue','statement_line','ledger_line','effect'],...ex.map(e=>[e.kind,cell(e.s),cell(e.l),(e.diff/100).toFixed(2)])])));
}
async function sample(){$('s').value=await (await fetch('../../samples/statement-sample.csv')).text();$('l').value=await (await fetch('../../samples/ledger-sample.csv')).text()}
$('sample').onclick=sample;$('run').onclick=run;wireFile($('f1'),$('s'));wireFile($('f2'),$('l'));
const q=new URLSearchParams(location.search).get('demo');if(q){sample().then(()=>{if(q==='run'){run();$('out').scrollIntoView()}})}
