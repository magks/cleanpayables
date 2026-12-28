// Freight Invoice Audit: browser-only UI and CSV adapter. No network calls except same-site sample files.
import { parseCSV, pick, toCents, toISO, money, esc, toCSV, download, wireFile } from '../../assets/csv.js';
import { audit, REASONS } from './audit.js';

const $ = id => document.getElementById(id);
const SAMPLE = {
  cards: 'freight-rate-cards-sample.csv',
  rates: 'freight-rates-sample.csv',
  ships: 'freight-shipments-sample.csv'
};
const CODE = /^[A-Za-z0-9][A-Za-z0-9_.\-]{0,39}$/;

const dollars = c => (c / 100).toFixed(2);

// "LIFTGATE:35.00; RESIDENTIAL:5.00" or JSON {"LIFTGATE":3500} (cents) -> {code: cents}
function parseCaps(raw, line, errors) {
  const out = {};
  const s = String(raw ?? '').trim();
  if (!s) return out;
  if (s.startsWith('{')) {
    try {
      const o = JSON.parse(s);
      for (const [k, v] of Object.entries(o)) {
        if (!CODE.test(k) || !Number.isSafeInteger(v) || v < 0) throw Error();
        out[k] = v;
      }
      return out;
    } catch { errors.push(line + ': unreadable allowed_accessorials JSON "' + s + '"'); return null; }
  }
  for (const part of s.split(/[;|]+/).map(p => p.trim()).filter(Boolean)) {
    const m = part.match(/^([^:=]+)[:=]\s*(.+)$/);
    const code = m ? m[1].trim().toUpperCase() : '';
    const cents = m ? toCents(m[2]) : NaN;
    if (!m || !CODE.test(code) || !Number.isFinite(cents) || cents < 0) {
      errors.push(line + ': unreadable allowed accessorial "' + part + '" (use CODE:max, e.g. LIFTGATE:35.00)');
      return null;
    }
    out[code] = cents;
  }
  return out;
}

// "LIFTGATE:30.00; RESIDENTIAL:5.00" or JSON [{"code":"LIFTGATE","cents":3000}] -> [{code, cents}]
function parseFees(raw, line, errors) {
  const s = String(raw ?? '').trim();
  if (!s || s === '[]') return [];
  if (s.startsWith('[')) {
    try {
      const a = JSON.parse(s);
      if (!Array.isArray(a) || !a.every(f => f && CODE.test(String(f.code)) && Number.isSafeInteger(f.cents) && f.cents >= 0)) throw Error();
      return a.map(f => ({ code: String(f.code), cents: f.cents }));
    } catch { errors.push(line + ': unreadable billed_accessorials JSON "' + s + '"'); return null; }
  }
  const out = [];
  for (const part of s.split(/[;|]+/).map(p => p.trim()).filter(Boolean)) {
    const m = part.match(/^([^:=]+)[:=]\s*(.+)$/);
    const code = m ? m[1].trim().toUpperCase() : '';
    const cents = m ? toCents(m[2]) : NaN;
    if (!m || !CODE.test(code) || !Number.isFinite(cents) || cents < 0) {
      errors.push(line + ': unreadable billed accessorial "' + part + '" (use CODE:amount, e.g. LIFTGATE:30.00)');
      return null;
    }
    out.push({ code, cents });
  }
  return out;
}

// "LIFTGATE; RESIDENTIAL" or JSON ["LIFTGATE"] -> [code]
function parseCodes(raw, line, errors) {
  const s = String(raw ?? '').trim();
  if (!s || s === '[]') return [];
  let list;
  if (s.startsWith('[')) {
    try { list = JSON.parse(s).map(String); } catch { errors.push(line + ': unreadable authorized_accessorials JSON "' + s + '"'); return null; }
  } else list = s.split(/[;|,]+/);
  list = list.map(c => c.trim().toUpperCase()).filter(Boolean);
  if (!list.every(c => CODE.test(c))) { errors.push(line + ': unreadable authorized_accessorials "' + s + '"'); return null; }
  return list;
}

function parseBool(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (/^(y|yes|true|1|guaranteed)$/.test(s)) return true;
  if (/^(n|no|false|0|)$/.test(s)) return false;
  return null;
}

