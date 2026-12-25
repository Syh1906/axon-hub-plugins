import { inputAmount, parseAmount, previewGroup, readGroup } from './settings.js';

export function startQuick({ row, currency, month, validUntil, text, money, messages }) {
  const get = id => document.getElementById(id);
  const form = get('quick');
  const fixed = get('set-fixed');
  const adjust = get('adjust');
  const amount = get('amount');
  const preview = get('preview');
  const remove = get('remove');
  const save = get('save');
  const cancel = get('cancel');
  const status = get('status');
  const current = readGroup(row, currency, month);
  const groups = window.axonhub.groups;
  let delta = false;
  let removing = false;
  let locked = false;
  let change;

  document.body.classList.add('compact');
  get('quick-title').textContent = document.title;
  get('group').textContent = row.name + ' · ' + month;
  fixed.textContent = text('设置固定额度', 'Set monthly base');
  adjust.textContent = text('提高本月额度', 'Boost this month');
  save.setAttribute('form', 'quick');
  save.textContent = text('保存', 'Save');

  function line(label, before, after) {
    const p = document.createElement('div');
    p.append(label + '  ');
    if (before !== after) p.append(money(before) + ' → ');
    const strong = document.createElement('strong');
    strong.textContent = money(after);
    p.append(strong);
    preview.append(p);
  }

  function update() {
    change = undefined;
    save.disabled = true;
    status.textContent = '';
    preview.replaceChildren();
    amount.setAttribute('aria-invalid', 'false');
    amount.disabled = removing;
    remove.textContent = removing ? text('撤销移除', 'Undo removal')
      : delta ? text('移除临时额度', 'Remove adjustment') : text('移除固定额度', 'Remove base');
    const empty = !removing && !amount.value.trim();
    try {
      const value = removing ? (delta ? 0n : null) : empty ? undefined : parseAmount(amount.value, delta);
      const next = previewGroup(row, currency, month, current,
        delta ? undefined : value, delta ? value : undefined, delta && !removing);
      if (delta) line(text('本月临时', 'Adjustment'), current.temporary, next.temporary);
      line(text('本月可报销', 'This month'), current.total, next.total);
      if (!delta) line(text('下月起', 'Next month'), next.fixed, next.fixed);
      const note = document.createElement('small');
      note.textContent = delta
        ? text('下月恢复为固定额度 ', 'Next month’s base: ') + money(next.fixed)
        : text('本月临时额度 ', 'This month’s adjustment ') + money(next.temporary) + text(' 保持不变', ' stays unchanged');
      preview.append(note);
      change = next.change;
      save.disabled = !change;
    } catch (error) {
      amount.setAttribute('aria-invalid', 'true');
      status.textContent = messages[error.message] ?? messages.invalid;
    }
  }

  function selectMode(isDelta) {
    delta = isDelta;
    removing = false;
    fixed.setAttribute('aria-pressed', String(!delta));
    adjust.setAttribute('aria-pressed', String(delta));
    get('amount-label').textContent = delta ? text('本次调整金额', 'Adjustment amount') : text('每月固定金额', 'Monthly amount');
    get('sign').textContent = delta ? text('正数增加，负数减少，仅本月有效', 'Positive adds, negative subtracts. This month only.') : '';
    amount.inputMode = delta ? 'text' : 'decimal';
    amount.placeholder = currency + ' 0.00';
    amount.value = delta ? '' : inputAmount(current.fixed);
    remove.disabled = delta ? current.temporary === 0n : current.fixed === null;
    update();
    amount.focus();
    amount.select();
  }

  fixed.onclick = () => { if (delta) selectMode(false); };
  adjust.onclick = () => { if (!delta) selectMode(true); };
  remove.onclick = () => { removing = !removing; update(); };
  amount.oninput = update;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !cancel.disabled) groups.close();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (locked || !change) return;
    locked = true;
    for (const control of [fixed, adjust, amount, remove, save, cancel]) control.disabled = true;
    save.textContent = text('正在保存…', 'Saving…');
    let result;
    try {
      [result] = await groups.save([change], validUntil);
    } catch {
      result = { status: 'unknown' };
    }
    if (result?.status === 'saved' || result?.status === 'unchanged') return groups.close();
    status.textContent = messages[result?.error] ?? messages[result?.status] ?? messages.unknown;
    cancel.disabled = false;
    cancel.textContent = text('关闭', 'Close');
    save.hidden = true;
  };
  form.hidden = false;
  selectMode(false);
}
