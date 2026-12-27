import { controlsFor, needsTone, serializePlan } from './models.js';
import { state, syncState, textDrafts, viewState } from './store.js';
import { $, dialog, message } from './components.js';
import { bounded, bridge } from './bridge.js';
function payload() {
  return {
    ...state.cfg,
    enable: state.enabled,
    voice_rules: state.rules,
    expression_version: 2,
    persona_config_version: 3,
    persona_voices: [],
    custom_tts_models: state.models,
    provider_models: Array.from(state.hostModels, ([id, model]) => ({ id, model })),
    voice_presets: state.voices.map(({ model, ...v }) => {
      if (state.hostModels.has(v.tts_provider_id)) delete v.model_id;
      return v;
    }),
    voice_plans: state.plans.map(serializePlan),
  };
}
function snapshot() {
  return JSON.stringify(payload());
}
function dirty() {
  return !!syncState.baseline && Boolean(
    textDrafts.size || syncState.deleting || syncState.saving || viewState.desk?.changed ||
    snapshot() !== syncState.baseline
  );
}
function showConflict() {
  syncState.conflict = syncState.failed = true;
  $('#toast').hidden = true;
  $('#sync').textContent = '保存暂停';
  $('#sync').dataset.state = 'error';
  $('#failure').hidden = false;
  $('#failure span').textContent = '设置已在别处更新，自动保存已暂停（本页改动仍保留）。';
  $('#failure button').textContent = '查看处理方式';
  if (!dialog.open) $('#failure').scrollIntoView({ block: 'nearest' });
}
export function updateFirstPlan() {
  const quick = $('#firstPlan');
  if (quick)
    quick.hidden = !!(
      state.plans.length ||
      viewState.studioAdding ||
      !state.voices.length ||
      viewState.desk?.changed ||
      syncState.failed ||
      syncState.saving ||
      !controlsFor(state.voices[state.test.voice]) ||
      needsTone(state.voices[state.test.voice])
    );
}
function updateNotices() {
  updateFirstPlan();
  $('#empty [data-a=startVoice]').hidden = !!state.voices.length;
  $('#empty p').textContent = state.voices.length
    ? '点「新建方案」选好目标并绑定声音即可生效，修改自动保存。'
    : '点「新建方案」选好目标，再在方案内添加声音即可生效，其余默认已是推荐配置。';
  const box = $('#planCheck'),
    enabled = state.plans.filter((p) => p.enabled);
  const all = enabled.findIndex(
    (p) => p.sessions.includes('') && !p.users.length && !p.personas.length
  );
  const blocked = all < 0 ? 0 : enabled.length - all - 1;
  const hints = [];
  if (!state.enabled) hints.push('语音总开关已关闭，当前只发文字。');
  else if (state.plans.length && !enabled.length) hints.push('所有方案已停用。');
  if (blocked)
    hints.push(
      '「' +
        enabled[all].name +
        '」匹配全部会话，后面 ' +
        blocked +
        ' 个已启用方案不会生效。'
    );
  const content = hints.join(' ');
  if (box.textContent !== content) box.textContent = content;
  box.hidden = !content;
  if ($('#masterOff')) $('#masterOff').hidden = state.enabled;
}
function adoptAccess(sent, access) {
  if (sent.enable === access.enable) return true;
  if (state.enabled !== sent.enable) return false;
  state.enabled = sent.enable = access.enable;
  $('#top [data-a=master]').setAttribute('aria-checked', String(state.enabled));
  if ($('#masterOff')) $('#masterOff').hidden = state.enabled;
  message('已保留其他管理员更新的语音开关');
  return true;
}
export function retryChanges() {
  if (syncState.conflict) return;
  syncState.failed = false;
  $('#failure').hidden = true;
  $('#sync').textContent = '';
  $('#sync').dataset.state = '';
  return flushChanges();
}

// Called only by committed edits. An edit during a save is picked up once
// the server acknowledges the previous revision, using the latest values.
async function flushChanges() {
  if (!syncState.baseline) return;
  updateNotices();
  if (syncState.saving || syncState.failed || syncState.deleting || syncState.conflict) return;
  const snap = snapshot(), voiceSaved = syncState.pendingVoiceSave;
  if (snap === syncState.baseline) {
    syncState.pendingVoiceSave = null;
    return;
  }
  syncState.saving = true;
  updateFirstPlan();
  $('#sync').textContent = '保存中';
  $('#sync').dataset.state = 'saving';
  try {
    const sent = JSON.parse(snap);
    const result = await bounded(
      bridge.apiPost('config/save', { ...sent, revision: syncState.revision })
    );
    if (result?.conflict) {
      showConflict();
      return;
    }
    if (!result?.saved || !result.revision || !result.access)
      throw Error(result?.message || '未收到保存确认，请重试。');
    if (!adoptAccess(sent, result.access)) {
      showConflict();
      return;
    }
    syncState.revision = result.revision;
    // An API key entered in this tab is only needed until the server acknowledges it.
    for (const m of sent.custom_tts_models) {
      if (!m.api_key) continue;
      const current = state.models.find((x) => x.id === m.id);
      if (
        current &&
        current.api_key === m.api_key &&
        current.base_url === m.base_url &&
        current.protocol === m.protocol
      ) {
        current.api_key = '';
        current.has_api_key = true;
      }
      m.api_key = '';
      m.has_api_key = true;
    }
    syncState.baseline = JSON.stringify(sent);
    $('#alert').hidden = !result.native_tts_enabled;
    $('#sync').textContent = '已保存';
    $('#sync').dataset.state = 'saved';
    if (voiceSaved && syncState.pendingVoiceSave === voiceSaved) {
      syncState.pendingVoiceSave = null;
      if (viewState.page === 'studio') message('声音已保存');
    }
  } catch (e) {
    syncState.failed = true;
    $('#sync').textContent = '保存失败';
    $('#sync').dataset.state = 'error';
    $('#toast').hidden = true;
    $('#failure').hidden = false;
    $('#failure span').textContent = (e.message || '保存失败') + ' 修改仍保留在本页。';
    $('#failure button').textContent = '重试';
    if (!dialog.open) $('#failure').scrollIntoView({ block: 'nearest' });
  } finally {
    syncState.saving = false;
    updateNotices();
    if (!syncState.failed && snapshot() !== syncState.baseline) flushChanges();
  }
}
export { snapshot, updateNotices, flushChanges, showConflict, dirty };
