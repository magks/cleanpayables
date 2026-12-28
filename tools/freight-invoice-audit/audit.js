// Freight Invoice Audit: pure browser-side ES module port of pilot-freight-invoice-audit-01/lib/audit.js.
// Zero dependencies, zero network calls. Money is integer cents throughout.
// inspect() and audit() are line-for-line ports of the pilot; only the module syntax differs.

export const REASONS = {
  BASE_RATE_OVERCHARGE: 'Base rate above contract',
  DIM_WEIGHT_OVERCHARGE: 'Dimensional-weight overcharge',
  UNAUTHORIZED_ACCESSORIAL: 'Unauthorized accessorial fee',
  DUPLICATE_ACCESSORIAL: 'Duplicate accessorial fee',
  ACCESSORIAL_OVERCHARGE: 'Accessorial fee above contract cap',
  FUEL_SURCHARGE_OVERCHARGE: 'Fuel surcharge above contract',
  DUPLICATE_TRACKING: 'Tracking number billed more than once',
  LATE_DELIVERY_SLA_REFUND: 'Late guaranteed delivery (SLA refund)'
};

export function inspect(s, card, duplicate = false) {
  const dimensional = Math.ceil(s.length_in * s.width_in * s.height_in / card.dim_divisor)
  const actual = Math.ceil(s.actual_weight_lb)
  const weight = Math.max(actual, dimensional)
  const base = card.zone_weight_cents[s.zone]?.[weight]
  if (!Number.isSafeInteger(base)) throw Error(`No rate for ${s.id}, zone ${s.zone}, ${weight} lb`)
  const reasons = new Set(), seen = new Set()
  let access = 0, fees = 0
  if (s.billed_base_cents > base)
    reasons.add(dimensional > actual ? 'DIM_WEIGHT_OVERCHARGE' : 'BASE_RATE_OVERCHARGE')
  for (const {code, cents} of s.billed_accessorials) {
    fees += cents
    const cap = card.allowed_accessorials[code]
    if (seen.has(code)) reasons.add('DUPLICATE_ACCESSORIAL')
    else if (!Object.hasOwn(card.allowed_accessorials,code) || !s.authorized_accessorials.includes(code))
      reasons.add('UNAUTHORIZED_ACCESSORIAL')
    else {
      access += Math.min(cap, cents)
      if (cents > cap) reasons.add('ACCESSORIAL_OVERCHARGE')
    }
    seen.add(code)
  }
  const fuel = Math.round((base + access) * card.fuel_surcharge_bps / 10000)
  if (s.billed_fuel_cents > fuel) reasons.add('FUEL_SURCHARGE_OVERCHARGE')
  if (duplicate) reasons.add('DUPLICATE_TRACKING')
  const late = card.sla_guaranteed && s.actual_delivery_date > s.promised_delivery_date && !s.carrier_exception_code
  if (late) reasons.add('LATE_DELIVERY_SLA_REFUND')
  const billed = fees + s.billed_base_cents + s.billed_fuel_cents
  return {...s, carrier:card.carrier, service:card.service, billable_weight_lb:weight,
    expected_base_cents:base, expected_accessorials_cents:access, expected_fuel_cents:fuel,
    expected_cents:base + access + fuel, billed_cents:billed, reasons:[...reasons],
    claim_cents:duplicate || late ? billed : fees-access + Math.max(0,s.billed_base_cents-base) + Math.max(0,s.billed_fuel_cents-fuel)}
}

export function audit({cards, shipments}) {
  const rates = new Map(cards.map(c => [c.id,c]))
  const seen = new Set(), counts = {}
  const totals = {billed_cents:0,expected_cents:0,claim_cents:0}
  const rows = shipments.map(s => {
    const card = rates.get(s.rate_card_id)
    if (!card) throw Error('Unknown rate card')
    const row = inspect(s,card,seen.has(s.tracking_no))
    seen.add(s.tracking_no)
    for (const key of Object.keys(totals)) totals[key] += row[key]
    for (const reason of row.reasons) counts[reason] = (counts[reason] || 0) + 1
    return row
  })
  return {rows,counts,totals}
}

// Pilot CSV cell guard (formula prefix, quoting). The page export uses the shared site helper instead.
export function cell(value) {
  let str = String(value)
  if (/^\s*[=+@-]/.test(str)) str = "'" + str
  return /[",\r\n]/.test(str) ? '"' + str.replaceAll('"','""') + '"' : str
}
export function csv(rows) {
  const keys = 'invoice_no tracking_no id carrier service rate_card_id zone billable_weight_lb billed_cents expected_base_cents expected_accessorials_cents expected_fuel_cents expected_cents claim_cents reasons'.split(' ')
  return [keys.join(','), ...rows.filter(r=>r.reasons.length).map(r =>
    keys.map(k=>cell(k==='reasons'?r.reasons.join('|'):r[k])).join(','))].join('\r\n')+'\r\n'
}