function validDate(v) {
  const iso = toISO(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const t = Date.parse(iso);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? iso : '';
}

function positiveNumber(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const n = Number(s);
  return n > 0 ? n : NaN;
}

function parseCards(text, errors) {
  const cards = new Map();
  for (const r of parseCSV(text)) {
    const line = 'Rate cards line ' + r._line;
    const id = pick(r, 'id', 'rate_card_id', 'card_id');
    if (!id) { errors.push(line + ': missing id'); continue; }
    if (cards.has(id)) { errors.push(line + ': duplicate rate card id "' + id + '"'); continue; }
    const dim = positiveNumber(pick(r, 'dim_divisor', 'dimensional_divisor', 'dim'));
    if (!Number.isFinite(dim)) { errors.push(line + ': unreadable dim_divisor "' + pick(r, 'dim_divisor') + '"'); continue; }
    let bps;
    if (r.fuel_surcharge_bps !== undefined && r.fuel_surcharge_bps !== '') {
      bps = /^\d+$/.test(r.fuel_surcharge_bps) ? Number(r.fuel_surcharge_bps) : NaN;
    } else {
      const pct = pick(r, 'fuel_surcharge_pct', 'fuel_surcharge_percent', 'fuel_pct', 'fuel_surcharge').replace(/%$/, '');
      bps = /^\d+(\.\d+)?$/.test(pct) ? Math.round(Number(pct) * 100) : NaN;
    }
    if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) { errors.push(line + ': fuel surcharge must be a percentage from 0 to 100'); continue; }
    const sla = parseBool(pick(r, 'sla_guaranteed', 'guaranteed', 'delivery_guarantee'));
    if (sla === null) { errors.push(line + ': unreadable sla_guaranteed "' + pick(r, 'sla_guaranteed') + '" (use yes or no)'); continue; }
    const caps = parseCaps(pick(r, 'allowed_accessorials', 'accessorial_caps', 'allowed_fees'), line, errors);
    if (caps === null) continue;
    cards.set(id, {
      id,
      carrier: pick(r, 'carrier', 'carrier_name') || id,
      service: pick(r, 'service', 'service_level') || '',
      dim_divisor: dim,
      fuel_surcharge_bps: bps,
      allowed_accessorials: caps,
      sla_guaranteed: sla,
      zone_weight_cents: {}
    });
  }
  return cards;
}

function parseRates(text, cards, errors) {
  let n = 0;
  for (const r of parseCSV(text)) {
    const line = 'Rate table line ' + r._line;
    const id = pick(r, 'rate_card_id', 'card_id', 'id');
    const zone = pick(r, 'zone');
    const wRaw = pick(r, 'weight_lb', 'billable_weight_lb', 'weight', 'lb');
    const rateRaw = pick(r, 'rate', 'rate_dollars', 'amount', 'price');
    const card = cards.get(id);
    if (!card) { errors.push(line + ': rate_card_id "' + id + '" is not in the rate cards list'); continue; }
    if (!zone) { errors.push(line + ': missing zone'); continue; }
    if (!/^[1-9]\d*$/.test(wRaw)) { errors.push(line + ': weight_lb must be a whole number of pounds, got "' + wRaw + '"'); continue; }
    let cents;
    if (rateRaw !== '') cents = toCents(rateRaw);
    else if (r.rate_cents !== undefined && r.rate_cents !== '') cents = /^\d+$/.test(r.rate_cents) ? Number(r.rate_cents) : NaN;
    if (!Number.isSafeInteger(cents) || cents < 0) { errors.push(line + ': unreadable rate "' + (rateRaw || r.rate_cents || '') + '"'); continue; }
    const table = card.zone_weight_cents[zone] ?? (card.zone_weight_cents[zone] = {});
    if (Object.hasOwn(table, wRaw)) errors.push(line + ': duplicate rate for card ' + id + ', zone ' + zone + ', ' + wRaw + ' lb (last value used)');
    table[wRaw] = cents;
    n++;
  }
  return n;
}

function moneyField(r, dollarNames, centsName) {
  for (const n of dollarNames) if (r[n] !== undefined && r[n] !== '') return toCents(r[n]);
  if (r[centsName] !== undefined && r[centsName] !== '') return /^\d+$/.test(r[centsName]) ? Number(r[centsName]) : NaN;
  return NaN;
}

