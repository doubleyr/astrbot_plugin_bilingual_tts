import {
  $,
  action,
  backTopBtn,
  configureDialogs,
  dialog,
  dismiss,
  esc,
  finish,
  getPlan,
  info,
  list,
  message,
  ok,
  openSet,
  popup,
  reduce,
  updateBackTop,
} from './components.js';
import {
  languages,
  makePlan,
  mergeSessions,
  modelFor,
  normalizeProb,
  sharedModel,
  syncModels,
  voiceDefaults,
} from './models.js';
import { loadState, state, syncState, targetIndex, viewState } from './store.js';
import { access, renderGeneral, settingsChanged, settingsSnapshot, updateSettings } from './access.js';
import { dirty, flushChanges, restoreSettings, saveSettings, snapshot, updateNotices } from './sync.js';
import { showPage } from './navigation.js';
import {
  addPlan,
  chooseTargets,
  controlPlan,
  deletePlan,
  move,
  options,
  probSummary,
  refresh,
  rename,
  render,
  snapProb,
} from './plans.js';
import { displayVoice, guardVoice, inlineStudio, setVoiceEditor, setupStudio } from './studio.js';
import { bounded, bridge } from './bridge.js';
import { drawWave, endSample } from './player.js';
import { addFromSource, chooseSound } from './voices.js';
import { editVoice } from './editor.js';
import { chooseRule, editRule } from './rules.js';
import { drag, drop } from './drag.js';
function loadData(data) {
  if (!data?.revision?.body || !data?.revision?.access) throw Error('请先重载新版插件，再刷新页面');
  syncState.revision = data.revision;
  syncState.legacyLists = data.legacy_lists || {};
  syncState.legacyTargets = data.legacy_targets || {};
  $('#libraryWarning').hidden = !data.library_unavailable;
  const cfg = data.config,
    r = data.routing;
  if (!r?.rule_template || !data.preview_samples?.['日语']) throw Error('请重载插件并刷新页面');
  const known = data.personas || ['default'];
  targetIndex.keys = Array.from(new Set([...known, ...r.voice_plans.flatMap((x) => x.personas)]));
  targetIndex.people = targetIndex.keys.length;
  targetIndex.labels = targetIndex.keys.map((k) =>
    k === 'default' ? '默认人格' : known.includes(k) ? k : k + '（未找到）'
  );
  targetIndex.details = targetIndex.keys.map(() => '');
  targetIndex.keys.push('');
  targetIndex.labels.push('全部会话');
  targetIndex.details.push('');
  mergeSessions(data.sessions);
  for (const row of r.voice_plans)
    for (const umo of row.sessions) {
      if (!targetIndex.keys.includes(umo, targetIndex.people + 1)) mergeSessions([{ umo }]);
    }
  cfg.whitelist_users = Array.isArray(cfg.whitelist_users) ? cfg.whitelist_users : [];
  cfg.blacklist_users = Array.isArray(cfg.blacklist_users) ? cfg.blacklist_users : [];
  loadState({
    library: data.library || [],
    users: Array.isArray(data.users) ? data.users : [],
    enabled: cfg.enable !== false,
    white: cfg.enable_whitelist,
    black: cfg.enable_blacklist,
    clean: cfg.advanced.auto_clean_cache,
    cfg,
    hostModels: new Map((cfg.provider_models || []).map((o) => [o.id, o.model])),
    providers: data.tts_providers,
    models: cfg.custom_tts_models,
    voices: r.voice_presets,
    rules: r.voice_rules,
    template: r.rule_template,
    samples: data.preview_samples,
    test: { voice: r.voice_presets.length ? 0 : -1, words: data.preview_samples['日语'], language: '日语' },
  });
  // Resolve every inherited value before removing defaults from shared models.
  for (const v of state.voices) {
    const m = modelFor(v);
    if (m && !v.tone_missing && !v.sample_id && v.speed == null && v.volume == null) {
      const defaults = voiceDefaults(m);
      Object.assign(v, { ...defaults, voice_id: v.voice_id || defaults.voice_id });
    }
  }
  for (const host of state.providers) {
    const ids = new Set(state.voices.filter((v) => v.tts_provider_id === host.id).map(sharedModel));
    if (ids.size === 1 && !state.hostModels.has(host.id)) state.hostModels.set(host.id, [...ids][0]);
  }
  syncModels();
  state.plans = r.voice_plans.map(makePlan);
  targetIndex.next = state.plans.length;
  openSet.clear();
  if (state.plans.length) openSet.add(state.plans[0].id);
  if (state.plans[0]?.voice >= 0) state.test.voice = state.plans[0].voice;
  render();
  setupStudio();
  $('#alert').hidden = !data.native_tts_enabled;
  $('#version').textContent = 'v' + data.version;
  syncState.savedSettings = settingsSnapshot();
  syncState.baseline = snapshot();
  updateSettings();
  showPage();
  updateNotices();
}
async function init() {
  try {
    if (!bridge) throw Error('请从 AstrBot 侧栏打开设置页');
    await bounded(bridge.ready());
    const data = await bounded(bridge.apiGet('config'));
    loadData(data);
    $('#loading').hidden = true;
    $('main').hidden = false;
  } catch (e) {
    const loading = $('#loading');
    loading.textContent = (e.message || '读取失败') + ' ';
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.textContent = '重新加载';
    retry.onclick = () => {
      loading.textContent = '正在重新连接…';
      init();
    };
    loading.append(retry);
  }
}
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    endSample();
    dialog.replaceChildren();
    viewState.dialogBack = null;
    if (viewState.page === 'studio' && !$('#previewSlot').childElementCount) inlineStudio();
    updateBackTop();
  }
});
document.addEventListener('click', (e) => {
  if (e.target === dialog) {
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
      dismiss();
    return;
  }
  if (e.target.matches('input,select,textarea')) return;
  const btn = e.target.closest('[data-a]');
  if (!btn || btn.disabled) return;
  const p = getPlan(btn.closest('article')?.dataset.id),
    a = btn.dataset.a;
  if (a === 'cancel') return dismiss();
  if (a === 'save') return saveSettings();
  if (a === 'reviewLists') {
    const rows = ['black', 'white']
      .map((k) => {
        const old = syncState.legacyTargets[k] || [];
        return old.length
          ? '<details open><summary>旧' +
              (k === 'black' ? '黑' : '白') +
              '名单 · ' +
              old.length +
              ' 项</summary><div class="legacy-rows">' +
              old.map((o) => '<div>' + esc(o) + '</div>').join('') +
              '</div></details>'
          : '';
      })
      .join('');
    popup(
      '切换到 QQ 用户名单？',
      '<p>先在设置中按 QQ 号配置用户。仍需静音的群聊，请先创建置顶的「仅发文字」方案。</p>' +
        rows +
        '<p>保存设置后旧名单停止参与判断，旧记录会保留。保存前可以撤销。</p>',
      ok('我已核对')
    );
    finish(() => {
      syncState.reviewLists = true;
      updateSettings();
      updateNotices();
      $('#save').scrollIntoView({ block: 'nearest' });
    });
    return;
  }
  if (a === 'retry' && syncState.conflict) {
    // Do not destroy a voice editor's unsaved controls while explaining a conflict.
    viewState.dialogBack = null;
    dialog.innerHTML =
      '<div class="dialog-title"><h3 id="dialog-title">保护其他管理员的修改</h3></div><div class="dialog-body"><p>请先记下本页要保留的改动。重新加载会丢弃本页未保存的内容，已上传的音频不受影响。</p></div><div class="action">' +
      ok('放弃本页修改并重载') +
      '</div>';
    dialog.showModal();
    finish(() => {
      syncState.allowReload = true;
      location.reload();
    });
    return;
  }
  if (a === 'retry') {
    syncState.failed = false;
    $('#failure').hidden = true;
    $('#sync').textContent = '';
    $('#sync').dataset.state = '';
    if (
      syncState.retrySettings &&
      settingsChanged() &&
      JSON.stringify(syncState.retrySettings) === JSON.stringify(settingsSnapshot())
    )
      saveSettings();
    else flushChanges();
    return;
  }
  if (a === 'startVoice') {
    window.addEventListener(
      'hashchange',
      () => {
        if (viewState.page === 'studio' && !state.voices.length) $('#another').click();
      },
      { once: true }
    );
    location.hash = '/studio';
    return;
  }
  if (a === 'useVoice') {
    const index = state.test.voice;
    window.addEventListener(
      'hashchange',
      () => {
        if (viewState.page === 'plans') addPlan(null, index);
      },
      { once: true }
    );
    location.hash = '/plans';
    return;
  }
  if (a === 'new') return addPlan();
  if (a === 'another')
    return guardVoice(() => {
      viewState.studioAdding = true;
      const seed = state.voices[state.test.voice];
      displayVoice();
      if (seed) addFromSource(null, seed);
      $('#previewSlot').scrollIntoView({ block: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
    });
  if (a === 'hint') {
    const [title, content] = info[btn.dataset.key];
    popup(title, '<p>' + content + '</p>');
    return;
  }
  if (a === 'undo') return restoreSettings();
  if (a === 'rules') return state.rules.length ? chooseRule(p) : editRule(null, p);
  if (a === 'whitelist' || a === 'blacklist') return access(a.slice(0, -4));
  if (a === 'removeAccess') {
    state.cfg[btn.dataset.k + 'list_users'].splice(Number(btn.dataset.i), 1);
    renderGeneral();
    return;
  }
  if (a === 'white' || a === 'black') {
    state[a] = !state[a];
    renderGeneral();
    const control = $('#general [data-a=' + a + ']');
    control.focus({ preventScroll: true });
    if (state[a]) $('#' + a + '-users .select')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (['master', 'clean'].includes(a)) {
    const k = a === 'master' ? 'enabled' : a;
    state[k] = !state[k];
    btn.setAttribute('aria-checked', String(state[k]));
    return;
  }
  if (!p) return;
  if (a === 'fold' || (a === 'rename' && !openSet.has(p.id))) return controlPlan(p, 'fold');
  if (a === 'rename') return rename(p);
  if (a === 'collapse') return controlPlan(p, 'collapse');
  if (a === 'simple') {
    p.advanced = !p.advanced;
    btn.setAttribute('aria-checked', String(!p.advanced));
    return;
  }
  if (a === 'enabled') {
    p.enabled = !p.enabled;
    btn.setAttribute('aria-checked', String(p.enabled));
    btn.closest('.card').classList.toggle('disabled', !p.enabled);
    return;
  }
  if (a === 'remove') {
    p.targets = p.targets.filter((i) => i !== Number(btn.dataset.i));
    refresh(p);
    return;
  }
  if (a === 'targets') return chooseTargets(p);
  if (a === 'voices') return state.voices.length ? chooseSound(p) : editVoice(p);
  if (a === 'audition') {
    state.test.voice = p.voice;
    viewState.studioAdding = false;
    location.hash = '/studio';
    return;
  }
  if (a === 'deletePlan') return deletePlan(p);
  if (a === 'copy') return addPlan(p);
  if (a === 'options') return options(p);
  if (a === 'tendency' || a === 'smart' || a === 'prob') {
    if (a === 'smart') p.smart = btn.dataset.n === '1';
    else if (a === 'tendency') p.tendency = Number(btn.dataset.n);
    else p.prob = normalizeProb(btn.dataset.n, p.prob);
    refresh(p);
    list
      .querySelector(`[data-id="${p.id}"] [data-a="${a}"][aria-pressed=true]`)
      ?.focus({ preventScroll: true });
  }
});
list.addEventListener('input', (e) => {
  if (!e.target.matches('[data-prob],[data-exact]')) return;
  const cardEl = e.target.closest('article'),
    p = getPlan(cardEl?.dataset.id);
  if (!p) return;
  if (e.target.matches('[data-exact]')) return;
  const snapped = !e.target.matches(':active')
    ? normalizeProb(e.target.value, p.prob)
    : snapProb(e.target.value);
  p.prob = snapped;
  const slider = cardEl.querySelector('[data-prob]');
  slider.value = String(snapped);
  slider.closest('.prob-track-wrap').style.setProperty('--pct', snapped + '%');
  cardEl.querySelector('[data-exact]').value = String(snapped);
  const eff = cardEl.querySelector('[data-speak-effect]');
  if (eff) eff.textContent = probSummary(snapped);
  cardEl
    .querySelectorAll('.prob-mark')
    .forEach((b) => {
      const selected = Number(b.dataset.n) === snapped;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
});
list.addEventListener('change', (e) => {
  if (e.target.matches('[data-prob],[data-exact]')) {
    const plan = getPlan(e.target.closest('article').dataset.id);
    if (e.target.matches('[data-exact]')) {
      if (e.target.value !== '' && e.target.validity.valid) plan.prob = Number(e.target.value);
      else message('请填写 0 到 100 的整数，已保留原概率');
      e.target.value = String(plan.prob);
      const slider = e.target.closest('article').querySelector('[data-prob]');
      slider.value = e.target.value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    flushChanges();
    return;
  }
  const k = e.target.dataset.key;
  if (!k) return;
  const p = getPlan(e.target.closest('article').dataset.id);
  if (e.target.type === 'number') {
    p[k] = Math.max(Number(e.target.min), Math.min(Number(e.target.max), Math.round(Number(e.target.value))));
    e.target.value = p[k];
  } else if (k === 'out') {
    p.muted = e.target.value === '仅发文字';
    if (!p.muted) p.out = e.target.value;
    refresh(p);
  } else if (k === 'lang' && e.target.value === '自定义…') {
    const wrap = e.target.closest('.select-wrap');
    wrap.hidden = true;
    const line = document.createElement('div');
    line.className = 'language-edit';
    line.innerHTML = `<input aria-label="语言或方言" maxlength="64" placeholder="语言或方言" value="${esc(languages.includes(p.lang) ? '' : p.lang)}">
   ${action('applyLang', 'check', '确定语言')}${action('cancelLang', 'x', '取消输入')}`;
    wrap.after(line);
    const input = line.querySelector('input');
    const finishLang = (apply) => {
      const val = input.value.trim();
      if (apply && (!val || val === '自定义…')) {
        input.focus();
        return;
      }
      if (apply) p.lang = val;
      refresh(p);
      flushChanges();
    };
    line.querySelector('[data-a=applyLang]').onclick = () => finishLang(true);
    line.querySelector('[data-a=cancelLang]').onclick = () => finishLang(false);
    input.onkeydown = (ev) => {
      if (ev.isComposing) return;
      if (['Enter', 'Escape'].includes(ev.key)) {
        ev.preventDefault();
        finishLang(ev.key === 'Enter');
      }
    };
    input.focus();
    input.select();
  } else {
    p[k] = e.target.value;
    refresh(p);
  }
});
document.addEventListener('keydown', (e) => {
  if ($('#leaveVoice').open) return;
  if (e.target.matches('[data-exact]') && !e.isComposing && e.key === 'Enter') {
    e.target.blur();
    return;
  }
  if (dialog.open) {
    if (dialog.querySelector('.studio-page')) return;
    if (e.key === 'Enter' && !e.isComposing && e.target.closest('#manual')) {
      e.preventDefault();
      $('#manual button').click();
      return;
    }
    if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && e.target.type === 'text')
      dialog.querySelector('[data-a=ok]')?.click();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    document.activeElement.blur();
    if (viewState.page === 'general') saveSettings();
    else if (viewState.page === 'studio') $('#saveVoice')?.click();
    else flushChanges();
  }
  if (e.target.closest('.handle') && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    move(getPlan(e.target.closest('article').dataset.id), e.key === 'ArrowUp' ? -1 : 1);
  }
});
let dirtyTimer;
for (const event of ['click', 'change', 'pointerup', 'keydown', 'focusout']) {
  document.addEventListener(
    event,
    (e) => {
      if (e.type === 'keydown' && !e.target.closest('.handle')) return;
      if (dialog.open && e.type !== 'click') return;
      if (e.type === 'pointerup' && !drag) return;
      clearTimeout(dirtyTimer);
      dirtyTimer = setTimeout(flushChanges, 0);
    },
    true
  );
}
if (backTopBtn) {
  backTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: reduce.matches ? 'instant' : 'smooth' });
}
window.addEventListener('scroll', updateBackTop, { passive: true });
window.addEventListener('resize', () => {
  updateBackTop();
  if (viewState.page === 'studio' || dialog.open) drawWave();
});
window.addEventListener('beforeunload', (e) => {
  if (!syncState.allowReload && (dirty() || $('#cloneManager')?.dataset.busy === 'true')) {
    e.preventDefault();
    e.returnValue = '';
  }
});
configureDialogs(() => {
  endSample();
  drop(true);
});
setVoiceEditor(editVoice);
init();
