// P-Card Exception Audit: browser-only UI and CSV adapter. No network calls except same-site sample files.
import { parseCSV, pick, toCents, toISO, money, esc, toCSV, download, wireFile } from '../../assets/csv.js';
import { audit, REASONS } from './audit.js';

const $ = id => document.getElementById(id);
const SAMPLE = {
  cards: 'p-card-cardholders-sample.csv',
  txns: 'p-card-transactions-sample.csv'
};

function normTime(v) {
  const s = String(v ?? '').trim();
  if (!s) return '00:00';
  let m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i);
  if (!m) return '';
  let hh = +m[1], mi = +m[2];
  if (m[3]) {
    const pm = m[3].toUpperCase() === 'PM';
    if (pm && hh < 12) hh += 12;
    if (!pm && hh === 12) hh = 0;
  }
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59) return '';
  return String(hh).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
}

function parseBool(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (/^(y|yes|true|1|attached|ok)$/.test(s)) return true;
  if (/^(n|no|false|0|missing|none|)$/.test(s)) return false;
  return null;
}

function parseCardholders(text, errors) {
  const rows = parseCSV(text);
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const line = 'Cardholders line ' + r._line;
    const cardId = pick(r, 'card_id', 'cardid', 'card', 'id');
    if (!cardId) { errors.push(line + ': missing card_id'); continue; }
    if (seen.has(cardId)) { errors.push(line + ': duplicate card_id "' + cardId + '"'); continue; }
    seen.add(cardId);
    const limitRaw = pick(r, 'monthly_limit', 'monthlylimit', 'limit');
    const monthlyLimit = limitRaw !== '' ? toCents(limitRaw) : 0;
    if (!Number.isFinite(monthlyLimit) || monthlyLimit < 0) {
      errors.push(line + ': unreadable monthly_limit "' + limitRaw + '"');
      continue;
    }
    const endRaw = pick(r, 'end_date', 'enddate', 'termination_date');
    const endDate = endRaw ? toISO(endRaw) : '';
    if (endRaw && !endDate) { errors.push(line + ': unreadable end_date "' + endRaw + '"'); continue; }
    out.push({
      cardId,
      name: pick(r, 'name', 'cardholder', 'employee') || cardId,
      department: pick(r, 'department', 'dept', 'team') || '',
      monthlyLimit,
      endDate
    });
  }
  return out;
}

function parseTransactions(text, knownCards, errors) {
  const rows = parseCSV(text);
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const line = 'Transactions line ' + r._line;
    const cardId = pick(r, 'card_id', 'cardid', 'card');
    const dateRaw = pick(r, 'date', 'txn_date', 'transaction_date', 'post_date');
    const date = toISO(dateRaw);
    const merchant = pick(r, 'merchant', 'vendor', 'description');
    const amtRaw = pick(r, 'amount', 'charge', 'total');
    const cents = amtRaw !== '' ? toCents(amtRaw) : (r.cents !== undefined && r.cents !== '' ? Math.round(Number(r.cents)) : NaN);
    if (!cardId) { errors.push(line + ': missing card_id'); continue; }
    if (!knownCards.has(cardId)) { errors.push(line + ': card_id "' + cardId + '" is not in the cardholders list'); continue; }
    if (!date) { errors.push(line + ': unreadable date "' + dateRaw + '"'); continue; }
    if (!merchant) { errors.push(line + ': missing merchant'); continue; }
    if (!Number.isFinite(cents) || cents <= 0) { errors.push(line + ': unreadable amount "' + (amtRaw || r.cents || '') + '"'); continue; }
    const timeRaw = pick(r, 'time', 'txn_time');
    const time = normTime(timeRaw);
    if (!time) { errors.push(line + ': unreadable time "' + timeRaw + '"'); continue; }
    const receiptVal = parseBool(pick(r, 'receipt', 'has_receipt', 'receipt_attached'));
    if (receiptVal === null) { errors.push(line + ': unreadable receipt value "' + pick(r, 'receipt', 'has_receipt') + '" (use yes or no)'); continue; }
    let id = pick(r, 'id', 'txn_id', 'transaction_id') || ('TXN-' + r._line);
    if (seen.has(id)) id = id + '-L' + r._line;
    seen.add(id);
    out.push({
      id,
      cardId,
      date,
      time,
      merchant,
      category: pick(r, 'category', 'mcc_category', 'mcc') || '',
      cents,
      receipt: receiptVal,
      note: pick(r, 'note', 'memo', 'business_purpose') || ''
    });
  }
  return out;
}