function parseShipments(text, cards, errors) {
  const out = [];
  const seen = new Set();
  for (const r of parseCSV(text)) {
    const line = 'Shipments line ' + r._line;
    const id = pick(r, 'id', 'shipment_id') || ('LINE-' + r._line);
    const cardId = pick(r, 'rate_card_id', 'card_id', 'rate_card');
    const tracking = pick(r, 'tracking_no', 'tracking_number', 'tracking', 'pro_number', 'pro');
    const zone = pick(r, 'zone');
    if (!cards.has(cardId)) { errors.push(line + ' (' + id + '): rate_card_id "' + cardId + '" is not in the rate cards list'); continue; }
    if (!tracking) { errors.push(line + ' (' + id + '): missing tracking_no'); continue; }
    if (!zone) { errors.push(line + ' (' + id + '): missing zone'); continue; }
    const actual = positiveNumber(pick(r, 'actual_weight_lb', 'actual_weight', 'weight_lb'));
    const L = positiveNumber(pick(r, 'length_in', 'length'));
    const W = positiveNumber(pick(r, 'width_in', 'width'));
    const H = positiveNumber(pick(r, 'height_in', 'height'));
    if (![actual, L, W, H].every(Number.isFinite)) { errors.push(line + ' (' + id + '): actual weight and length, width, height must be positive numbers'); continue; }
    const base = moneyField(r, ['billed_base', 'billed_base_amount', 'base_charge'], 'billed_base_cents');
    const fuelRaw = pick(r, 'billed_fuel', 'billed_fuel_amount', 'fuel_surcharge');
    const fuel = (fuelRaw === '' && (r.billed_fuel_cents === undefined || r.billed_fuel_cents === '')) ? 0 : moneyField(r, ['billed_fuel', 'billed_fuel_amount', 'fuel_surcharge'], 'billed_fuel_cents');
    if (!Number.isSafeInteger(base) || base < 0) { errors.push(line + ' (' + id + '): unreadable billed_base'); continue; }
    if (!Number.isSafeInteger(fuel) || fuel < 0) { errors.push(line + ' (' + id + '): unreadable billed_fuel'); continue; }
    const fees = parseFees(pick(r, 'billed_accessorials', 'accessorials', 'fees'), line + ' (' + id + ')', errors);
    const auth = parseCodes(pick(r, 'authorized_accessorials', 'authorized', 'approved_accessorials'), line + ' (' + id + ')', errors);
    if (fees === null || auth === null) continue;
    const promisedRaw = pick(r, 'promised_delivery_date', 'promised_date', 'promised');
    const actualRaw = pick(r, 'actual_delivery_date', 'delivery_date', 'delivered');
    const promised = validDate(promisedRaw), delivered = validDate(actualRaw);
    if (!promised) { errors.push(line + ' (' + id + '): unreadable promised_delivery_date "' + promisedRaw + '"'); continue; }
    if (!delivered) { errors.push(line + ' (' + id + '): unreadable actual_delivery_date "' + actualRaw + '"'); continue; }
    let sid = id;
    if (seen.has(sid)) { sid = sid + '-L' + r._line; errors.push(line + ': duplicate shipment id "' + id + '" (shown as ' + sid + ')'); }
    seen.add(sid);
    out.push({
      id: sid,
      invoice_no: pick(r, 'invoice_no', 'invoice_number', 'invoice'),
      tracking_no: tracking,
      rate_card_id: cardId,
      zone,
      actual_weight_lb: actual,
      length_in: L, width_in: W, height_in: H,
      billed_base_cents: base,
      billed_fuel_cents: fuel,
      billed_accessorials: fees,
      authorized_accessorials: auth,
      promised_delivery_date: promised,
      actual_delivery_date: delivered,
      carrier_exception_code: pick(r, 'carrier_exception_code', 'exception_code', 'exception') || null
    });
  }
  return out;
}

function evidence(row, card, firstSeen) {
  const parts = [];
  const dim = Math.ceil(row.length_in * row.width_in * row.height_in / card.dim_divisor);
  const act = Math.ceil(row.actual_weight_lb);
  for (const reason of row.reasons) {
    switch (reason) {
      case 'BASE_RATE_OVERCHARGE':
      case 'DIM_WEIGHT_OVERCHARGE':
        parts.push('Base billed ' + money(row.billed_base_cents) + ', contract ' + money(row.expected_base_cents) + ' for zone ' + row.zone + ', ' + row.billable_weight_lb + ' lb (actual ' + act + ' lb, dimensional ' + dim + ' lb)');
        break;
      case 'UNAUTHORIZED_ACCESSORIAL':
      case 'DUPLICATE_ACCESSORIAL':
      case 'ACCESSORIAL_OVERCHARGE': {
        const fees = row.billed_accessorials.map(f => f.code + ' ' + money(f.cents)).join(', ');
        parts.push('Fees billed: ' + fees + '; authorized: ' + (row.authorized_accessorials.join(', ') || 'none') + '; expected fees ' + money(row.expected_accessorials_cents));
        break;
      }
      case 'FUEL_SURCHARGE_OVERCHARGE':
        parts.push('Fuel billed ' + money(row.billed_fuel_cents) + ', contract ' + (card.fuel_surcharge_bps / 100).toFixed(2) + '% of ' + money(row.expected_base_cents + row.expected_accessorials_cents) + ' = ' + money(row.expected_fuel_cents));
        break;
      case 'DUPLICATE_TRACKING':
        parts.push('Tracking ' + row.tracking_no + ' was already billed on ' + (firstSeen.get(row.tracking_no) || 'an earlier row'));
        break;
      case 'LATE_DELIVERY_SLA_REFUND':
        parts.push('Guaranteed service delivered ' + row.actual_delivery_date + ', promised ' + row.promised_delivery_date + ', no carrier exception');
        break;
    }
  }
  return [...new Set(parts)].join('. ');
}

