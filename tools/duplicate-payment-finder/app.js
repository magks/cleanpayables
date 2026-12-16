import { audit } from '../../assets/dpf-audit.js';
import { parseCSV, pick, toCents, toISO, money, esc, toCSV, download, wireFile } from '../../assets/csv.js';
const $=id=>document.getElementById(id);
const label={EXACT_DUP:'Exact duplicate',NUMBER_VARIANT:'Invoice # typed differently',VENDOR_ALIAS:'Same vendor, two names',NEAR_AMOUNT_DATE:'Same amount, close dates'};
const key=s=>s.toUpperCase().replace(/\b(INC|LLC|LTD|CO|CORP|COMPANY|CORPORATION)\b/g,'').replace(/[^A-Z0-9]/g,'')||'X';
let last=null;
function run(){
  const rows=parseCSV($('csv').value);const errors=[];const vendors=new Map();const payments=[];
  rows.forEach((r,i)=>{
    const name=pick(r,'vendor','vendor_name','payee','name');const inv=pick(r,'invoice_number','invoice','invoice_no','ref','reference','bill_no');
    const idate=toISO(pick(r,'invoice_date','bill_date','date'));const pdate=toISO(pick(r,'payment_date','paid_date','date_paid'))||idate;
    const cents=toCents(pick(r,'amount','amount_paid','total'));let status=(pick(r,'status')||'paid').toLowerCase();
    if(!['paid','voided','reversed'].includes(status))status=/void/.test(status)?'voided':/revers/.test(status)?'reversed':'paid';
    if(!name||!inv||!idate||!(cents>0)){errors.push('Line '+r._line+': needs vendor, invoice_number, invoice_date and a positive amount');return}
    const vid=key(name);const remit=key(pick(r,'remit_to','remit','address','tax_id')||name);
    if(!vendors.has(vid))vendors.set(vid,{id:vid,name,remitId:remit,taxLast4:''});
    payments.push({id:'P'+(i+1),vendorId:vid,vendorName:name,invoiceNumber:inv,invoiceDate:idate,paymentDate:pdate,amountCents:cents,status,line:r._line});
  });
  const nearDays=Math.max(0,Math.min(9,Number($('days').value)||0));
  const res=audit({vendors:[...vendors.values()],payments,credits:[],schedules:[],rules:{prefixes:['INV','#','NO'],nearDays}});
  last=res;render(res,payments.length,errors);
}
function render(res,n,errors){
  const flags=res.flags;
  let h='<div class="stats"><div class="panel"><div class="note">Payments checked</div><div class="big">'+n+'</div></div><div class="panel"><div class="note">Possible duplicates</div><div class="big '+(flags.length?'bad':'ok')+'">'+flags.length+'</div></div><div class="panel"><div class="note">Money at risk</div><div class="big '+(flags.length?'bad':'ok')+'">'+money(res.amountCents)+'</div></div></div>';
  if(errors.length)h+='<p class="warn">'+errors.length+' row(s) skipped: '+esc(errors.slice(0,3).join('; '))+'</p>';
  if(flags.length){h+='<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Review these payments</b><button class="btn ghost" id="exp">Export CSV</button></div><table><tr><th>Why</th><th>Vendor</th><th>Original</th><th>Possible duplicate</th><th class="num">Amount</th></tr>';
    for(const f of flags)h+='<tr><td><span class="pill'+(f.reason==='NEAR_AMOUNT_DATE'?' w':'')+'">'+label[f.reason]+'</span></td><td>'+esc(f.payment.vendorName)+'</td><td>'+esc(f.original.invoiceNumber)+'<br><span class="note">paid '+f.original.paymentDate+'</span></td><td>'+esc(f.payment.invoiceNumber)+'<br><span class="note">paid '+f.payment.paymentDate+(f.payment.vendorName!==f.original.vendorName?' as '+esc(f.payment.vendorName):'')+'</span></td><td class="num">'+money(f.amountCents)+'</td></tr>';
    h+='</table></div>'}
  else h+='<div class="panel ok">No likely duplicates found.</div>';
  $('out').innerHTML=h;
  $('exp')?.addEventListener('click',()=>download('possible-duplicates.csv',toCSV([['reason','vendor','original_invoice','original_paid','duplicate_invoice','duplicate_paid','amount'],...flags.map(f=>[label[f.reason],f.payment.vendorName,f.original.invoiceNumber,f.original.paymentDate,f.payment.invoiceNumber,f.payment.paymentDate,(f.amountCents/100).toFixed(2)])])));
}
async function sample(){$('csv').value=await (await fetch('../../samples/payments-sample.csv')).text()}
$('sample').onclick=sample;$('run').onclick=run;wireFile($('file'),$('csv'));
const q=new URLSearchParams(location.search).get('demo');if(q){sample().then(()=>{if(q==='run'){run();document.getElementById('out').scrollIntoView()}})}
