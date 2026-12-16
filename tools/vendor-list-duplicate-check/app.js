import { parseCSV, pick, esc, toCSV, download, wireFile } from '../../assets/csv.js';
const $=id=>document.getElementById(id);
const SUF=new Set(['inc','llc','ltd','co','corp','corporation','company','services','service','the','and','group','l','p']);
const ABBR={street:'st',road:'rd',avenue:'ave',drive:'dr',court:'ct',suite:'ste',boulevard:'blvd',lane:'ln',p:'',o:'',po:'pobox',box:'',pobox:'pobox'};
const nm=s=>s.toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(w=>w&&!SUF.has(w)).join('');
const ad=(a,c,z)=>{const st=(a||'').toLowerCase().replace(/p\.?\s*o\.?\s*box/g,'pobox').replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(Boolean).map(w=>ABBR[w]??w).filter(Boolean).join(' ');return st?st+'|'+(c||'').toLowerCase().replace(/[^a-z]/g,'')+'|'+(z||'').slice(0,5):''};
const L={TAX:'Same tax ID',BANK:'Same bank account',ADDR:'Same address',NAME:'Same name + ZIP'};
let rows=[];
function run(){
  rows=parseCSV($('csv').value).map(r=>({id:pick(r,'vendor_id','id','vendor_number')||('line '+r._line),name:pick(r,'name','vendor','vendor_name'),tax:pick(r,'tax_id','tin','ein').replace(/[^0-9a-z]/gi,''),addr:pick(r,'address','address1','street'),city:pick(r,'city'),zip:pick(r,'postal','zip','zip_code','postal_code'),bank:(pick(r,'bank_routing','routing')+'/'+pick(r,'bank_account','account','account_number')).replace(/\s/g,''),status:(pick(r,'status')||'active').toLowerCase()}));
  const idx=new Map(),pairs=new Map();
  for(const v of rows){const ks=[['TAX',v.tax],['BANK',v.bank.length>3&&!v.bank.startsWith('/')&&!v.bank.endsWith('/')?v.bank:''],['ADDR',ad(v.addr,v.city,v.zip)],['NAME',v.name&&v.zip?nm(v.name)+'|'+v.zip.slice(0,5):'']];
    for(const [c,k] of ks){if(!k)continue;const b=idx.get(c+k)||[];for(const o of b){const pk=o.id+'|'+v.id;if(!pairs.has(pk))pairs.set(pk,{a:o,b:v,codes:[]});pairs.get(pk).codes.push(c)}b.push(v);idx.set(c+k,b)}}
  const missing=rows.filter(v=>!v.tax&&v.status!=='inactive');
  const P=[...pairs.values()];
  const last4=v=>v.bank.length>3&&!v.bank.endsWith('/')?'…'+v.bank.slice(-4):'';
  let h='<div class="stats"><div class="panel"><div class="note">Vendors checked</div><div class="big">'+rows.length+'</div></div><div class="panel"><div class="note">Likely duplicate pairs</div><div class="big '+(P.length?'bad':'ok')+'">'+P.length+'</div></div><div class="panel"><div class="note">Active, no tax ID</div><div class="big '+(missing.length?'warn':'ok')+'">'+missing.length+'</div></div></div>';
  if(P.length){h+='<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Possible duplicate vendors</b><button class="btn ghost" id="exp">Export CSV</button></div><table><tr><th>Why</th><th>Record A</th><th>Record B</th></tr>';
    for(const p of P)h+='<tr><td>'+p.codes.map(c=>'<span class="pill">'+L[c]+'</span>').join(' ')+'</td><td><b>'+esc(p.a.id)+'</b> '+esc(p.a.name)+'<br><span class="note">'+esc(p.a.addr)+' '+esc(p.a.zip)+' '+last4(p.a)+'</span></td><td><b>'+esc(p.b.id)+'</b> '+esc(p.b.name)+'<br><span class="note">'+esc(p.b.addr)+' '+esc(p.b.zip)+' '+last4(p.b)+(p.b.status==='inactive'?' (inactive)':'')+'</span></td></tr>';h+='</table></div>'}
  if(missing.length)h+='<div class="panel"><b>Active vendors with no tax ID</b> <span class="note">(request a W-9 before you pay them again)</span><ul>'+missing.map(v=>'<li>'+esc(v.id)+' '+esc(v.name)+'</li>').join('')+'</ul></div>';
  $('out').innerHTML=h;
  $('exp')?.addEventListener('click',()=>download('vendor-duplicates.csv',toCSV([['reasons','vendor_a','name_a','vendor_b','name_b'],...P.map(p=>[p.codes.map(c=>L[c]).join('; '),p.a.id,p.a.name,p.b.id,p.b.name]),...missing.map(v=>['Missing tax ID',v.id,v.name,'',''])])));
}
async function sample(){$('csv').value=await (await fetch('../../samples/vendors-sample.csv')).text()}
$('sample').onclick=sample;$('run').onclick=run;wireFile($('file'),$('csv'));
const q=new URLSearchParams(location.search).get('demo');if(q){sample().then(()=>{if(q==='run'){run();$('out').scrollIntoView()}})}
