import { parseAmount, previewFormatter, previewGroup, readGroup, reportingPeriod } from './settings.js';
import { startQuick } from './quick.js';

const ui = window.axonhub;
const get = id => document.getElementById(id);
const form = get('editor');
const fixed = get('fixed');
const temporary = get('temporary');
const base = get('base');
const extra = get('extra');
const save = get('save');
const cancel = get('cancel');
const status = get('status');
cancel.onclick = () => ui.groups.close();
let zh = navigator.language.startsWith('zh');
const text = (cn, en) => zh ? cn : en;

async function start() {
  const { context, locale } = await ui.ready();
  zh = locale.startsWith('zh');
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  document.title = text('报销额度', 'Reimbursement');
  cancel.textContent = text('取消', 'Cancel');
  const { groups, currency, currencyDisplayDecimals, serverTime, timezone } = context;
  const { month, validUntil } = reportingPeriod(serverTime, timezone);
  const format = previewFormatter(zh ? 'zh-CN' : 'en-US', currency, currencyDisplayDecimals);
  const money = units => units === null ? text('未设置', 'Not set') : format(units);
  const diff = (before, after) => before === after ? money(before) : money(before) + ' → ' + money(after);
  const messages = {
    missing: text('分组已删除或不可用', 'Group unavailable'),
    conflict: text('其他人已修改，请重新预览', 'Changed since preview. Reopen to review.'),
    invalid: text('配置格式有误', 'Invalid settings'),
    unknown: text('保存结果待核对', 'Check the saved value'),
    pending: text('尚未提交', 'Not submitted'),
    failed: text('保存失败', 'Save failed'),
    amount: text('请输入非负金额，最多 8 位小数。', 'Enter a nonnegative amount with up to 8 decimal places.'),
    delta: text('请输入增减金额，最多 8 位小数。', 'Enter a signed amount with up to 8 decimal places.'),
    negative: text('本月总额不能为负，请调整或移除临时额度。', 'The monthly total cannot be negative. Adjust or remove this month’s change.'),
    limit: text('每组总额必须小于 10,000,000。', 'Each allowance must be less than 10,000,000.'),
    GROUP_PREVIEW_EXPIRED: text('月份已切换，请重新预览', 'Month changed. Reopen to review.'),
    GROUP_ACTION_CHANGED: text('插件已停用或更新', 'Plugin disabled or updated'),
    GROUP_ACCESS_UNAVAILABLE: text('无法核实分组编辑权限', 'Cannot verify group access'),
    FORBIDDEN: text('无权修改，请检查登录状态和权限', 'Sign in again or check permissions'),
  };
  if (context.presentation === 'popover') {
    return startQuick({ row: groups[0], currency, month, validUntil, text, money, messages });
  }
  document.querySelector('main').hidden = false;
  get('scope').textContent = text('已选 ' + groups.length + ' 个分组', groups.length + ' groups selected') + ' · ' + month + ' · ' + currency + ' · ' + timezone;
  const fixedTitle = text('每月固定', 'Monthly base');
  const tempTitle = text('本月临时', 'This month');
  get('fixed-label').textContent = fixedTitle;
  get('temp-label').textContent = tempTitle;
  for (const select of [fixed, temporary]) {
    select.add(new Option(text('不修改', 'Keep'), 'keep'));
    if (select === temporary) select.add(new Option(text('增减', 'Adjust'), 'add'));
    select.add(new Option(text('设为', 'Set to'), 'set'));
    select.add(new Option(text('移除', 'Remove'), 'remove'));
  }
  for (const input of [base, extra]) {
    input.setAttribute('aria-label', (input === base ? fixedTitle : tempTitle) + ' · ' + currency);
    input.placeholder = currency + ' 0.00';
  }
  get('title').textContent = text('调整预览', 'Preview');
  function headers(names) {
    get('head').replaceChildren();
    for (const value of names) {
      const cell = document.createElement('th');
      cell.textContent = value;
      get('head').append(cell);
    }
  }
  const groupTitle = text('分组', 'Group');
  headers([groupTitle, fixedTitle, tempTitle, text('调整后可报销额度', 'New allowance')]);
  const rows = groups.map(row => {
    try {
      return { ...row, current: readGroup(row, currency, month) };
    } catch (error) {
      return { ...row, issue: messages[error.message] ?? messages.invalid };
    }
  });
  let changes = [];
  let locked = false;

  function addRow(row, issue) {
    const tr = get('rows').insertRow();
    tr.insertCell().textContent = row.name || '#' + row.groupID;
    if (issue) {
      const cell = tr.insertCell();
      cell.className = 'error';
      cell.colSpan = get('head').cells.length - 1;
      cell.textContent = issue;
    }
    return tr;
  }

  function preview() {
    if (locked) return;
    base.hidden = fixed.value !== 'set';
    const append = temporary.value === 'add';
    extra.hidden = !append && temporary.value !== 'set';
    extra.inputMode = append ? 'text' : 'decimal';
    let nextFixed = fixed.value === 'remove' ? null : undefined;
    let nextTemp = temporary.value === 'remove' ? 0n : undefined;
    let problem = '';
    try {
      if (!base.hidden) nextFixed = parseAmount(base.value);
      if (!extra.hidden) nextTemp = parseAmount(extra.value, append);
    } catch (error) {
      problem = messages[error.message];
    }
    const hint = get('hint');
    hint.textContent = append
      ? text('正数增加，负数减少。每组在原有额度上调整，仅本月有效。', 'Positive adds, negative subtracts. Applies to each group this month only.')
      : text('固定额从本月起生效。两项均移除后恢复为未设置。', 'The base takes effect this month. Remove both to return to Not set.');
    get('rows').replaceChildren();
    changes = [];
    let rowProblem = '';
    for (const row of rows) {
      if (row.issue) {
        addRow(row, row.issue);
        continue;
      }
      const current = row.current;
      let next;
      try {
        next = previewGroup(row, currency, month, current, nextFixed, nextTemp, append);
      } catch (error) {
        rowProblem = messages[error.message];
        addRow(row, messages[error.message]);
        continue;
      }
      const tr = addRow(row);
      tr.insertCell().textContent = diff(current.fixed, next.fixed);
      tr.insertCell().textContent = diff(current.temporary, next.temporary);
      tr.insertCell().textContent = problem ? '—' : money(next.total);
      if (next.change) changes.push(next.change);
    }
    status.textContent = problem || rowProblem;
    save.disabled = !!status.textContent || changes.length === 0;
    const count = save.disabled ? 0 : changes.length;
    save.textContent = text('保存 ' + count + ' 个分组', 'Save ' + count + (count === 1 ? ' group' : ' groups'));
  }

  form.oninput = preview;
  form.onsubmit = async event => {
    event.preventDefault();
    if (locked || save.disabled) return;
    locked = true;
    for (const control of [fixed, temporary, base, extra, cancel, save]) control.disabled = true;
    save.textContent = text('正在保存…', 'Saving…');
    let result;
    try {
      result = await ui.groups.save(changes, validUntil);
    } catch {
      result = changes.map(change => ({ groupID: change.groupID, status: 'unknown' }));
    }
    const byId = new Map(result.map(row => [row.groupID, row]));
    const unresolved = [];
    let completed = 0;
    for (const row of rows) {
      if (row.issue) unresolved.push([row, row.issue]);
      const response = byId.get(row.groupID);
      if (!response) continue;
      if (response.status === 'saved' || response.status === 'unchanged') completed++;
      else unresolved.push([row, messages[response.error] ?? messages[response.status] ?? messages.failed]);
    }
    if (!unresolved.length) return ui.groups.close();
    form.hidden = save.hidden = true;
    get('title').textContent = text('保存结果', 'Results');
    headers([groupTitle, text('原因', 'Reason')]);
    get('rows').replaceChildren();
    for (const [row, issue] of unresolved) addRow(row, issue);
    status.textContent = text(
      '已保存 ' + completed + ' 组，' + unresolved.length + ' 组待处理。请关闭后重新核对，避免重复调整。',
      completed + ' saved, ' + unresolved.length + ' unresolved. Reopen to verify before adjusting again.'
    );
    cancel.disabled = false;
    cancel.textContent = text('关闭', 'Close');
  };
  form.hidden = false;
  preview();
}

start().catch(() => {
  form.hidden = get('quick').hidden = save.hidden = true;
  cancel.textContent = text('关闭', 'Close');
  status.textContent = text('无法读取分组或报表时间，请关闭后重试。', 'Could not load the groups or reporting period. Close and reopen this dialog.');
});
