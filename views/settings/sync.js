import { controlsFor, needsTone, sameKeyTarget, serializePlan, sourceKey, uid } from './models.js';
import { state, syncState, textDrafts, viewState } from './store.js';
import { $, dialog, message } from './components.js';
import { bounded, bridge } from './bridge.js';
function payload() {
  return {
    ...state.cfg,
    enable: state.enabled,
    voice_rules: state.rules,
    plan_version: 3,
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
let confirmedPlans = new Set();
let confirmedSources = new Map();
export function copyOrigin(voice) {
  const source = voice.copy_from_id || voice.id;
  return confirmedSources.get(source) === sourceKey(voice) ? source : null;
}
export function setBaseline(saved = payload()) {
  syncState.baseline = JSON.stringify(saved);
  confirmedSources = new Map(saved.voice_presets.map(v => [v.id, sourceKey(v)]));
  confirmedPlans = new Set(saved.voice_plans.filter(p => p.enabled).map(p => p.plan_id));
}
function dirty() {
  return !!syncState.baseline && Boolean(
    textDrafts.size || syncState.deleting || syncState.saving || syncState.failed || viewState.desk?.changed ||
    snapshot() !== syncState.baseline
  );
}
function showConflict() {
  syncState.conflict = syncState.failed = true;
  syncState.confirmedEnable = null;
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
    ? '新方案自动保存为草稿。选好目标和声音后，点「启用」参与匹配。'
    : '先在声音库添加声音，再选目标、创建草稿并启用方案。';
  const box = $('#planCheck'),
    enabled = state.plans.filter((p) => p.enabled);
  const all = enabled.findIndex(
    (p) => p.sessions.includes('') && !p.users.length && !p.personas.length
  );
  const blocked = all < 0 ? 0 : enabled.length - all - 1;
  const hints = [];
  // A queued reversal can match the baseline while the previous switch is
  // still in flight. Both the page and the request must agree with the receipt.
  const changed = enabled.length !== confirmedPlans.size || enabled.some(p => !confirmedPlans.has(p.planId))
    || pending?.sent.voice_plans.some(row => row.enabled !== confirmedPlans.has(row.plan_id));
  if (changed) hints.push('方案开关显示本页选择，尚未确认保存。');
  const confirmed = !changed && !syncState.failed && !syncState.saving;
  if (confirmed && state.enabled && state.plans.length && !enabled.length)
    hints.push(state.plans.some(p => p.draft) ? '暂无启用的方案。草稿不参与匹配。' : '所有方案已停用。');
  if (confirmed && blocked)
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
  $('#masterOff').hidden = state.enabled;
  $('#masterOff span').textContent = syncState.confirmedEnable === false
    ? '全局语音已关闭'
    : '本页已选择关闭语音，尚未确认生效';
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

// Only a matching receipt can distinguish our lost reply from another edit.
// Keep it in this tab until confirmed, never replay a superseded choice.
let pending;
function isReceipt(result) {
  return result?.saved && result.revision?.body && result.revision.access &&
    typeof result.access?.enable === 'boolean';
}
async function checkSave() {
  $('#sync').textContent = '正在核对';
  const data = await bounded(bridge.apiGet('config'));
  if (!data?.revision?.body || !data.revision.access || typeof data.config?.enable !== 'boolean')
    throw Error('未能读取当前设置');
  if (data.last_save_id === pending.id)
    return { revision: data.revision, access: data.config, native_tts_enabled: data.native_tts_enabled,
      hosted_audio: data.routing?.voice_presets, tts_providers: data.tts_providers };
  const changed = data.revision.body !== syncState.revision.body ||
    data.revision.access !== syncState.revision.access ||
    data.revision.access_version !== syncState.revision.access_version;
  // The GET can overtake a write. Even an access-only conflict must settle
  // the request, or its body could still merge after this tab has paused.
  const result = await bounded(bridge.apiPost('config/save', {
    revision: syncState.revision, cancel_save_id: pending.id,
  }));
  if (result?.conflict || isReceipt(result)) return result;
  if (result?.cancelled !== pending.id) throw Error('无法确认原保存请求是否已取消');
  if (changed) return { conflict: true };
  syncState.confirmedEnable = data.config.enable;
  pending = null;
}
async function saveOrCheck(snap) {
  if (pending) return checkSave();
  const sent = JSON.parse(snap);
  const baseline = JSON.parse(syncState.baseline);
  // Turning speech off must succeed even with an invalid voice. Unrelated
  // edits remain queued and are validated separately against the new revision.
  const disable = baseline.enable && !sent.enable;
  if (sent.enable !== baseline.enable) syncState.confirmedEnable = null;
  pending = {
    id: uid(),
    sent: disable ? { ...baseline, enable: false } : sent,
    voiceSaved: disable ? null : syncState.pendingVoiceSave,
  };
  try {
    const result = await bounded(bridge.apiPost('config/save', {
      ...(disable ? { disable_only: true, enable: false } : sent),
      revision: syncState.revision, save_id: pending.id,
    }));
    if (result?.conflict || isReceipt(result)) return result;
    throw Error(result?.message || '未收到保存确认，请重试。');
  } catch (error) {
    const result = await checkSave();
    if (!result) throw error;
    return result;
  }
}

function adoptHostedAudio(sent, values) {
  const accepted = new Map((values || []).filter(v => v.tts_provider_id).map(v => [v.id, v]));
  const models = new Map(sent.provider_models.map(m => [m.id, m.model]));
  for (const v of sent.voice_presets) {
    // The source is only valid while creating a preset. A confirmed
    // copy has its own saved preferences, including on subsequent queued saves.
    if (v.copy_from_id) {
      const live = state.voices.find(x => x.id === v.id);
      if (live?.copy_from_id === v.copy_from_id) delete live.copy_from_id;
      delete v.copy_from_id;
    }
    const saved = accepted.get(v.id);
    if (!saved || saved.tts_provider_id !== v.tts_provider_id || !saved.format || !Number.isInteger(saved.sample_rate))
      continue;
    const current = state.voices.find(x => x.id === v.id);
    const audio = { format: saved.format, sample_rate: saved.sample_rate };
    if (current?.tts_provider_id === v.tts_provider_id && current.format === v.format &&
        current.sample_rate === v.sample_rate && (state.hostModels.get(v.tts_provider_id) || current.model_id) ===
        (models.get(v.tts_provider_id) || v.model_id)) Object.assign(current, audio);
    Object.assign(v, audio);
  }
}

// Called only by committed edits. An edit during a save is picked up once
// the server acknowledges the previous revision, using the latest values.
async function flushChanges() {
  if (!syncState.baseline) return;
  updateNotices();
  if (syncState.saving || syncState.failed || syncState.deleting || syncState.conflict) return;
  const snap = pending ? null : snapshot();
  if (snap === syncState.baseline) {
    syncState.pendingVoiceSave = null;
    return;
  }
  syncState.saving = true;
  const wasEnabled = pending ? pending.sent.enable : state.enabled;
  let queuedDisable = false;
  updateNotices();
  $('#sync').textContent = '保存中';
  $('#sync').dataset.state = 'saving';
  try {
    const result = await saveOrCheck(snap);
    if (!result) {
      // No change on the server. The next flush will use the latest edits.
      $('#sync').textContent = '已核对';
      $('#sync').dataset.state = 'saved';
      if (snapshot() === syncState.baseline) syncState.pendingVoiceSave = null;
      return;
    }
    const { sent, voiceSaved } = pending;
    pending = null;
    if (result.conflict || !adoptAccess(sent, result.access)) {
      showConflict();
      return;
    }
    syncState.revision = result.revision;
    syncState.confirmedEnable = result.access.enable;
    adoptHostedAudio(sent, result.hosted_audio);
    if (Array.isArray(result.tts_providers)) {
      const previous = state.providers;
      state.providers = result.tts_providers;
      viewState.desk?.refreshHost?.();
      if (viewState.refreshServices && JSON.stringify(previous) !== JSON.stringify(state.providers))
        viewState.refreshServices();
    }
    // An API key entered in this tab is only needed until the server acknowledges it.
    for (const m of sent.custom_tts_models) {
      if (!m.api_key) continue;
      const current = state.models.find((x) => x.id === m.id);
      if (
        current &&
        current.api_key === m.api_key &&
        sameKeyTarget(current, m)
      ) {
        current.api_key = '';
        current.has_api_key = true;
      }
      m.api_key = '';
      m.has_api_key = true;
    }
    setBaseline(sent);
    $('#alert').hidden = !result.native_tts_enabled;
    $('#sync').textContent = '已保存';
    $('#sync').dataset.state = 'saved';
    if (voiceSaved && syncState.pendingVoiceSave === voiceSaved) {
      syncState.pendingVoiceSave = null;
      if (viewState.page === 'studio') message('声音已保存');
    }
  } catch (e) {
    // If a regular save was definitively rejected while the user switched
    // speech off, process that independent request before retrying edits.
    queuedDisable = !pending && wasEnabled && !state.enabled && syncState.confirmedEnable === true;
    syncState.failed = true;
    $('#sync').textContent = pending ? '保存未确认' : '保存失败';
    $('#sync').dataset.state = 'error';
    $('#toast').hidden = true;
    $('#failure').hidden = false;
    $('#failure span').textContent = pending
      ? '无法确认保存结果，实际设置可能与本页不同。请重试以核对并保存最新修改。'
      : (e.message || '保存失败') + ' 修改仍保留在本页。';
    $('#failure button').textContent = '重试';
    if (!dialog.open) $('#failure').scrollIntoView({ block: 'nearest' });
  } finally {
    syncState.saving = false;
    updateNotices();
    if (queuedDisable) await retryChanges();
    else if (!syncState.failed && snapshot() !== syncState.baseline) await flushChanges();
  }
}
export { snapshot, updateNotices, flushChanges, showConflict, dirty };
