import { icon, opt } from './components.js';

const ratesFor = (profile, format) =>
  profile.format_rates?.[format] ?? (profile.fixed?.includes(format) ? [0] : profile.rates);
export function audioValues(profile, v) {
  if (!profile) return {};
  const format = profile.formats.includes(v.format) ? v.format : profile.formats[0];
  const rates = ratesFor(profile, format);
  return { format, sample_rate: rates.includes(v.sample_rate) ? v.sample_rate : rates[0] };
}
export function audioFields(profile, v) {
  const { format } = audioValues(profile, v);
  const formats = profile.formats
    .map((f, i) => opt(f, f.toUpperCase() + (i ? '' : ' · 推荐'), f === format))
    .join('');
  const fmtFixed = profile.formats.length === 1;
  return `<div class="audio-pair">
    <label class="field" aria-disabled="${fmtFixed}"><span>音频格式${fmtFixed ? ' <small>固定</small>' : ''}</span><div class="select-wrap">
      <select id="audioFormat" ${fmtFixed ? 'disabled' : ''}>${formats}</select>${icon('down')}</div></label>
    <label class="field" id="sampleRateField"><span>采样率 <small id="rateFixedTag" hidden>固定</small></span><div class="select-wrap">
      <select id="sampleRate"></select>${icon('down')}</div></label>
  </div>`;
}
export function bindAudio(root, profile, v) {
  const format = root.querySelector('#audioFormat');
  const rate = root.querySelector('#sampleRate');
  const rateField = root.querySelector('#sampleRateField');
  const rateTag = root.querySelector('#rateFixedTag');
  let preferred = audioValues(profile, v).sample_rate;
  function update() {
    const rates = ratesFor(profile, format.value);
    rate.innerHTML = rates
      .map((hz, i) => {
        const text = hz ? hz / 1000 + ' kHz' : format.value === 'pcm16' ? '24 kHz' : '自动';
        return opt(hz, text + (i ? '' : ' · 推荐'), hz === preferred);
      })
      .join('');
    rate.disabled = rates.length === 1;
    if (rateField) rateField.setAttribute('aria-disabled', String(rate.disabled));
    if (rateTag) rateTag.hidden = !rate.disabled;
  }
  format.oninput = update;
  rate.oninput = () => {
    preferred = Number(rate.value);
  };
  update();
}
