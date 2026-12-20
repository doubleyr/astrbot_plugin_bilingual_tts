import { controlsFor, missingFields, needsTone, outputs, ruleFor } from './models.js';
import { state, syncState, targetIndex, textDrafts, viewState } from './store.js';
import { renderGeneral, settingsChanged, settingsSnapshot, updateSettings } from './access.js';
import { $, dialog, message } from './components.js';
import { bounded, bridge } from './bridge.js';
function payload() {
  return {
    ...state.cfg,
    enable: state.enabled,
    enable_whitelist: state.white,
    enable_blacklist: state.black,
    voice_rules: state.rules,
    advanced: { ...state.cfg.advanced, auto_clean_cache: state.clean },
    persona_config_version: 3,
    persona_voices: [],
    custom_tts_models: state.models,
    provider_models: Array.from(state.hostModels, ([id, model]) => ({ id, model })),
    voice_presets: state.voices.map(({ model, ...v }) => {
      if (state.hostModels.has(v.tts_provider_id)) delete v.model_id;
      return v;
    }),
    voice_plans: state.plans.map((p) => ({
      name: p.name,
      rule_id: ruleFor(p)?.id || '',
      enabled: p.enabled,
      muted: p.muted,
      preset_id: state.voices[p.voice]?.id || '',
      personas: p.targets.filter((i) => i < targetIndex.people).map((i) => targetIndex.keys[i]),
      sessions: p.targets.filter((i) => i > targetIndex.people).map((i) => targetIndex.keys[i]),
      all_sessions: p.targets.includes(targetIndex.people),
      settings: {
        ...p.settings,
        voice_language: p.lang,
        output_mode: outputs[p.out],
        enable_smart_judge: p.smart,
        enable_advanced_tts: p.advanced,
        single_round_tool: true,
        speak_tendency: p.tendency,
        speak_probability: p.prob,
        advanced: { ...p.settings.advanced, max_voice_length: p.limit, group_cooldown: p.cooldown },
      },
    })),
  };
}
function snapshot(settings = syncState.savedSettings) {
  return JSON.stringify({ ...payload(), ...settings });
}
function dirty() {
  return (
    !!syncState.baseline &&
    (textDrafts.size ||
      syncState.deleting ||
      syncState.saving ||
      syncState.requestedSettings ||
      viewState.toneVisit?.changed ||
      viewState.desk?.changed ||
      settingsChanged() ||
      snapshot() !== syncState.baseline)
  );
}
function saveSettings() {
  if (!settingsChanged() || syncState.savingSettings || syncState.requestedSettings || syncState.conflict)
    return;
  syncState.failed = false;
  $('#failure').hidden = true;
  syncState.requestedSettings = settingsSnapshot();
  flushChanges();
}
// AstrBot accepts one config document. Serialize writes and exclude unconfirmed
// Settings edits even if the user changes tabs while a request is in flight.
function showConflict() {
  syncState.conflict = syncState.failed = true;
  $('#toast').hidden = true;
  $('#sync').textContent = '保存暂停';
  $('#sync').dataset.state = 'error';
  $('#failure').hidden = false;
  $('#failure span').textContent = '设置已在其他地方更改。本页修改仍保留，自动保存已暂停，未覆盖新设置。';
  $('#failure button').textContent = '查看处理方式';
  if (!dialog.open) $('#failure').scrollIntoView({ block: 'nearest' });
  updateSettings();
}
function updateNotices() {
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
  $('#empty [data-a=startVoice]').hidden = !!state.voices.length;
  $('#empty p').textContent = state.voices.length
    ? '已保存声音。新建方案后选择人格或会话，再指定要使用的声音。'
    : '先在声音库接入供应商并保存声音，再选择使用它的人格或会话。';
  const note = $('#migration'),
    legacy = !!(syncState.legacyLists.black || syncState.legacyLists.white);
  note.hidden = !legacy;
  if (legacy && syncState.reviewLists)
    note.textContent = '已核对旧名单。点击「保存设置」后切换到 QQ 用户名单，保存前可以撤销。';
  else if (legacy)
    note.innerHTML =
      '<div><b>旧会话名单待确认</b><p>检测到旧黑名单 ' +
      syncState.legacyLists.black +
      ' 项、旧白名单 ' +
      syncState.legacyLists.white +
      ' 项。启用黑名单时仍拦截旧会话。白名单按用户 QQ 号判断，开启后空名单会让所有人只收到文字。</p></div>' +
      (viewState.page === 'general'
        ? '<button class="btn" data-a="reviewLists">核对并切换</button>'
        : '<a class="btn" href="#/general">前往设置</a>');
  const box = $('#planCheck'),
    enabled = state.plans.filter((p) => p.enabled);
  const all = enabled.findIndex((p) => p.targets.includes(targetIndex.people));
  const blocked = all < 0 ? 0 : enabled.length - all - 1;
  const incomplete = enabled.filter((p) => missingFields(p).length);
  const hints = [];
  if (!state.enabled) hints.push('语音总开关已关闭，当前只发文字。仍可在声音库试听。');
  else if (state.plans.length && !enabled.length) hints.push('所有方案都已停用。开启一个方案后即可使用。');
  if (blocked)
    hints.push(
      '「' +
        enabled[all].name +
        '」匹配全部会话，后面 ' +
        blocked +
        ' 个已启用方案不会生效。建议将它移到最后。'
    );
  if (incomplete.length)
    hints.push(
      '「' + incomplete[0].name + '」缺少' + missingFields(incomplete[0]).join('、') + '，暂不发声。'
    );
  if (state.white && !state.cfg.whitelist_users.length && !settingsChanged())
    hints.push('白名单已开启且为空，所有用户只收文字。');
  const content = hints.join(' ');
  if (box.textContent !== content) box.textContent = content;
  box.hidden = !content;
}
function adoptAccess(sent, access) {
  // Only update controls that were left untouched while this request was in flight.
  let changed = false;
  for (const key of [
    'enable',
    'enable_whitelist',
    'enable_blacklist',
    'whitelist_users',
    'blacklist_users',
  ]) {
    if (JSON.stringify(sent[key]) === JSON.stringify(access[key])) continue;
    const prop = { enable: 'enabled', enable_whitelist: 'white', enable_blacklist: 'black' }[key];
    const target = prop ? state : state.cfg,
      k = prop || key;
    if (JSON.stringify(target[k]) !== JSON.stringify(sent[key])) return false;
    if (syncState.requestedSettings && key in syncState.requestedSettings) {
      if (JSON.stringify(syncState.requestedSettings[key]) !== JSON.stringify(sent[key])) return false;
      syncState.requestedSettings[key] = access[key];
    }
    target[k] = access[key];
    sent[key] = access[key];
    changed = true;
  }
  if (changed) {
    $('#top [data-a=master]').setAttribute('aria-checked', String(state.enabled));
    message('已保留其他管理员更新的名单或语音开关');
  }
  return true;
}
async function flushChanges() {
  if (!syncState.baseline) return;
  updateSettings();
  updateNotices();
  if (syncState.saving || syncState.failed || syncState.deleting || syncState.conflict) return;
  const settings = syncState.requestedSettings || syncState.savedSettings;
  const snap = snapshot(settings),
    voiceSaved = syncState.pendingVoiceSave;
  if (snap === syncState.baseline && !syncState.requestedSettings) {
    syncState.pendingVoiceSave = null;
    return;
  }
  syncState.savingSettings = !!syncState.requestedSettings;
  const reviewing = syncState.savingSettings && syncState.reviewLists;
  syncState.requestedSettings = null;
  syncState.saving = true;
  updateSettings();
  $('#sync').textContent = '正在保存…';
  $('#sync').dataset.state = 'saving';
  try {
    const sent = JSON.parse(snap);
    const result = await bounded(
      bridge.apiPost('config/save', { ...sent, revision: syncState.revision, review_lists: reviewing })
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
    const previousAccess = syncState.revision.access;
    syncState.revision = result.revision;
    syncState.legacyLists = result.legacy_lists || {};
    if (reviewing) syncState.reviewLists = false;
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
    syncState.savedSettings = { ...settings };
    for (const k of ['enable_whitelist', 'enable_blacklist', 'whitelist_users', 'blacklist_users'])
      syncState.savedSettings[k] = sent[k];
    syncState.baseline = JSON.stringify(sent);
    if (syncState.savingSettings || result.revision.access !== previousAccess) renderGeneral();
    updateNotices();
    $('#alert').hidden = !result.native_tts_enabled;
    $('#sync').textContent = '已保存';
    $('#sync').dataset.state = 'saved';
    if (syncState.savingSettings) message('设置已保存');
    if (voiceSaved && syncState.pendingVoiceSave === voiceSaved) {
      syncState.pendingVoiceSave = null;
      if (viewState.page === 'studio') message('声音已保存');
    }
  } catch (e) {
    syncState.failed = true;
    syncState.retrySettings = syncState.savingSettings ? settings : syncState.requestedSettings;
    syncState.requestedSettings = null;
    $('#sync').textContent = '保存失败';
    $('#sync').dataset.state = 'error';
    $('#toast').hidden = true;
    $('#failure').hidden = false;
    $('#failure span').textContent = (e.message || '保存失败') + ' 修改仍保留在本页。';
    $('#failure button').textContent = '重试';
    if (!dialog.open) $('#failure').scrollIntoView({ block: 'nearest' });
  } finally {
    syncState.saving = false;
    syncState.savingSettings = false;
    updateSettings();
    updateNotices();
    if (!syncState.failed && (syncState.requestedSettings || snapshot() !== syncState.baseline))
      flushChanges();
  }
}
function restoreSettings() {
  syncState.reviewLists = false;
  state.white = syncState.savedSettings.enable_whitelist;
  state.black = syncState.savedSettings.enable_blacklist;
  state.clean = syncState.savedSettings.advanced.auto_clean_cache;
  for (const k of ['blacklist_users', 'whitelist_users']) state.cfg[k] = [...syncState.savedSettings[k]];
  renderGeneral();
  updateSettings();
}

export { snapshot, updateNotices, flushChanges, showConflict, saveSettings, restoreSettings, dirty };
