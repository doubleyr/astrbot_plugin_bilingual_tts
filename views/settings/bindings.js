import { esc } from './components.js';
import { impactedPlans } from './models.js';

export function impact(label, rows) {
  if (!rows.length) return '';
  const names = rows.map(({ name }) => `<span class="cut" title="${esc(name)}">${esc(name)}</span>`);
  return `<div class="rule-users"><small>${label}（${rows.length}）</small><div class="tags">${names.join('')}</div></div>`;
}

export function serviceImpact(voices, inVoice = true) {
  const note = inVoice ? '<small class="builtin-note">服务单独保存。取消声音编辑不会撤销服务修改。</small>' : '';
  return note + impact('受影响的声音', voices) + impact('受影响的方案', impactedPlans(voices));
}
