import { flushChanges } from './sync.js';
import { $, esc, errorBox, finish, icon, ok, opt, popup, warn } from './components.js';
import { state } from './store.js';
import { effectiveProfile, needsTone } from './models.js';
import { bounded, bridge } from './bridge.js';

function customTags(ex, catalog, level) {
  if (!ex) return [];
  const tags = [];
  if (ex.pin || ex.mode === 'fixed') tags.push('固定：' + (catalog.emotions[ex.emotion] || ex.emotion));
  else if (ex.mode === 'limited' && ex.allowed?.length)
    tags.push(`限 ${ex.allowed.length}/${Object.keys(catalog.emotions).length} 情绪`);
  if (ex.style) tags.push('风格：' + (catalog.styles[ex.style] || ex.style));
  else if (ex.styles?.length) tags.push(`限 ${ex.styles.length} 风格`);
  if (level && (ex.intensity_range || ex.speed_range)) tags.push('自定义区间');
  if (ex.hint?.trim()) tags.push('含额外要求');
  return tags;
}

export function expressionPanel(p, voice) {
  const catalog = state.expressionCatalog;
  if (!catalog?.levels) return '';
  const saved = p.expression || catalog.defaults;
  const fixed = !p.advanced || saved.mode === 'fixed';
  const ex = fixed ? { ...catalog.defaults, mode:'fixed', ...(saved.fixed_settings || {
    emotion:saved.emotion, hint:saved.hint,
  }) } : saved;
  const caps = voice && effectiveProfile(voice);
  const level = fixed ? null : catalog.levels[ex.level];

  let note = level?.hint;
  if (!p.advanced) note = '简单模式锁定固定档，可设置基础情绪和演绎要求。';
  else if (fixed) note = '每次使用相同的基础情绪，语速沿用声音库设置。';
  else if (voice?.emotion) note = '声音库已锁定情绪。在声音库点「解除锁定」并保存可恢复自动选择。';
  else if (caps && !caps.emotion) note = caps.speed ? '当前服务仅支持动态语速。' : '当前模型不支持动态演绎。';
  else if (ex.pin || ex.mode === 'limited' || ex.style || ex.styles.length || ex.speed_range || ex.intensity_range)
    note = '已启用自定义限制；切换档位会重置情绪强度和语速区间。';

  const pillText = fixed ? '固定' : level.name;
  const intRange = ex?.intensity_range || level?.intensity;
  const spdRange = ex?.speed_range || level?.speed;
  const factor = ex?.speed ?? 1;

  let spectrumHtml = '';
  if (level) {
    const canEmo = (!caps || caps.emotion) && !voice?.emotion;
    const canSpd = !caps || caps.speed;
    const iLo = Math.round((intRange?.[0] ?? 0) * 100);
    const iHi = Math.round((intRange?.[1] ?? 0.75) * 100);
    const sLoRaw = spdRange?.[0] ?? 0.9;
    const sHiRaw = spdRange?.[1] ?? 1.1;
    const sLoPct = Math.max(0, Math.min(100, ((sLoRaw - 0.8) / 0.4) * 100));
    const sHiPct = Math.max(0, Math.min(100, ((sHiRaw - 0.8) / 0.4) * 100));
    const sText = `${(sLoRaw * factor).toFixed(2)}–${(sHiRaw * factor).toFixed(2)}×`;
    spectrumHtml = `<div class="ex-spectrum" aria-label="演绎波动范围">
      <div class="ex-meter${canEmo ? '' : ' is-dimmed'}">
        <span class="ex-meter-label">情绪幅度</span>
        <div class="ex-meter-track"><div class="ex-meter-fill" style="left:${canEmo ? iLo : 0}%;width:${canEmo ? Math.max(4, iHi - iLo) : 0}%"></div></div>
        <span class="ex-meter-val">${canEmo ? `${iLo}–${iHi}%` : voice?.emotion ? '已锁定' : '不支持'}</span>
      </div>
      <div class="ex-meter${canSpd ? '' : ' is-dimmed'}">
        <span class="ex-meter-label">语速弹性</span>
        <div class="ex-meter-track"><span class="ex-meter-tick" aria-hidden="true"></span><div class="ex-meter-fill" style="left:${canSpd ? sLoPct.toFixed(1) : 50}%;width:${canSpd ? Math.max(4, sHiPct - sLoPct).toFixed(1) : 0}%"></div></div>
        <span class="ex-meter-val">${canSpd ? sText : '不支持'}</span>
      </div>
    </div>`;
  }

  const tags = customTags(ex, catalog, level);
  const summaryTagsHtml = tags.length
    ? tags.map((t) => `<span class="ex-tag-mini">${esc(t)}</span>`).join('')
    : '<span class="ex-tag-mini is-def">全部默认</span>';

  return `<section class="ex-plan">
    <div class="ex-line">
      <div class="ex-title"><span class="lab">情绪演绎</span><span class="ex-pill">${esc(pillText)}</span></div>
    </div>
    <div class="segments ex-levels" aria-label="演绎档位">
      <button type="button" data-a="exLevel" data-level="fixed" class="${fixed ? 'on' : ''}" aria-pressed="${fixed}" ${!p.advanced ? 'disabled' : ''}>固定</button>
      ${Object.entries(catalog.levels).map(([key, item]) => `<button type="button" data-a="exLevel" data-level="${key}"
        ${!p.advanced ? 'disabled' : ''} class="${item === level ? 'on' : ''}" aria-pressed="${item === level}" title="${esc(item.hint)}">${esc(item.name)}</button>`).join('')}
    </div>
    ${spectrumHtml}
    <small class="ex-help">${esc(note)}</small>
    <button type="button" class="ex-more" data-a="exAdvanced" aria-haspopup="dialog">
      <span class="ex-more-copy"><span>${fixed ? '固定演绎设置' : '高级演绎设置'}</span><span class="ex-more-tags">${summaryTagsHtml}</span></span>
      ${icon('right')}
    </button>
  </section>`;
}

