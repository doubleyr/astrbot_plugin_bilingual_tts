import { esc, numbered } from './components.js';
import { impactedPlans, uid } from './models.js';

function impact(label, rows) {
  if (!rows.length) return '';
  const names = rows.map(({ name }) => `<span class="cut" title="${esc(name)}">${esc(name)}</span>`);
  return `<div class="rule-users"><small>${label}（${rows.length}）</small><div class="tags">${names.join('')}</div></div>`;
}

export function serviceImpact(voices, inVoice = true) {
  const note = inVoice ? '<small class="builtin-note">服务单独保存。取消声音编辑不会撤销服务修改。</small>' : '';
  return note + impact('受影响的声音', voices) + impact('受影响的方案', impactedPlans(voices));
}

// A plan owns a resource only when it is its sole user. Count drafts and
// disabled plans too. The default rule also belongs to future plans.
export function editScope(plan, original, users, { kind, rows, isDefault = false }) {
  const local = !!plan && !!original;
  const fork = local && (isDefault || users.length !== 1 || users[0] !== plan);
  const note = local
    ? `<small class="builtin-note">修改只对当前方案「${esc(plan.name)}」生效。${fork ? `保存时会另存一份，原${kind}保持不变。` : ''}</small>`
    : impact(`保存${kind}后同步更新以下方案`, users);
  return {
    fork,
    note,
    // Allocate an identity once, at commit time. Retries reuse the same record.
    identity(name) {
      if (!fork) return { id: original?.id || uid(), name };
      const title = name === original.name ? numbered(plan.name.slice(0, 235) + ' · ' + kind, rows) : name;
      return { id: uid(), name: title };
    },
  };
}