function pillClass(reason) {
  return reason === 'LATE_DELIVERY_SLA_REFUND' ? 'pill w' : 'pill';
}

function fail(errors) {
  $('out').innerHTML = '<div class="panel"><b class="bad">Could not run</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>';
}

function run() {
  const errors = [];
  const cards = parseCards($('cards').value, errors);
  const rateCount = parseRates($('rates').value, cards, errors);
  const shipments = parseShipments($('ships').value, cards, errors);

  const fatal = [];
  if (!cards.size) fatal.push('The rate cards list is empty. Load the sample or paste your rate cards CSV first.');
  if (!rateCount) fatal.push('The rate table is empty. Load the sample or paste your zone/weight rate table CSV first.');
  if (!shipments.length) fatal.push('No shipment rows could be read. Load the sample or paste your shipments and invoice lines CSV first.');
  if (fatal.length) { fail([...fatal, ...errors]); return; }

  let res;
  try {
    res = audit({ cards: [...cards.values()], shipments });
  } catch (e) {
    fail([e.message + '. Add that rate to the rate table, or fix the zone or weight on the shipment.', ...errors]);
    return;
  }

  const firstSeen = new Map();
  for (const s of shipments) if (!firstSeen.has(s.tracking_no)) firstSeen.set(s.tracking_no, s.id);
  const flagged = res.rows.filter(r => r.reasons.length);
  const flaggedBilled = flagged.reduce((t, r) => t + r.billed_cents, 0);
  const fullRefunds = flagged.filter(r => r.reasons.includes('DUPLICATE_TRACKING') || r.reasons.includes('LATE_DELIVERY_SLA_REFUND')).length;

  let h = '<div class="stats">' +
    '<div class="panel"><div class="note">Shipments reviewed</div><div class="big">' + res.rows.length + '</div><div class="note">' + cards.size + ' rate card' + (cards.size === 1 ? '' : 's') + '</div></div>' +
    '<div class="panel"><div class="note">Total billed</div><div class="big">' + money(res.totals.billed_cents) + '</div><div class="note">contract price ' + money(res.totals.expected_cents) + '</div></div>' +
    '<div class="panel"><div class="note">Shipments flagged</div><div class="big ' + (flagged.length ? 'bad' : 'ok') + '">' + flagged.length + '</div><div class="note">' + money(flaggedBilled) + ' billed on flagged shipments</div></div>' +
    '<div class="panel"><div class="note">Claimable overbilling and refunds</div><div class="big ' + (res.totals.claim_cents ? 'warn' : 'ok') + '">' + money(res.totals.claim_cents) + '</div><div class="note">' + (fullRefunds ? fullRefunds + ' full-bill claim' + (fullRefunds === 1 ? '' : 's') + ' (duplicate or late guaranteed)' : 'difference from contract price') + '</div></div>' +
    '</div>';

  if (errors.length) h += '<div class="panel"><b class="warn">Rows skipped or warnings</b><ul>' + errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>';

  const codes = Object.keys(REASONS).filter(c => res.counts[c]);
  if (codes.length) {
    h += '<div class="panel" style="overflow-x:auto"><b>Flags by reason</b><table><tr><th>Reason</th><th>Meaning</th><th class="num">Shipments</th></tr>' +
      codes.map(c => '<tr><td><span class="' + pillClass(c) + '">' + c + '</span></td><td>' + esc(REASONS[c]) + '</td><td class="num">' + res.counts[c] + '</td></tr>').join('') + '</table></div>';
  }

  h += '<div class="panel" style="overflow-x:auto"><div class="row"><b style="flex:1">Flagged shipments (' + flagged.length + ')</b>' +
    (flagged.length ? '<button class="btn ghost" id="expFlags">Export findings CSV</button>' : '') + '</div>';
  if (flagged.length) {
    h += '<table><tr><th>Shipment</th><th>Tracking</th><th>Carrier / service</th><th>Zone</th><th class="num">Billable lb</th><th class="num">Billed</th><th class="num">Expected</th><th class="num">Claim</th><th>Reasons</th><th>Evidence</th></tr>' +
      flagged.map(r =>
        '<tr><td>' + esc(r.id) + '<br><span class="note">' + esc(r.invoice_no) + '</span></td>' +
        '<td>' + esc(r.tracking_no) + '</td>' +
        '<td>' + esc(r.carrier) + '<br><span class="note">' + esc(r.service) + ' · ' + esc(r.rate_card_id) + '</span></td>' +
        '<td>' + esc(r.zone) + '</td>' +
        '<td class="num">' + r.billable_weight_lb + '</td>' +
        '<td class="num">' + money(r.billed_cents) + '</td>' +
        '<td class="num">' + money(r.expected_cents) + '</td>' +
        '<td class="num"><b>' + money(r.claim_cents) + '</b></td>' +
        '<td>' + r.reasons.map(c => '<span class="' + pillClass(c) + '">' + c + '</span>').join('<br>') + '</td>' +
        '<td>' + esc(evidence(r, cards.get(r.rate_card_id), firstSeen)) + '</td></tr>'
      ).join('') + '</table>';
  } else {
    h += '<p class="ok">No billing exceptions were found against the rate cards provided.</p>';
  }
  h += '</div>';

  h += '<details class="panel" style="overflow-x:auto"><summary><b>All shipments: billed vs expected (' + res.rows.length + ')</b></summary>' +
    '<table><tr><th>Shipment</th><th>Tracking</th><th>Card</th><th>Zone</th><th class="num">Billable lb</th><th class="num">Exp. base</th><th class="num">Exp. fees</th><th class="num">Exp. fuel</th><th class="num">Expected</th><th class="num">Billed</th><th class="num">Claim</th><th>Reasons</th></tr>' +
    res.rows.map(r => '<tr><td>' + esc(r.id) + '</td><td>' + esc(r.tracking_no) + '</td><td>' + esc(r.rate_card_id) + '</td><td>' + esc(r.zone) + '</td>' +
      '<td class="num">' + r.billable_weight_lb + '</td><td class="num">' + money(r.expected_base_cents) + '</td><td class="num">' + money(r.expected_accessorials_cents) + '</td><td class="num">' + money(r.expected_fuel_cents) + '</td>' +
      '<td class="num">' + money(r.expected_cents) + '</td><td class="num">' + money(r.billed_cents) + '</td><td class="num">' + money(r.claim_cents) + '</td><td>' + esc(r.reasons.join(', ')) + '</td></tr>').join('') +
    '</table></details>';

  $('out').innerHTML = h;

  $('expFlags')?.addEventListener('click', () => download('freight-invoice-findings.csv', toCSV([
    ['invoice_no', 'tracking_no', 'shipment_id', 'carrier', 'service', 'rate_card_id', 'zone', 'billable_weight_lb', 'billed', 'expected_base', 'expected_accessorials', 'expected_fuel', 'expected', 'claim', 'reasons', 'evidence'],
    ...flagged.map(r => [
      r.invoice_no, r.tracking_no, r.id, r.carrier, r.service, r.rate_card_id, r.zone, r.billable_weight_lb,
      dollars(r.billed_cents), dollars(r.expected_base_cents), dollars(r.expected_accessorials_cents), dollars(r.expected_fuel_cents),
      dollars(r.expected_cents), dollars(r.claim_cents), r.reasons.join('|'), evidence(r, cards.get(r.rate_card_id), firstSeen)
    ])
  ])));
}

async function sample() {
  const [c, r, s] = await Promise.all([SAMPLE.cards, SAMPLE.rates, SAMPLE.ships].map(f => fetch('../../samples/' + f).then(x => x.text())));
  $('cards').value = c;
  $('rates').value = r;
  $('ships').value = s;
}

$('sample').onclick = sample;
$('run').onclick = run;
wireFile($('fcards'), $('cards'));
wireFile($('frates'), $('rates'));
wireFile($('fships'), $('ships'));

const q = new URLSearchParams(location.search).get('demo');
if (q) sample().then(() => { if (q === 'run') { run(); $('out').scrollIntoView(); } });
