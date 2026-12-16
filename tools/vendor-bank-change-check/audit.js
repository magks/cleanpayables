// Ported from the factory pilot vendor-bank-change-check (lib/audit.js), unchanged rule logic.
export const RULES = {
  R1: 'No phone-on-file verification before the next payment',
  R2: 'Verifier is the same user as the changer',
  R3: 'Request email domain differs from the vendor email domain',
  R4: 'Payment inside the cooling-off window',
  R5: 'New account number shared by multiple vendors',
};

export const bankFields = ['account', 'routing'];

export function coolingEnd(timestamp, days) {
  const end = new Date(timestamp);
  while (days > 0) {
    end.setUTCDate(end.getUTCDate() + 1);
    if (end.getUTCDay() !== 0 && end.getUTCDay() !== 6) days--;
  }
  return end.getTime();
}

const domain = email => email.toLowerCase().split('@')[1];
const order = { changes: 0, verifications: 1, payments: 2 };

export function audit(data) {
  const exceptions = new Map();
  const risks = [];
  const vendors = new Map(data.vendors.map(vendor => [vendor.id, {
    ...vendor, active: new Map(), baseline: { account: vendor.account, routing: vendor.routing },
  }]));
  const history = Object.keys(order).flatMap(type => data[type].map(row => ({ ...row, type })))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || order[a.type] - order[b.type]);
  const initialized = new Map();
  for (const row of history) {
    if (row.type !== 'changes' || !bankFields.includes(row.field)) continue;
    const key = row.vendor + '/' + row.field;
    if (initialized.has(key)) continue;
    const vendor = vendors.get(row.vendor);
    vendor.baseline[row.field] = row.old_value;
    vendor[row.field] = row.old_value;
    initialized.set(key, true);
  }

  function flag(state, rule, evidence) {
    state.rules.add(rule);
    if (data.settings.disabled_rules.includes(rule)) return;
    const change = state.change;
    exceptions.set(change.id + '/' + rule, {
      change_id: change.id, vendor: change.vendor, timestamp: change.timestamp, rule, evidence,
    });
  }

  function shared(account) {
    const owners = [...vendors.values()].filter(vendor => vendor.account === account);
    if (owners.length < 2) return;
    const ids = owners.map(vendor => vendor.id).sort();
    if (data.allowlist.some(entry => entry.account === account && ids.every(id => entry.vendors.includes(id)))) return;
    for (const vendor of owners) {
      const state = vendor.active.get('account');
      if (state && !state.rules.has('R5')) flag(state, 'R5', account + ' is active for ' + ids.join(', '));
    }
  }

  for (const row of history) {
    const vendor = vendors.get(row.vendor);
    if (row.type === 'changes' && bankFields.includes(row.field) && row.old_value !== row.new_value) {
      const state = { change: row, rules: new Set(), verifiedAt: null, phoneAt: null, firstPayment: true };
      vendor[row.field] = row.new_value;
      vendor.active.set(row.field, state);
      if (domain(row.request_email) !== domain(vendor.email)) {
        flag(state, 'R3', domain(row.request_email) + ' differs from ' + domain(vendor.email));
      }
      if (row.field === 'account') shared(row.new_value);
    }
    if (row.type === 'verifications' && row.method === 'callback' && row.phone_on_file === 'y') {
      for (const state of vendor.active.values()) {
        if (state.change.timestamp >= row.timestamp) continue;
        state.phoneAt ??= row.timestamp;
        if (state.change.changed_by.toLowerCase() === row.verified_by.toLowerCase()) {
          if (!state.rules.has('R2')) flag(state, 'R2', row.verified_by + ' logged callback ' + row.id);
        } else {
          state.verifiedAt ??= row.timestamp;
        }
      }
    }
    if (row.type !== 'payments') continue;
    const currentDestination = row.account === vendor.account;
    const states = [...vendor.active.values()];
    for (const state of states) {
      if (state.firstPayment) {
        if (!state.phoneAt || state.phoneAt >= row.timestamp) flag(state, 'R1', 'No eligible callback before payment ' + row.id);
        state.firstPayment = false;
      }
      if (!state.rules.has('R4') && Date.parse(row.timestamp) < coolingEnd(state.change.timestamp, data.settings.cooling_days)) {
        flag(state, 'R4', 'Payment ' + row.id + ' precedes ' +
          new Date(coolingEnd(state.change.timestamp, data.settings.cooling_days)).toISOString());
      }
    }
    const unverified = currentDestination ? states.filter(state => !state.verifiedAt || state.verifiedAt >= row.timestamp) : [];
    if (unverified.length || (!currentDestination && row.account !== vendor.baseline.account)) {
      const rules = new Set(unverified.flatMap(state => [...state.rules]));
      if (!rules.size) rules.add('R1');
      risks.push({
        payment_id: row.id, vendor: row.vendor, timestamp: row.timestamp, cents: row.cents, account: row.account,
        rules: [...rules].sort().join(', '),
        evidence: unverified.length ? 'No independent callback before release for ' +
          unverified.map(state => state.change.id).join(', ') : 'Destination lacks an active verification record',
      });
    }
  }
  return { exceptions: [...exceptions.values()], risks, totalCents: risks.reduce((total, row) => total + row.cents, 0) };
}
