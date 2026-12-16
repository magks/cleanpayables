// Vendor Bank-Change Check: browser-only UI and CSV adapter. No network calls except same-site sample files.
import { parseCSV, toCents, money, esc, toCSV, download, wireFile } from '../../assets/csv.js';
import { audit, RULES } from './audit.js';
const $ = id => document.getElementById(id);
const FIELDS = { v: 'vendors', c: 'changes', k: 'verifications', p: 'payments' };
const SAMPLE = { v: 'bank-change-vendors-sample.csv', c: 'bank-change-changes-sample.csv', k: 'bank-change-verifications-sample.csv', p: 'bank-change-payments-sample.csv' };
let last = null;

// Accepts ISO UTC (2026-11-02T15:10:00Z), "2026-11-02 15:10", "2026-11-02", "11/02/2026" or "11/02/2026 3:10 PM".
// Times without a zone are read as UTC, the same clock the cooling-off count uses.
export function normTime(v) {
  v = String(v ?? '').trim(); let m, y, mo, d, hh = 0, mi = 0, ss = 0;
  if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|UTC)?$/i))) {
    [, y, mo, d] = m; hh = +(m[4] ?? 0); mi = +(m[5] ?? 0); ss = +(m[6] ?? 0);
  } else if ((m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i))) {
    mo = m[1]; d = m[2]; y = m[3].length === 2 ? '20' + m[3] : m[3]; hh = +(m[4] ?? 0); mi = +(m[5] ?? 0); ss = +(m[6] ?? 0);
    if (m[7]) { const pm = m[7].toUpperCase() === 'PM'; if (pm && hh < 12) hh += 12; if (!pm && hh === 12) hh = 0; }
  } else return '';
  const t = Date.UTC(+y, +mo - 1, +d, hh, mi, ss);
  if (!Number.isFinite(t)) return '';
  const dt = new Date(t);
  if (dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d) return '';
  return dt.toISOString();
}
const acct = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const yn = s => /^(y|yes|true|1)$/i.test(String(s ?? '').trim()) ? 'y' : 'n';

function read(key, errors) {
  const rows = parseCSV($(key).value);
  const out = [];
  for (const r of rows) {
    const line = FIELDS[key] + ' line ' + r._line;
    if (key === 'v') {
      if (!r.id) { errors.push(line + ': missing id'); continue; }
      out.push({ id: r.id, name: r.name || r.id, email: (r.email || '').toLowerCase(), account: acct(r.account ?? r.bank_account), routing: acct(r.routing ?? r.bank_routing) });
    } else {
      const vendor = r.vendor ?? r.vendor_id ?? '';
      const timestamp = normTime(r.timestamp ?? r.date ?? r.changed_at);
      if (!vendor) { errors.push(line + ': missing vendor'); continue; }
      if (!timestamp) { errors.push(line + ': unreadable date "' + (r.timestamp ?? r.date ?? '') + '"'); continue; }
      if (key === 'c') out.push({ id: r.id || ('change-' + r._line), timestamp, vendor, field: (r.field || '').toLowerCase().replace(/\s+/g, '_'),
        old_value: /account|routing/.test(r.field || '') ? acct(r.old_value) : (r.old_value || ''), new_value: /account|routing/.test(r.field || '') ? acct(r.new_value) : (r.new_value || ''),
        changed_by: r.changed_by || '', request_email: (r.request_email || '').toLowerCase() });
      else if (key === 'k') out.push({ id: r.id || ('check-' + r._line), timestamp, vendor, method: (r.method || '').toLowerCase(), verified_by: r.verified_by || '', phone_on_file: yn(r.phone_on_file) });
      else {
        const cents = r.amount !== undefined && r.amount !== '' ? toCents(r.amount) : Math.round(Number(r.cents));
        if (!Number.isFinite(cents) || cents <= 0) { errors.push(line + ': unreadable amount'); continue; }
        out.push({ id: r.id || ('payment-' + r._line), timestamp, vendor, cents, account: acct(r.account ?? r.bank_account) });
      }
    }
  }
  return out;
}

