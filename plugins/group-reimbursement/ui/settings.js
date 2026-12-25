// 以宿主时间为准，用报表时区找出下月的第一个有效时刻，兼容夏令时。
export function reportingPeriod(serverTime, timezone) {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit' });
  function monthAt(time) {
    const parts = formatter.formatToParts(time);
    return parts.find(p => p.type === 'year').value + '-' + parts.find(p => p.type === 'month').value;
  }
  let start = Date.parse(serverTime);
  const month = monthAt(start);
  let end = start + 32 * 86400000;
  while (end - start > 1) {
    const middle = Math.floor((start + end) / 2);
    if (monthAt(middle) === month) start = middle;
    else end = middle;
  }
  return { month, validUntil: new Date(end).toISOString() };
}

const maxUnits = 999999999999999n;

export function parseAmount(value, signed = false) {
  const text = value.trim();
  const magnitude = signed ? text.replace(/^[+-]/, '') : text;
  if (!/^\d+(?:\.\d{1,8})?$/.test(magnitude)) throw new Error(signed ? 'delta' : 'amount');
  const [whole, fraction = ''] = magnitude.split('.');
  const units = BigInt(whole + fraction.padEnd(8, '0'));
  if (units > maxUnits) throw new Error('limit');
  return text.startsWith('-') ? -units : units;
}

export function inputAmount(units) {
  if (units === null) return '';
  const digits = units.toString().padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return digits.slice(0, -8) + (fraction ? '.' + fraction : '');
}

export function previewFormatter(locale, currency, decimals) {
  const format = new Intl.NumberFormat(locale, {
    style: 'currency', currency, minimumFractionDigits: decimals ?? 2, maximumFractionDigits: 8,
  });
  return units => format.format(Number(units) / 1e8);
}

function readUnits(text, signed = false) {
  if (typeof text !== 'string' || !(signed ? /^-?\d{1,15}$/ : /^\d{1,15}$/).test(text)) throw new Error('invalid');
  return BigInt(text);
}

function allowance(fixed, temporary) {
  const total = (fixed ?? 0n) + temporary;
  if (total < 0n) throw new Error('negative');
  if (total > maxUnits) throw new Error('limit');
  return { fixed, temporary, total: fixed === null && temporary === 0n ? null : total };
}

export function readAllowance(config, currency, month) {
  if (config == null) return allowance(null, 0n);
  if (typeof config !== 'object' || Array.isArray(config)) throw new Error('invalid');
  const history = config[currency];
  if (history === undefined) return allowance(null, 0n);
  if (!history || typeof history !== 'object' || Array.isArray(history)) {
    throw new Error('invalid');
  }
  let key = '';
  for (const period of Object.keys(history)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('invalid');
    if (period <= month && period > key) key = period;
  }
  if (!key) return allowance(null, 0n);
  const record = history[key];
  if (!record || typeof record !== 'object') throw new Error('invalid');
  // 只沿用最近一次设置的固定额。过期的临时额不参与本月计算。
  return allowance(record.fixed === null ? null : readUnits(record.fixed), key === month ? readUnits(record.temporary, true) : 0n);
}

export function readGroup(row, currency, month) {
  if (row.status !== 'ok') throw new Error(row.status);
  return readAllowance(row.value, currency, month);
}

export function previewGroup(row, currency, month, current, fixed, temporary, append) {
  const next = allowance(
    fixed === undefined ? current.fixed : fixed,
    temporary === undefined ? current.temporary : append ? current.temporary + temporary : temporary,
  );
  if (next.fixed === current.fixed && next.temporary === current.temporary) return next;
  const record = { fixed: next.fixed?.toString() ?? null, temporary: next.temporary.toString() };
  const value = { ...row.value, [currency]: { ...row.value?.[currency], [month]: record } };
  return { ...next, change: { groupID: row.groupID, version: row.version, value } };
}