export function adjustExpression(p, action, level, refresh) {
  const catalog = state.expressionCatalog;
  const draft = structuredClone(p.expression || catalog.defaults);
  const save = () => { p.expression = draft; refresh(p); flushChanges(); };
  if (action === 'exLevel') {
    if (!p.advanced) return;
    if (level === 'fixed') {
      if (draft.mode === 'fixed') return;
      draft.fixed_settings ??= { emotion:draft.emotion, hint:draft.hint };
      draft.mode = 'fixed';
    } else {
      if (draft.mode === 'fixed') {
        draft.mode = draft.allowed.length ? 'limited' : 'auto';
      } else if (draft.level === level) return;
      if (draft.level !== level) Object.assign(draft, { level, intensity_range:null, speed_range:null });
    }
    return save();
  }
  if (!p.advanced || draft.mode === 'fixed') {
    const fixed = draft.fixed_settings || draft;
    const voice = state.voices[p.voice];
    const locked = !!voice?.emotion;
    const unsupported = voice && !effectiveProfile(voice)?.emotion;
    popup('固定演绎设置 · ' + p.name, `<div class="ex-panel" id="exSettings">
      <label class="field">基础情绪<div class="select-wrap">
        <select id="ex-emotion" ${locked ? 'disabled' : ''}>${selections(catalog.emotions, fixed.emotion)}</select>${icon('down')}
      </div></label>
      ${locked ? `<small class="ex-help">声音库已锁定「${esc(voice.emotion)}」。</small>` :
        unsupported ? '<small class="ex-help">此服务不支持情绪控制，基础情绪仅影响台词措辞。</small>' : ''}
      <label class="field">演绎要求<textarea id="exHint" rows="3" maxlength="160"
        placeholder="例如，用温柔的短句安慰对方。">${esc(fixed.hint)}</textarea></label>
      <small class="ex-help">指导主模型写台词，不直接传给语音服务。</small>
    </div>`, ok('保存设置'));
    finish(() => {
      draft.fixed_settings = { emotion:$('#ex-emotion').value, hint:$('#exHint').value.trim() };
      save();
      return true;
    });
    return;
  }
  advanced(p, draft, save);
}

const selections = (labels, value) =>
  Object.entries(labels).map(([key, label]) => opt(key, label, key === value)).join('');
const formatVal = (value, speed) => (speed ? value.toFixed(2) + '×' : Math.round(value * 100) + '%');

