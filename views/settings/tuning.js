import { esc, icon } from './components.js';
import { impact } from './bindings.js';
import { playbackVolume, volumeRange } from './models.js';
import { tuningPosition } from './tuning-scale.js';

// Give the dock independent inputs while the editor is open above it.
export function tuningFields(profile, v, prefix = '') {
  const [volumeMin, volumeMax] = volumeRange(profile);
  const numeric = (label, id, lo, hi, step, unit) => {
    const def = id === 'speed' ? 1 : 0;
    if (!profile[id]) return '';
    const raw = id === 'volume' ? playbackVolume(profile, v.volume) : v[id];
    const field = prefix + id;
    const cur = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? def : Number(raw);
    const display = cur === def ? '' : cur;
    return `<div class="field parameter">
   <div class="param-head">
    <div class="gather"><label for="${field}">${label}</label>
     <button type="button" class="snap-reset" title="恢复默认" aria-label="恢复${label}默认值" data-reset="${id}">${icon('reset')}</button>
    </div>
    <label class="numeric" for="${field}"><input id="${field}" type="number" inputmode="decimal" step="${step}" min="${lo}" max="${hi}" placeholder="${def}" value="${esc(display)}"><small>${unit}</small></label>
   </div>
   <div class="slider-wrap">
    <input class="slider" type="range" aria-label="调节${label}" data-range="${id}" aria-controls="${field}" data-center="${def}" min="${lo}" max="${hi}" step="${step}" value="${esc(cur)}">
   </div>
  </div>`;
  };
  return `<div class="voice-params">
    ${numeric('语速', 'speed', profile.speed_min ?? 0.25, profile.speed_max ?? 2, '.01', '×')}
    ${numeric('音量', 'volume', volumeMin, volumeMax, '.1', 'dB')}
    ${numeric('音调', 'pitch', -12, 12, 1, '')}
  </div>`;
}

export function bindTuning(root, resetValues) {
  root.querySelectorAll('[data-range]').forEach(slider => {
    const id = slider.dataset.range;
    const input = root.querySelector('#' + slider.getAttribute('aria-controls'));
    const wrap = slider.parentElement;
    const reset = root.querySelector(`[data-reset="${id}"]`);
    const def = Number(slider.dataset.center);
    function syncRange() {
      const value = Number(input.value || def);
      slider.value = String(value);
      wrap.style.setProperty('--position', tuningPosition(slider));
      slider.setAttribute('aria-valuetext', slider.value + input.nextElementSibling.textContent);
      input.parentElement.classList.toggle('positive', id !== 'speed' && value > 0);
      reset.hidden = value === def;
    }
    slider.oninput = () => {
      let value = slider.valueAsNumber;
      if (wrap.hasAttribute('data-held') && Math.abs(tuningPosition(slider) - 0.5) <= 0.02) value = def;
      input.value = value === def ? '' : String(value);
      syncRange();
    };
    input.oninput = syncRange;
    input.onblur = () => {
      if (input.valueAsNumber === def) input.value = '';
    };
    reset.onclick = () => {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    syncRange();
  });
  const reset = root.querySelector('[data-reset-tuning]');
  if (reset) reset.onclick = () => {
    const values = resetValues?.();
    for (const slider of root.querySelectorAll('[data-range]')) {
      const input = root.querySelector('#' + slider.getAttribute('aria-controls'));
      const value = values?.[slider.dataset.range];
      input.value = value == null || value === Number(slider.dataset.center) ? '' : String(value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
}

// Keep only the user's adjustments between auditions. Services can support
// different ranges, so clamp the value shown and sent, not the preference.
let libraryTuning = {};
export function setLibraryTuning(profile, voice) {
  libraryTuning = profile ? auditionTuning(profile, voice) : {};
}

export function auditionTuning(profile, values = libraryTuning) {
  const tuning = {};
  if (!profile) return tuning;
  if (profile.speed && values.speed != null)
    tuning.speed = Math.max(profile.speed_min ?? .25, Math.min(profile.speed_max ?? 2, values.speed));
  if (profile.volume && values.volume != null) tuning.volume = playbackVolume(profile, values.volume);
  if (profile.pitch && values.pitch != null) tuning.pitch = Number(values.pitch);
  return tuning;
}

export function mountTuning(root, profile, changed, saved) {
  if (!profile.speed && !profile.volume && !profile.pitch && !Object.keys(saved?.changes || {}).length) return;
  // For saved voices the edits belong only to this mounted player. Dropping
  // the player drops its edits, without creating a pending settings save.
  const baseline = () => auditionTuning(profile, saved?.row.voice);
  const values = saved ? saved.changes : libraryTuning;
  const restored = [
    ('format' in values || 'sample_rate' in values) && '音频格式或采样率',
    'extra' in values && '高级参数', 'sample_text' in values && '录音原文',
  ].filter(Boolean);
  const panel = document.createElement('section');
  panel.className = 'voice-tuning audition-tuning';
  panel.innerHTML = `<div class="tuning-head"><strong>调音</strong>
      <button type="button" class="link" data-reset-tuning>${icon('reset')}${saved ? '恢复原值' : '恢复默认'}</button>
    </div>
    ${tuningFields(profile, auditionTuning(profile, { ...saved?.row.voice, ...values }), 'listen-')}
    ${restored.length ? `<small class="restored-options">同时恢复了${restored.join('、')}</small>` : ''}
    ${saved ? `<div class="tuning-save" hidden>${impact('受影响的方案', saved.row.users)}
      <button type="button" class="btn soft" id="saveTuning">${icon('save')}保存修改</button></div>` : ''}`;
  root.append(panel);
  const actions = panel.querySelector('.tuning-save');
  const reset = panel.querySelector('[data-reset-tuning]');
  function clearChanges() {
    for (const key of Object.keys(values)) delete values[key];
    panel.querySelector('.restored-options')?.remove();
    reset.hidden = actions.hidden = true;
  }
  bindTuning(panel, saved && (() => {
    clearChanges();
    changed();
    return baseline();
  }));
  if (saved) {
    reset.hidden = actions.hidden = !Object.keys(values).length;
    panel.querySelector('#saveTuning').onclick = () => {
      const invalid = panel.querySelector('input:invalid');
      if (invalid) return invalid.reportValidity();
      saved.save();
      clearChanges();
    };
  }
  panel.oninput = event => {
    const slider = event.target.closest('.parameter').querySelector('[data-range]');
    const input = panel.querySelector('#' + slider.getAttribute('aria-controls'));
    if (input.validity.valid) {
      const key = slider.dataset.range;
      const value = Number(input.value || slider.dataset.center);
      const original = saved && (baseline()[key] ?? Number(slider.dataset.center));
      if (saved ? value !== original : input.value) values[key] = value;
      else delete values[key];
    }
    if (saved) reset.hidden = actions.hidden = !Object.keys(values).length && !panel.querySelector('input:invalid');
    changed();
  };
}