function run() {
  const errors = [];
  const data = { vendors: read('v', errors), changes: read('c', errors), verifications: read('k', errors), payments: read('p', errors) };
  const days = Math.max(0, Math.min(30, Math.round(Number($('days').value) || 0)));
  data.settings = { cooling_days: days, disabled_rules: [] };
  data.allowlist = $('allow').value.split(/\r?\n/).map(l => l.trim().split(/[\s,;]+/).filter(Boolean)).filter(a => a.length >= 3).map(a => ({ account: acct(a[0]), vendors: a.slice(1) }));
  const known = new Set(data.vendors.map(v => v.id));
  for (const t of ['changes', 'verifications', 'payments']) for (const row of data[t]) if (!known.has(row.vendor)) errors.push(t + ' ' + row.id + ': vendor "' + row.vendor + '" is not in the vendor list');
  if (!data.vendors.length) errors.unshift('The vendor list is empty. Load the sample or paste your vendor list first.');
  if (errors.length && !data.vendors.length) { $('out').innerHTML = '<div class="panel"><b class="bad">Could not run</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>'; return; }
  const res = audit(data); last = res;
  const name = Object.fromEntries(data.vendors.map(v => [v.id, v.name]));
  const vn = id => esc(name[id] || id) + ' <span class="note">(' + esc(id) + ')</span>';
  const dt = t => esc(t.slice(0, 16).replace('T', ' ')) + ' UTC';
  const nChanges = data.changes.filter(c => c.field === 'account' || c.field === 'routing').length;
  const flaggedChanges = new Set(res.exceptions.map(e => e.change_id)).size;
  let h = '<div class="stats"><div class="panel"><div class="note">Bank / routing changes reviewed</div><div class="big">' + nChanges + '</div></div>' +
    '<div class="panel"><div class="note">Changes flagged</div><div class="big ' + (flaggedChanges ? 'warn' : 'ok') + '">' + flaggedChanges + '</div></div>' +
    '<div class="panel"><div class="note">Payments released without independent verification</div><div class="big ' + (res.risks.length ? 'bad' : 'ok') + '">' + res.risks.length + '</div></div>' +
    '<div class="panel"><div class="note">Amount paid to unverified bank details</div><div class="big ' + (res.totalCents ? 'bad' : 'ok') + '">' + money(res.totalCents) + '</div></div></div>';
  if (errors.length) h += '<div class="panel"><b class="warn">Rows skipped or not matched</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>';
  h += '<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Payments at risk</b>' + (res.risks.length ? '<button class="btn ghost" id="expR">Export CSV</button>' : '') + '</div>';
  h += res.risks.length ? '<table><tr><th>Payment</th><th>Vendor</th><th>Released</th><th class="num">Amount</th><th>Rules</th><th>Why</th></tr>' +
    res.risks.map(r => '<tr><td>' + esc(r.payment_id) + '</td><td>' + vn(r.vendor) + '</td><td>' + dt(r.timestamp) + '</td><td class="num">' + money(r.cents) + '</td><td>' + esc(r.rules) + '</td><td>' + esc(r.evidence) + '</td></tr>').join('') +
    '</table><p class="note">Total: ' + money(res.totalCents) + '. If any of these went to an account you did not expect, contact your bank right away.</p>' : '<p class="ok">No payment went to bank details that lacked an independent callback.</p>';
  h += '</div><div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Flagged bank-detail changes</b>' + (res.exceptions.length ? '<button class="btn ghost" id="expE">Export CSV</button>' : '') + '</div>';
  h += res.exceptions.length ? '<table><tr><th>Change</th><th>Vendor</th><th>Changed</th><th>Rule</th><th>Evidence</th></tr>' +
    res.exceptions.map(e => '<tr><td>' + esc(e.change_id) + '</td><td>' + vn(e.vendor) + '</td><td>' + dt(e.timestamp) + '</td><td><span class="pill' + (e.rule === 'R4' || e.rule === 'R3' ? ' w' : '') + '">' + e.rule + '</span> ' + esc(RULES[e.rule]) + '</td><td>' + esc(e.evidence) + '</td></tr>').join('') + '</table>'
    : '<p class="ok">No bank-detail change was flagged.</p>';
  $('out').innerHTML = h + '</div>';
  $('expR')?.addEventListener('click', () => download('bank-change-payments-at-risk.csv', toCSV([['payment_id', 'vendor_id', 'vendor', 'released_utc', 'amount', 'rules', 'why'], ...res.risks.map(r => [r.payment_id, r.vendor, name[r.vendor] || '', r.timestamp, (r.cents / 100).toFixed(2), r.rules, r.evidence])])));
  $('expE')?.addEventListener('click', () => download('bank-change-flagged-changes.csv', toCSV([['change_id', 'vendor_id', 'vendor', 'changed_utc', 'rule', 'rule_meaning', 'evidence'], ...res.exceptions.map(e => [e.change_id, e.vendor, name[e.vendor] || '', e.timestamp, e.rule, RULES[e.rule], e.evidence])])));
}

async function sample() { await Promise.all(Object.keys(SAMPLE).map(async k => { $(k).value = await (await fetch('../../samples/' + SAMPLE[k])).text(); })); }
$('sample').onclick = sample; $('run').onclick = run;
for (const [k, f] of [['v', 'fv'], ['c', 'fc'], ['k', 'fk'], ['p', 'fp']]) wireFile($(f), $(k));
const q = new URLSearchParams(location.search).get('demo');
if (q) sample().then(() => { if (q === 'run') { run(); $('out').scrollIntoView(); } });