function advanced(p, draft, save) {
  const catalog = state.expressionCatalog;
  const v = state.voices[p.voice];
  const level = catalog.levels[draft.level];
  const emoTotal = Object.keys(catalog.emotions).length;
  const styleTotal = Object.keys(catalog.styles).length;
  const emoSelCount = draft.allowed.length || emoTotal;
  const styleSelCount = draft.styles.length || styleTotal;

  const options = (name, title, labels, value) => `<label class="field">${title}
    <div class="select-wrap"><select id="ex-${name}">${selections(labels, value)}</select>${icon('down')}</div></label>`;

  const chips = (key, title, labels, selected, total) => `<details class="ex-allowed" data-drawer="${key}">
    <summary>
      <span class="ex-drawer-left"><span>${title}</span><span class="ex-tag-mini" data-count="${key}">${selected.length || total}/${total}</span></span>
      ${icon('down')}
    </summary>
    <div class="ex-drawer-body">
      <div class="ex-drawer-tools"><button type="button" class="link ex-sel-all" data-all="${key}">全选</button></div>
      <div class="ex-chips">${Object.entries(labels).map(([k, label]) =>
        `<button type="button" data-group="${key}" data-option="${k}" aria-pressed="${!selected.length || selected.includes(k)}">${esc(label)}</button>`
      ).join('')}</div>
    </div>
  </details>`;

  const dualBounds = (key, name) => {
    const speed = key === 'speed';
    const values = draft[key + '_range'] || level[key];
    const minB = speed ? 80 : 0;
    const maxB = speed ? 120 : 100;
    const lo = Math.round(values[0] * 100);
    const hi = Math.round(values[1] * 100);
    const scales = speed
      ? '<span>0.80× 偏慢</span><span>1.00× 原速</span><span>1.20× 偏快</span>'
      : '<span>0% 很轻微</span><span>50% 适中</span><span>100% 强烈</span>';
    return `<div class="dual-box" id="range-${key}">
      <div class="dual-head">
        <strong>${name}</strong>
        <output class="dual-readout" id="out-${key}">${formatVal(values[0], speed)} – ${formatVal(values[1], speed)}</output>
      </div>
      <div class="dual-track-wrap">
        <div class="dual-rail">
          ${speed ? '<span class="dual-center-mark" aria-hidden="true" title="1.00× 原速"></span>' : ''}
          <div class="dual-fill" id="fill-${key}"></div>
        </div>
        <input type="range" class="dual-input" min="${minB}" max="${maxB}" step="1" value="${lo}"
          data-range="${key}" data-bound="min" aria-label="${name}下限">
        <input type="range" class="dual-input" min="${minB}" max="${maxB}" step="1" value="${hi}"
          data-range="${key}" data-bound="max" aria-label="${name}上限">
      </div>
      <div class="dual-scale" aria-hidden="true">${scales}</div>
    </div>`;
  };

  const migrated = draft.speed !== 1;
  const emotion = draft.pin ? draft.emotion : '';
  const resetText = migrated ? '恢复自然档默认' : `重置${level.name}档`;

  popup('高级演绎设置 · ' + p.name, `<div class="ex-panel" id="exSettings">
    <div class="ex-line ex-adv-top">
      <div class="segments ex-adv-levels" id="exAdvLevels" aria-label="切换档位">
            ${Object.entries(catalog.levels).map(([k, item]) =>
              `<button type="button" data-adv-level="${k}" class="${k === draft.level ? 'on' : ''}" aria-pressed="${k === draft.level}">${esc(item.name)}</button>`
            ).join('')}
          </div>
      <button type="button" class="link" id="exReset">${esc(resetText)}</button>
    </div>
    <div id="exCaps" class="ex-caps-box" role="status"><small class="ex-help">按当前声音核对可用参数…</small></div>
    ${migrated ? `<p class="ex-help">旧设置的语速倍率为 ${draft.speed.toFixed(2)}×，默认强度 ${Math.round(draft.intensity * 100)}%。动态语速将在该倍率上继续调整。恢复默认值可清除旧限制。</p>` : ''}
    <div class="ex-pair">
      ${options('emotion', '基础情绪', { '': '自动判断', ...catalog.emotions }, emotion)}
      ${options('style', '表达风格', { '': '自动判断', ...catalog.styles }, draft.style)}
    </div>
    ${chips('emotion', '允许的情绪', catalog.emotions, draft.allowed, emoTotal)}
    ${chips('style', '允许的表达风格', catalog.styles, draft.styles, styleTotal)}
    ${dualBounds('intensity', '情绪强度范围')}
    ${dualBounds('speed', '动态语速倍率范围')}
    <label class="field">额外演绎要求<textarea id="exHint" rows="2" maxlength="160"
      placeholder="例如，即使生气也保持温柔，不要大喊。">${esc(draft.hint)}</textarea></label>
    <small class="ex-help">仅传给主模型参考（不额外调用模型），只影响当前方案。</small>
    ${errorBox}
  </div>`, ok('保存设置'));

  const root = $('#exSettings');
  const get = (key) => root.querySelector('#ex-' + key);
  const group = (key) => [...root.querySelectorAll('[data-group=' + key + ']')];
  const range = (key) => [...root.querySelectorAll('[data-range=' + key + ']')];
  const selected = (key) => group(key).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.option);

  const paintDual = (key) => {
    const speed = key === 'speed';
    const [minEl, maxEl] = range(key);
    const lo = Number(minEl.value);
    const hi = Number(maxEl.value);
    const minB = Number(minEl.min);
    const span = Number(minEl.max) - minB;
    const fill = root.querySelector('#fill-' + key);
    if (fill) {
      fill.style.left = (((lo - minB) / span) * 100).toFixed(2) + '%';
      fill.style.width = (Math.max(0, (hi - lo) / span) * 100).toFixed(2) + '%';
    }
    // Avoid trapping min thumb behind max thumb at the right boundary
    minEl.style.zIndex = lo >= Number(minEl.max) - 2 ? '4' : '2';
    maxEl.style.zIndex = '3';
    const out = root.querySelector('#out-' + key);
    if (out) out.textContent = `${formatVal(lo / 100, speed)} – ${formatVal(hi / 100, speed)}`;
  };

  const updateDrawerCount = (key) => {
    const total = group(key).length;
    const count = selected(key).length;
    const badge = root.querySelector(`[data-count="${key}"]`);
    if (badge) badge.textContent = `${count}/${total}`;
  };

  const lockGroups = () => {
    for (const key of ['emotion', 'style']) {
      group(key)[0].closest('details').hidden = !!get(key).value || get(key).disabled;
    }
  };

  if ($('#exAdvLevels')) {
    $('#exAdvLevels').onclick = (e) => {
      const btn = e.target.closest('[data-adv-level]');
      if (!btn) return;
      const nextLv = btn.dataset.advLevel;
      if (draft.level === nextLv) return;
      draft.level = nextLv;
      draft.intensity_range = null;
      draft.speed_range = null;
      const lvObj = catalog.levels[nextLv];
      for (const b of $('#exAdvLevels').children) {
        const isOn = b.dataset.advLevel === nextLv;
        b.classList.toggle('on', isOn);
        b.setAttribute('aria-pressed', String(isOn));
      }
      if (!migrated) $('#exReset').textContent = `重置${lvObj.name}档`;
      for (const key of ['intensity', 'speed']) {
        const pair = range(key);
        pair[0].value = String(Math.round(lvObj[key][0] * 100));
        pair[1].value = String(Math.round(lvObj[key][1] * 100));
        paintDual(key);
      }
    };
  }

  $('#exReset').onclick = () => {
    const keepLevel = migrated ? 'natural' : draft.level;
    Object.assign(draft, structuredClone(catalog.defaults), { level: keepLevel });
    advanced(p, draft, save);
  };

  for (const key of ['emotion', 'style']) get(key).onchange = lockGroups;
  lockGroups();

  root.querySelectorAll('[data-group]').forEach((b) => {
    b.onclick = () => {
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
      updateDrawerCount(b.dataset.group);
    };
  });
  root.querySelectorAll('[data-all]').forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.all;
      group(key).forEach((b) => b.setAttribute('aria-pressed', 'true'));
      updateDrawerCount(key);
    };
  });

  for (const key of ['speed', 'intensity']) {
    const pair = range(key);
    paintDual(key);
    pair.forEach((input, i) => {
      input.oninput = () => {
        if (+pair[0].value > +pair[1].value) pair[1 - i].value = input.value;
        paintDual(key);
      };
    });
  }

  function showCaps(d) {
    if (!root.isConnected) return;
    const notes = [];
    const locked = d?.locked || d?.kind === 'none';
    const canEmo = !locked;
    const canStyle = !locked && (!d || d.kind === 'instruction');
    const canStrength = !locked && !d?.locked_strength && (!d || ['instruction', 'ssml', 'scale'].includes(d.kind));
    const canSpeed = d?.can_speed !== false;

    get('emotion').disabled = !canEmo;
    get('style').disabled = !canStyle;
    for (const el of range('intensity')) el.disabled = !canStrength;
    for (const el of range('speed')) el.disabled = !canSpeed;
    root.querySelector('#range-intensity')?.classList.toggle('is-disabled', !canStrength);
    root.querySelector('#range-speed')?.classList.toggle('is-disabled', !canSpeed);
    $('#exHint').disabled = locked && !canSpeed;

    const pills = [
      d?.locked
        ? '<span class="cap-pill is-lock">情绪 · 声音库锁定</span>'
        : d?.kind === 'none'
          ? '<span class="cap-pill is-off">情绪 · 不支持</span>'
          : '<span class="cap-pill">情绪</span>',
      canStyle
        ? '<span class="cap-pill">风格</span>'
        : '<span class="cap-pill is-off">风格 · 不支持</span>',
      d?.locked_strength
        ? '<span class="cap-pill is-lock">强度 · 已锁定</span>'
        : canStrength
          ? '<span class="cap-pill">强度</span>'
          : '<span class="cap-pill is-off">强度 · 不支持</span>',
      canSpeed
        ? '<span class="cap-pill">动态语速</span>'
        : '<span class="cap-pill is-off">语速 · 不支持</span>',
    ];

    if (!d) notes.push('未匹配到已保存的声音，运行时按服务能力处理');
    if (d?.locked) notes.push('声音库已锁定情绪');
    if (d?.locked_strength) notes.push('声音库已锁定强度');
    if (d?.kind === 'none') notes.push('模型不支持情绪');
    else if (d && !locked && d.kind !== 'instruction') notes.push(canStrength ? '支持情绪和强度，不能叠加风格' : '仅支持单一情绪');
    if (d && !d.can_speed) notes.push('不支持动态语速');
    const summary = notes.join('。') || '当前声音支持自然语言演绎；未指定时由模型按语境自动选择。';

    $('#exCaps').innerHTML = `<div class="cap-strip">${pills.join('')}</div><small class="ex-help">${esc(summary)}</small>`;
    lockGroups();
  }

  if (v && !needsTone(v)) {
    bounded(bridge.apiPost('tts/preview', { voice_ref: v.id, expression_test: draft }))
      .then((res) => showCaps(res?.delivery))
      .catch(() => showCaps(null));
  } else {
    showCaps(null);
  }

  finish(() => {
    const activeLevel = catalog.levels[draft.level];
    const allowed = selected('emotion');
    const styles = selected('style');
    if (!get('emotion').value && !allowed.length) return warn('至少保留一种情绪');
    if (!get('style').value && !styles.length) return warn('至少保留一种表达风格');
    const pin = !!get('emotion').value;
    const restricted = !pin && allowed.length < group('emotion').length;
    draft.mode = restricted ? 'limited' : 'auto';
    draft.pin = pin;
    draft.allowed = restricted ? allowed : [];
    for (const key of ['intensity', 'speed']) {
      const pair = range(key).map((el) => +el.value / 100);
      draft[key + '_range'] = pair.some((n, i) => n !== activeLevel[key][i]) ? pair : null;
    }
    draft.emotion = get('emotion').value || (allowed.includes(draft.emotion) ? draft.emotion : allowed[0]);
    draft.style = get('style').value;
    draft.styles = draft.style || styles.length === group('style').length ? [] : styles;
    draft.hint = $('#exHint').value.trim();
    save();
    return true;
  });
}