function parseHolidays(text) {
  return text.split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const m = l.match(/^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})(?:[\s,;]+(.*))?$/);
      if (!m) return null;
      const date = toISO(m[1]);
      return date ? { date, name: (m[2] || '').trim() } : null;
    })
    .filter(Boolean);
}

function pillClass(reason) {
  if (reason === 'UNEXPLAINED_OFF_DAY' || reason === 'MISSING_RECEIPT') return 'pill w';
  return 'pill';
}

function run() {
  const errors = [];
  const cardholders = parseCardholders($('cards').value, errors);
  const knownCards = new Set(cardholders.map(c => c.cardId));
  const transactions = parseTransactions($('txns').value, knownCards, errors);

  const txnLimitCents = toCents($('txnLimit').value || '0');
  const receiptGrace = Math.max(0, Math.min(60, Math.round(Number($('grace').value) || 0)));
  const asOf = toISO($('asOf').value);
  const blockedCategories = $('blocked').value.split(/[,\n|]+/).map(s => s.trim()).filter(Boolean);
  const holidays = parseHolidays($('holidays').value);

  if (!cardholders.length) errors.unshift('The cardholders list is empty. Load the sample or paste your cardholders CSV first.');
  if (!transactions.length) errors.unshift('The transactions list is empty. Load the sample or paste your transactions CSV first.');
  if (!Number.isFinite(txnLimitCents) || txnLimitCents < 0) errors.push('Single-transaction limit must be a non-negative dollar amount.');
  if (!asOf) errors.push('Review (as-of) date must be a valid YYYY-MM-DD date.');

  if (!cardholders.length || !transactions.length || !asOf) {
    $('out').innerHTML = '<div class="panel"><b class="bad">Could not run</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>';
    return;
  }

  const res = audit({
    policy: { transactionLimit: txnLimitCents, receiptGrace, asOf, blockedCategories },
    holidays,
    cardholders,
    transactions
  });

  const splitTotalCents = res.splits.reduce((s, g) => s + g.totalCents, 0);

  let h = '<div class="stats">' +
    '<div class="panel"><div class="note">Transactions reviewed</div><div class="big">' + transactions.length + '</div><div class="note">' + money(res.totalSpendCents) + ' total spend</div></div>' +
    '<div class="panel"><div class="note">Policy exceptions flagged</div><div class="big ' + (res.flags.length ? 'bad' : 'ok') + '">' + res.flags.length + '</div><div class="note">across ' + res.flaggedTxnCount + ' transaction' + (res.flaggedTxnCount === 1 ? '' : 's') + '</div></div>' +
    '<div class="panel"><div class="note">Flagged spend</div><div class="big ' + (res.flaggedSpendCents ? 'warn' : 'ok') + '">' + money(res.flaggedSpendCents) + '</div><div class="note">unique flagged charges</div></div>' +
    '<div class="panel"><div class="note">Split-purchase groups</div><div class="big ' + (res.splits.length ? 'bad' : 'ok') + '">' + res.splits.length + '</div><div class="note">' + (res.splits.length ? money(splitTotalCents) + ' combined' : 'none detected') + '</div></div>' +
    '</div>';

  if (errors.length) {
    h += '<div class="panel"><b class="warn">Rows skipped or warnings</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>';
  }

  h += '<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Flagged exceptions (' + res.flags.length + ')</b>' +
    (res.flags.length ? '<button class="btn ghost" id="expFlags">Export exceptions CSV</button>' : '') + '</div>';
  if (res.flags.length) {
    h += '<table><tr><th>Txn ID</th><th>Cardholder</th><th>Date</th><th>Merchant</th><th>Category</th><th class="num">Amount</th><th>Rule</th><th>Evidence</th></tr>' +
      res.flags.map(f =>
        '<tr><td>' + esc(f.id) + '</td>' +
        '<td>' + esc(f.cardName) + ' <span class="note">(' + esc(f.cardId) + ')</span></td>' +
        '<td>' + esc(f.date) + ' ' + esc(f.time) + '</td>' +
        '<td>' + esc(f.merchant) + '</td>' +
        '<td>' + esc(f.category) + '</td>' +
        '<td class="num">' + money(f.cents) + '</td>' +
        '<td><span class="' + pillClass(f.reason) + '">' + esc(f.reason) + '</span><br><span class="note">' + esc(REASONS[f.reason] || '') + '</span></td>' +
        '<td>' + esc(f.evidence) + '</td></tr>'
      ).join('') + '</table>';
  } else {
    h += '<p class="ok">No policy exceptions were found under the current settings.</p>';
  }
  h += '</div>';

  h += '<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Cardholder monthly summary</b>' +
    (res.summaries.length ? '<button class="btn ghost" id="expSum">Export summary CSV</button>' : '') + '</div>' +
    '<table><tr><th>Month</th><th>Cardholder</th><th>Department</th><th class="num">Charges</th><th class="num">Spend</th><th class="num">Monthly limit</th><th class="num">Exception flags</th></tr>' +
    res.summaries.map(s =>
      '<tr><td>' + esc(s.month) + '</td>' +
      '<td>' + esc(s.cardName) + ' <span class="note">(' + esc(s.cardId) + ')</span></td>' +
      '<td>' + esc(s.department) + '</td>' +
      '<td class="num">' + s.count + '</td>' +
      '<td class="num ' + (s.monthlyLimit > 0 && s.cents > s.monthlyLimit ? 'bad' : '') + '">' + money(s.cents) + '</td>' +
      '<td class="num">' + (s.monthlyLimit > 0 ? money(s.monthlyLimit) : '—') + '</td>' +
      '<td class="num ' + (s.exceptions ? 'warn' : 'ok') + '">' + s.exceptions + '</td></tr>'
    ).join('') + '</table></div>';

  $('out').innerHTML = h;

  $('expFlags')?.addEventListener('click', () => download('p-card-exceptions.csv', toCSV([
    ['txn_id', 'card_id', 'cardholder', 'department', 'date', 'time', 'merchant', 'category', 'amount', 'receipt', 'note', 'reason', 'reason_meaning', 'evidence', 'related_total'],
    ...res.flags.map(f => [
      f.id, f.cardId, f.cardName, f.department, f.date, f.time, f.merchant, f.category,
      (f.cents / 100).toFixed(2), f.receipt ? 'yes' : 'no', f.note, f.reason, REASONS[f.reason] || '',
      f.evidence, f.totalCents !== null ? (f.totalCents / 100).toFixed(2) : ''
    ])
  ])));

  $('expSum')?.addEventListener('click', () => download('p-card-monthly-summary.csv', toCSV([
    ['month', 'card_id', 'cardholder', 'department', 'charge_count', 'spend', 'monthly_limit', 'exception_flags'],
    ...res.summaries.map(s => [
      s.month, s.cardId, s.cardName, s.department, s.count,
      (s.cents / 100).toFixed(2), s.monthlyLimit > 0 ? (s.monthlyLimit / 100).toFixed(2) : '', s.exceptions
    ])
  ])));
}

async function sample() {
  const [c, t] = await Promise.all([
    fetch('../../samples/' + SAMPLE.cards).then(r => r.text()),
    fetch('../../samples/' + SAMPLE.txns).then(r => r.text())
  ]);
  $('cards').value = c;
  $('txns').value = t;
  $('txnLimit').value = '500.00';
  $('grace').value = '3';
  $('asOf').value = '2026-11-05';
  $('blocked').value = 'Gift Cards, Alcohol, Personal Services';
  $('holidays').value = '2026-10-12 Indigenous Peoples Day';
}

$('sample').onclick = sample;
$('run').onclick = run;
wireFile($('fcards'), $('cards'));
wireFile($('ftxns'), $('txns'));

const q = new URLSearchParams(location.search).get('demo');
if (q) sample().then(() => { if (q === 'run') { run(); $('out').scrollIntoView(); } });
