import test from 'node:test';
import assert from 'node:assert/strict';
import { groupReport } from './plugin.js';
import { parseAmount, readGroup, previewGroup, reportingPeriod, previewFormatter } from './ui/settings.js';

const month = '2026-12';
const row = { status: 'ok', groupID: 5, version: '', value: null };

function adjust(original, fixed, extra, append = false, period = month) {
  const current = readGroup(original, 'USD', period);
  return previewGroup(original, 'USD', period, current,
    fixed === null ? null : parseAmount(fixed), extra === null ? null : parseAmount(extra), append);
}

function report(config, period = month, cost = '186.5', unpriced = 0, currency = 'USD') {
  const groups = [{ groupID: 5, cost, unpriced, config }];
  return groupReport({ groups, month: period, currency })[0].values;
}

test('追加生成带版本的目标总额，重复预览和回读不叠加', () => {
  const first = adjust(row, '100', '30').change;
  assert.deepEqual(report(first.value), {
    cost: 186.5, fixed: 100, temporary: 30, allowance: 130, covered: 130, excess: 56.5, status: '已计价',
  });
  const loaded = { ...first, status: 'ok', version: '2' };
  const next = adjust(loaded, null, '20', true);
  assert.deepEqual(adjust(loaded, null, '20', true), next);
  assert.equal(next.change.version, '2');
  assert.equal(next.change.groupID, 5);
  assert.equal(report(next.change.value).excess, 36.5);
  assert.equal(report(first.value).excess, 56.5);
  assert.equal(adjust(loaded, '100', '30').change, undefined);
  assert.equal(report(adjust(loaded, '120', null).change.value).allowance, 150);
  assert.equal(report(adjust(loaded, null, '0').change.value).allowance, 100);
});

test('固定额跨月延续，临时额仅当月有效，修改后保留历史及其他币种', () => {
  const value = adjust(row, '100', '30').change.value;
  const changed = adjust({ ...row, value }, '120', null, false, '2027-02').change.value;
  assert.equal(report(changed, '2026-11').allowance, null);
  assert.equal(report(changed).allowance, 130);
  assert.equal(report(changed, '2027-01').allowance, 100);
  assert.equal(report(changed, '2027-02').allowance, 120);
  assert.equal(report(changed, '2028-02').temporary, 0);
  assert.equal(report(changed, month, '1', 0, 'CNY').allowance, null);
  const temp = adjust(row, null, '20').change.value;
  assert.equal(report(temp).fixed, null);
  assert.equal(report(temp).allowance, 20);
  assert.equal(report(temp, '2027-01').status, '未设置');
  assert.equal(report(temp, '2027-01').excess, null);
});

test('未设置、明确为零、未计价、费用低于额度分别处理', () => {
  const zero = adjust(row, '0', null).change.value;
  assert.equal(report(zero).excess, 186.5);
  assert.equal(report(zero, '2027-01').allowance, 0);
  assert.equal(report(null).excess, null);
  const value = adjust(row, '200', null).change.value;
  assert.equal(report(value).excess, 0);
  assert.equal(report(value).covered, 186.5);
  const unpriced = report(value, month, '186.5', 1);
  assert.equal(unpriced.status, '待核验');
  assert.equal(unpriced.allowance, 200);
  assert.equal(unpriced.covered, null);
  assert.equal(unpriced.excess, null);
  assert.equal(report({ USD: { [month]: {} } }).status, '配置异常');
});

test('小数按十进制计算，批量选择按组保留各自的原值', () => {
  const data = ['100','120','50'].map((base, i) => adjust(row, base, i ? '0' : '30').change.value);
  assert.deepEqual(data.map(value => report(adjust({ ...row, value }, null, '20', true).change.value).allowance), [150,140,70]);
  const value = adjust(row, '0.1', '0.2').change.value;
  assert.equal(report(value, month, '0.3').excess, 0);
  assert.equal(report(value, month, '0.30000001').excess, 0.00000001);
  for (const value of ['-1', '0.000000001', '1e3', '', '1,500']) assert.throws(() => parseAmount(value));
  assert.throws(() => adjust({ ...row, status: 'missing' }, '1', null));
});

test('按报表时区取自然月，过期时间跨年及夏令时仍指向下月零点', () => {
  assert.deepEqual(reportingPeriod('2026-12-31T15:59:59.500Z', 'Asia/Shanghai'), {
    month, validUntil: '2026-12-31T16:00:00.000Z',
  });
  assert.equal(reportingPeriod('2026-12-31T16:00:00Z', 'Asia/Shanghai').month, '2027-01');
  assert.equal(reportingPeriod('2026-03-01T12:00:00Z', 'America/New_York').validUntil, '2026-04-01T04:00:00.000Z');
});

test('月度合计只在八位小数处取整，刚好用满额度时可按零筛选', () => {
  const value = adjust(row, '0.30', null).change.value;
  for (const cost of [String(0.1 + 0.2), '0.29999999999999993', '0.300000004999']) {
    const result = report(value, month, cost);
    assert.equal(result.cost, 0.3);
    assert.equal(result.covered, 0.3);
    assert.equal(result.excess, 0);
  }
  assert.equal(report(value, month, '0.300000005').excess, 0.00000001);
  assert.equal(report(value, month, '0.30000001').excess, 0.00000001);
  assert.equal(report(value, month, '0.304').excess, 0.004);
});

test('调整预览保留实际写入的小数，整额仍按站点偏好补零', () => {
  const money = previewFormatter('en-US', 'USD', 2);
  assert.equal(money(parseAmount('100')), '$100.00');
  assert.equal(money(parseAmount('0.004')), '$0.004');
  assert.equal(money(parseAmount('100.004')), '$100.004');
  assert.equal(previewFormatter('en-US', 'USD', 0)(1n), '$0.00000001');
  assert.equal(previewFormatter('en-US', 'USD', 8)(0n), '$0.00000000');
});

test('弹窗与报表只使用当月临时额，并对无效配置和合计上限作相同判断', () => {
  const previous = { USD: { '2026-11': { fixed: '10000000000', temporary: 'invalid' } } };
  assert.equal(report(previous).allowance, 100);
  assert.equal(adjust({ ...row, value: previous }, null, '1', true).total, parseAmount('101'));
  const limit = '999999999999999';
  for (const record of [{ fixed: limit, temporary: '1' }, { fixed: '0', temporary: 'invalid' }, { fixed: 'bad', temporary: '0' }]) {
    const value = { USD: { [month]: record } };
    assert.throws(() => readGroup({ ...row, value }, 'USD', month));
    const result = report(value);
    assert.equal(result.status, '配置异常');
    assert.equal(result.allowance, null);
    assert.equal(result.excess, null);
  }
  const max = adjust(row, '9999999.99999999', null).change.value;
  assert.equal(report(max).allowance, 9999999.99999999);
  assert.throws(() => adjust({ ...row, value: max }, null, '0.00000001', true), /limit/);
});

test('英文工作簿的核验状态与表头语言一致', () => {
  const config = adjust(row, '1', null).change.value;
  const groups = [config, null, config, { USD: { [month]: {} } }].map((config, i) => ({
    groupID: i + 1, cost: '2', unpriced: i === 2 ? 1 : 0, config,
  }));
  const results = groupReport({ month, currency: 'USD', exportLocale: 'en', groups });
  assert.deepEqual(results.map(item => item.values.status), ['Priced', 'Not set', 'Needs review', 'Invalid settings']);
});
