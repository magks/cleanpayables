// Minimal RFC4180-style CSV parser and helpers. Runs entirely in the browser.
export function parseCSV(text){
  const rows=[];let row=[],f='',q=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){if(c==='"'){if(text[i+1]==='"'){f+='"';i++}else q=false}else f+=c}
    else if(c==='"')q=true;else if(c===','){row.push(f);f=''}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(f);f='';if(row.some(v=>v.trim()!==''))rows.push(row);row=[]}
    else f+=c}
  row.push(f);if(row.some(v=>v.trim()!==''))rows.push(row);
  if(!rows.length)return[];
  const head=rows[0].map(h=>h.trim().toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,''));
  return rows.slice(1).map((r,n)=>{const o={_line:n+2};head.forEach((h,j)=>o[h]=(r[j]??'').trim());return o});
}
export function pick(o,...names){for(const n of names){if(o[n]!==undefined&&o[n]!=='')return o[n]}return ''}
export function toCents(v){const s=String(v).replace(/[$,\s]/g,'');const neg=/^\(.*\)$/.test(s)||s.startsWith('-');const n=Number(s.replace(/[()\-]/g,''));if(!Number.isFinite(n))return NaN;return (neg?-1:1)*Math.round(n*100)}
export function toISO(v){v=String(v).trim();let m;
  if(m=v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))return m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
  if(m=v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/)){const y=m[3].length===2?'20'+m[3]:m[3];return y+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0')}
  return ''}
export const money=c=>(c<0?'-':'')+'$'+(Math.abs(c)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
export const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
export function toCSV(rows){return rows.map(r=>r.map(v=>{v=String(v??'');if(/^[=+\-@]/.test(v))v="'"+v;return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v}).join(',')).join('\n')}
export function download(name,text){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download=name;a.click()}
export function wireFile(input,textarea){input.addEventListener('change',async()=>{const f=input.files[0];if(f)textarea.value=await f.text()})}
