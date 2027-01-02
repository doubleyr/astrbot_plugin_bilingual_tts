import { esc, icon, opt } from './components.js';
import { audioValues, extraDisabled, protocols, ratesFor } from './models.js';

function extraField(spec, value = '') {
  const id = 'extra-' + esc(spec.key);
  const placeholder = esc(spec.placeholder || '');
  let control;
  if (spec.type === 'bool' || spec.type === 'select') {
    const options = spec.type === 'bool' ? [['', '默认'], [true, '开启'], [false, '关闭']] : spec.options;
    control = `<div class="select-wrap"><select id="${id}">${options.map(([v, label]) =>
      opt(v, label, v === value)).join('')}</select>${icon('down')}</div>`;
  } else if (spec.type === 'textarea') {
    control = `<textarea id="${id}" rows="2" maxlength="${spec.max_len || 1000}" placeholder="${placeholder}">${esc(value)}</textarea>`;
  } else if (spec.type === 'int' || spec.type === 'float') {
    const step = spec.step ?? (spec.type === 'int' ? 1 : 0.01);
    control = `<input id="${id}" type="number" min="${spec.min ?? ''}" max="${spec.max ?? ''}" step="${step}"
      placeholder="${placeholder}" value="${esc(value)}">`;
  } else {
    control = `<input id="${id}" type="text" maxlength="${spec.max_len || 500}" placeholder="${placeholder}" value="${esc(value)}">`;
  }
  return `<div class="field extra-field${spec.type === 'textarea' || spec.full ? ' full' : ''}">
    <div class="param-head"><label for="${id}">${esc(spec.label)}</label></div>
    ${control}${spec.hint ? `<small>${esc(spec.hint)}</small>` : ''}</div>`;
}

export function audioFields({ profile, protocol }, voice, schema) {
  const { format } = audioValues(profile, voice);
  const formats = profile.formats
    .map((f, i) => opt(f, f.toUpperCase() + (i ? '' : ' · 推荐'), f === format))
    .join('');
  const fixed = profile.formats.length === 1;
  const extras = schema.length ? `<div class="protocol-options">
    <div class="gather"><strong>${esc(protocols[protocol])} 参数</strong><small class="extra-badge"></small></div>
    <div class="extra-grid">${schema.map(s => extraField(s, voice.extra?.[s.key] ?? '')).join('')}</div>
  </div>` : '';
  return `<details class="extra-params voice-advanced">
    <summary>音频格式${extras ? '与高级设置' : ''}<small></small>${icon('down')}</summary>
    <div class="voice-options-extra">
      <div class="audio-pair">
        <label class="field" aria-disabled="${fixed}"><span>音频格式${fixed ? ' <small>固定</small>' : ''}</span><div class="select-wrap">
          <select id="audioFormat" ${fixed ? 'disabled' : ''}>${formats}</select>${icon('down')}</div></label>
        <label class="field" id="sampleRateField"><span>采样率 <small id="rateFixedTag" hidden>固定</small></span><div class="select-wrap">
          <select id="sampleRate"></select>${icon('down')}</div></label>
      </div>${extras}
    </div>
  </details>`;
}

export function bindAudio(root, { profile, model }, voice, schema) {
  const panel = root.querySelector('.voice-advanced');
  const format = panel.querySelector('#audioFormat');
  const rate = panel.querySelector('#sampleRate');
  const badge = panel.querySelector('.extra-badge');
  const fields = schema.map(spec => ({ spec, input: panel.querySelector('#extra-' + spec.key) }));
  let preferred = audioValues(profile, voice).sample_rate;

  function updateFormat() {
    const rates = ratesFor(profile, format.value);
    rate.innerHTML = rates.map((hz, i) => {
      const text = hz ? hz / 1000 + ' kHz' : format.value === 'pcm16' ? '24 kHz' : '自动';
      return opt(hz, text + (i ? '' : ' · 推荐'), hz === preferred);
    }).join('');
    rate.disabled = rates.length === 1;
    panel.querySelector('#sampleRateField').setAttribute('aria-disabled', String(rate.disabled));
    panel.querySelector('#rateFixedTag').hidden = !rate.disabled;
    for (const { spec, input } of fields) {
      input.disabled = extraDisabled(spec, profile, model, format.value);
      input.closest('.extra-field').setAttribute('aria-disabled', String(input.disabled));
    }
  }

  function readExtra() {
    const extra = {};
    for (const { spec, input } of fields) {
      const value = input.value.trim();
      if (input.disabled || !value) continue;
      extra[spec.key] = spec.type === 'bool' ? value === 'true' :
        input.type === 'number' ? Number(value) : value;
    }
    return extra;
  }

  function describe() {
    const count = Object.keys(readExtra()).length;
    const label = rate.selectedOptions[0]?.textContent.split(' · ')[0];
    if (badge) badge.textContent = count ? '已设 ' + count + ' 项' : '全部默认';
    panel.querySelector('summary small').textContent = [
      format.value.toUpperCase(), label === '自动' ? '默认采样率' : label, count && '自定义参数',
    ].filter(Boolean).join(' · ');
  }
  format.oninput = updateFormat;
  rate.oninput = () => { preferred = Number(rate.value); };
  panel.oninput = describe;
  updateFormat();
  describe();
  if (format.disabled && rate.disabled && fields.every(({ input }) => input.disabled)) {
    const label = document.createElement('small');
    label.className = 'fixed-audio';
    label.textContent = '音频格式 · ' + panel.querySelector('summary small').textContent;
    panel.replaceWith(label);
  }

  return {
    read: () => ({ format: format.value, sample_rate: Number(rate.value), extra: readExtra() }),
    invalid() {
      const bad = fields.find(({ input }) => !input.disabled && !input.checkValidity());
      if (bad) panel.open = true;
      return bad?.spec.label;
    },
    // Keep unsupported preferences on the same service, never send them to preview.
    retainDisabled(draft, saved) {
      for (const { spec: { key }, input } of fields)
        if (input.disabled && saved.extra?.[key] != null) (draft.extra ??= {})[key] = saved.extra[key];
    },
  };
}
