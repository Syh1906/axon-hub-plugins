import { readAllowance } from './ui/settings.js';

// 月榜按浮点数汇总。整月合计只在这里按额度精度四舍五入一次。
function costUnits(cost) {
  const negative = cost.startsWith('-');
  const [whole, fraction = ''] = (negative ? cost.slice(1) : cost).split('.');
  let units = BigInt(whole + fraction.slice(0, 8).padEnd(8, '0'));
  if (fraction[8] >= '5') units += 1n;
  return negative ? -units : units;
}

function amount(units) {
  return units === null ? null : Number(String(units) + 'e-8');
}

export function groupReport(batch) {
  const en = batch.exportLocale === 'en';
  return batch.groups.map(group => {
    let quota;
    try {
      quota = readAllowance(group.config, batch.currency, batch.month);
    } catch (error) {
      if (!['invalid', 'limit', 'negative'].includes(error.message)) throw error;
    }
    const limit = quota?.total ?? null;
    if (batch.slot === 'key-group.columns') {
      if (!quota) return { groupID: group.groupID, unavailable: true };
      return { groupID: group.groupID, values: { reimbursement: amount(limit) } };
    }
    const parsedCost = costUnits(group.cost);
    // 存在未计价请求且费用为 0 时：仅在新宿主明确传入 priced > 0 时确认零元；
    // 全无已计价账单、旧宿主未传 priced 或非法值均按未知留空，避免误显为 0 元。
    const unknownCost = Boolean(group.unpriced) && parsedCost === 0n &&
      !(typeof group.priced === 'number' && group.priced > 0);
    const usage = unknownCost ? null : parsedCost;
    const complete = usage !== null && limit !== null;
    const covered = complete ? (usage < limit ? usage : limit) : null;
    let status;
    if (!quota) status = en ? 'Invalid settings' : '配置异常';
    else if (group.unpriced) status = en ? 'Needs review' : '待核验';
    else if (limit === null) status = en ? 'Not set' : '未设置';
    else status = en ? 'Priced' : '已计价';
    return {
      groupID: group.groupID,
      values: {
        cost: amount(usage),
        allowance: amount(limit),
        covered: amount(covered),
        excess: covered === null ? null : amount(usage - covered),
        fixed: limit === null ? null : amount(quota.fixed),
        temporary: limit === null ? null : amount(quota.temporary),
        status,
      },
    };
  });
}
