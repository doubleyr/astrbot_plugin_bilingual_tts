import { esc, icon, message, opt } from './components.js';
import { toneName } from './voice-search.js';
import { sharedVoice } from './tone-action.js';
import { previewVoice } from './tones.js';
import { playbackSpeed } from './tuning-scale.js';
import { bounded, bridge } from './bridge.js';
import { viewState } from './store.js';
import { makeClip } from './preview-audio.js';
import { endSample, transport, waveform } from './player.js';

export const status = p => ({ draft: '草稿', disabled: '已停用', enabled: '已启用' })[p.status];
const join = values => values.filter(Boolean).join(' · ');
const shortId = id => id.length > 22 ? id.slice(0, 8) + '…' + id.slice(-7) : id;
const suffix = row => row.duplicate ? '…' + (row.id || row.clip.id).slice(-6) : '';
const kind = row => row.clip ? '克隆音色' : row.kind;
const plans = row => row.users.map(p => p.name).join('、');
export const button = (op, symbol, label, style = 'btn') =>
  `<button type="button" class="${style}" data-op="${op}">${symbol ? icon(symbol) : ''}${label}</button>`;
const tool = (op, symbol, title) =>
  `<button type="button" class="icon" title="${title}" aria-label="${title}" data-op="${op}">${icon(symbol)}</button>`;

function action(row, choice, inline = false) {
  if (row.missing) return '';
  let op = 'edit', symbol = 'plus', label = '添加到我的声音';
  if (choice?.kind === 'path') {
    symbol = 'pen';
    label = '填写路径';
  } else if (row.clip && (!choice || choice.kind === 'unsupported')) {
    op = choice ? 'bindings' : 'services';
    symbol = 'server';
    label = choice ? '选择服务' : '添加服务';
  } else if (row.clip && !choice?.tone) {
    const cloud = choice?.kind === 'cloud';
    op = cloud ? 'clone' : 'transcript';
    symbol = cloud ? 'mic' : 'pen';
    label = cloud ? '云端创建' : '录音原文';
  }
  if (!inline) return button(op, symbol, label, 'btn primary tone-action');
  return `<button type="button" class="row-action" data-op="${op}" aria-label="${label} · ${esc(row.name)}">
    <span>${icon(symbol)}${label}</span></button>`;
}

function description(row, options = []) {
  if (row.staleFavorite) return join([row.service.name, '请到「在线搜索」重新查找']);
  if (row.missing) return '原服务不可用';
  if (row.voice) return join([row.tone?.name || toneName(row.voice), row.service?.name,
    row.service?.profile.speed && playbackSpeed(row.service.profile, row.voice.speed) + '×']);
  if (row.clip) {
    const format = row.clip.mime === 'audio/wav' ? 'WAV' : 'MP3';
    return join(['克隆音色', options.length === 1 ? options[0].label : format, suffix(row)]);
  }
  return join([row.service.name, row.languages.slice(0, 2).join(' / '), row.gender, suffix(row)]);
}

function favoriteButton(name, active) {
  const label = active ? '取消收藏' : '收藏';
  return `<button type="button" class="icon tone-star" data-op="favorite" aria-pressed="${!!active}"
    title="${label}" aria-label="${label} · ${esc(name)}">${icon('star')}</button>`;
}

// Only recordings and provider samples have a one-tap play button. A
// synthesis always needs the explicit action in the audition controls.
function sampleShortcut(key, name, recording) {
  const label = recording ? '播放原声' : '播放样音';
  return `<button type="button" class="tone-hear" data-op="hear" data-key="${esc(key)}"
    title="${label}" aria-label="${label} · ${esc(name)}" aria-pressed="false">
    ${icon('play')}${icon('pause')}</button>`;
}

export function renderRow(row, index, { options, choice, current }) {
  const used = row.voice ? row.missing ? '待配置' : plans(row) || '未使用'
    : row.family.length ? row.family.length + ' 个声音' : '';
  const id = row.id && row.id !== row.name && !row.duplicate ? `<span class="row-id"> · ${esc(shortId(row.id))}</span>` : '';
  const badge = row.voice ? 'assignment' + (row.users.length && !row.missing ? ' used' : '') : 'usage-count';
  const tag = row.tag ? `<small class="cut tone-tag">${esc(row.tag)}</small>` : '';
  const usage = used ? `<small class="cut ${badge}" title="${esc(used)}">${esc(used)}</small>` : '';
  return `<div class="tone-row" data-index="${index}" aria-current="${current}">
    ${row.clip || row.preview ? sampleShortcut(row.key, row.name, !!row.clip) : ''}
    <button type="button" class="tone-pick" data-op="select" aria-pressed="${current}"
      title="${esc(join([row.name, row.id || row.clip?.id]))}">
      <span class="row-title"><strong class="cut">${esc(row.name)}</strong>${tag}${usage}</span>
      <small class="cut row-caption">${esc(description(row, options))}${id}</small>
    </button>
    ${row.voice ? '' : favoriteButton(row.name, row.favorite)}
    ${row.clip && !choice?.tone ? action(row, choice, true) : ''}
    <button type="button" class="row-action tone-more${row.voice ? ' voice-more' : ''}" data-op="details" aria-label="查看${esc(row.name)}详情">
      <span>${icon('more')}</span></button>
  </div>`;
}

function params(row) {
  const v = previewVoice(row.voice);
  const signed = n => n > 0 ? '+' + n : n;
  return [['语速', v.speed && v.speed + '×'], ['音量', v.volume != null && signed(v.volume) + ' dB'],
    ['音调', v.pitch != null && signed(v.pitch)], ['格式', v.format?.toUpperCase()]]
    .filter(([, value]) => value || value === 0);
}

export function tuning(row) {
  return join(params(row).filter(([name]) => name !== '格式')
    .map(([name, value]) => name === '音调' ? '音调 ' + value : value));
}

export async function copyId(btn) {
  const span = btn.querySelector('span');
  try {
    await navigator.clipboard.writeText(span.textContent);
    btn.querySelector('svg').outerHTML = icon('check');
    btn.title = '已复制';
  } catch {
    if (!btn.isConnected) return;
    window.getSelection().selectAllChildren(span);
    btn.title = '请手动复制';
    message('已选中音色 ID，请手动复制。');
  }
}

function voiceInfo(row) {
  const { tone, service } = row;
  const sourceId = tone?.id || (tone && suffix(tone));
  const source = tone ? `<button type="button" class="source-tone" data-op="parent">
    <small>源音色</small><strong class="cut" title="${esc(tone.id || tone.name)}">${esc(tone.name)}${sourceId && sourceId !== tone.name ? `<small> · ${esc(sourceId)}</small>` : ''}</strong>
    <small>${kind(tone)}</small>${icon('right')}</button>` :
    `<div class="source-tone"><small>源音色</small><strong class="cut">${esc(toneName(row.voice) || '待选音色')}</strong></div>`;
  const values = service ? params(row) : [];
  return `<section class="tone-info tone-paper">
    <div class="tone-heading-row">
      <div class="fill"><h3 class="cut" title="${esc(row.name)}">${esc(row.name)}</h3>
        <small class="cut">${esc(join([service?.name, service?.model || (service && '默认模型')]))}</small></div>
      ${tool('copy', 'copy', '复制为新声音')}${tool('delete', 'bin', '删除声音')}
    </div>
    ${source}
    ${values.length ? `<div class="voice-values">${values.map(([name, value]) =>
      `<div><small>${name}</small><strong>${esc(value)}</strong></div>`).join('')}</div>` : ''}
    ${row.missing ? '<p class="tone-warning">需要重新配置语音服务或音色。</p>' : ''}
    <div class="voice-actions">
      ${button('edit', 'pen', '编辑声音')}
      <button type="button" class="btn primary" data-op="use" ${row.missing ? 'disabled' : ''}>${icon('layers')}用于方案</button>
    </div>
  </section>`;
}

function samplePlayer(recording) {
  return `<div class="sample-player">
    ${button('sample', 'play', recording ? '播放原声' : '播放样音', 'link')}${waveform}
    <small role="status"></small></div>`;
}

export function cloneSelector(row, choice) {
  return `<div class="select-wrap"><select aria-label="克隆服务" data-service>
    ${row.bindings.map(({ service, label }) => opt(service.key, service.name + ' · ' + label, service === choice.service)).join('')}
    </select>${icon('down')}</div>`;
}

function recordingLinks(row, choice) {
  // Only count saved voices that actually reference this recording.
  const used = new Set(row.family.map(v => v.service?.key).filter(Boolean));
  return `<details class="recording-links">
    <summary><span>${icon('link')}服务关联</span>
      <span>${used.size ? '已关联 ' + used.size + ' 个服务' : '尚未关联服务'}${icon('right')}</span></summary>
    ${row.bindings.map(({ service, label }) => `<button type="button" data-binding="${esc(service.key)}"
        aria-pressed="${choice.service === service}">
      <span class="fill"><strong class="cut">${esc(service.name)}</strong>
        <small class="cut">${esc(service.model || '默认模型')}</small></span>
      <small>${used.has(service.key) ? '已关联 · ' : ''}${esc(label)}</small>
      ${choice.service === service ? icon('check') : icon('right')}</button>`).join('')}
    ${button('services', 'server', '管理语音服务', 'link')}
  </details>`;
}

export function detailHeader(row, choice, selectorInPlayer = false) {
  if (row.voice) return voiceInfo(row);
  const item = row.clip || row.preset;
  const manage = item?.id ? `<details class="tone-menu">
    <summary class="icon" aria-label="更多操作" title="更多操作">${icon('more')}</summary>
    <div>${button('rename', 'pen', '改名', 'link')}${button('remove', 'bin', '删除', 'link')}</div>
  </details>` : '';
  const account = sharedVoice(row);
  const media = row.clip || row.preview ? samplePlayer(!!row.clip) : '';
  const options = choice && !selectorInPlayer ? `<div class="clone-options">${cloneSelector(row, choice)}</div>` : '';
  const caption = row.clip ? `<span class="recording-caption">${row.clip.mime === 'audio/wav' ? 'WAV' : 'MP3'} ·
    <button type="button" data-op="transcript" title="编辑录音原文">${row.clip.transcript ? '已填写原文' : '未填原文'}${icon('pen')}</button>
  </span>` : esc(description(row));
  return `<section class="tone-info tone-paper">
    <div class="tone-heading-row">
      <div class="fill"><div class="gather"><h3 class="cut" title="${esc(row.name)}">${esc(row.name)}</h3><span class="tone-kind">${kind(row)}</span></div>
        <small class="cut">${caption}</small></div>
      ${manage}${action(row, choice)}
    </div>
    ${row.note ? `<small class="tone-note">${esc(row.note)}</small>` : ''}
    ${row.id ? `<button type="button" class="tone-code" data-op="copyId" aria-label="复制音色 ID" title="${esc(row.id)}">
      <span>${esc(row.id)}</span>${icon('copy')}</button>` : ''}
    ${account ? button('join', 'plus', '加入 ElevenLabs 账号', 'link online-add-account') : ''}
    ${media}${options}${row.clip ? recordingLinks(row, choice) : ''}
  </section>`;
}

export function related(row) {
  const rows = row.voice ? row.users : row.family;
  const title = row.voice ? '使用此声音的方案' : '基于此音色的声音';
  const empty = row.voice ? '尚未使用' : '尚未创建';
  return `<section class="tone-family tone-paper">
    <div class="tone-heading-row"><strong>${title} <small>${rows.length}</small></strong>
      ${rows.length ? '' : `<small class="empty-related">${row.voice ? '' : icon('sliders')}${empty}</small>`}</div>
    ${rows.map((item, i) => row.voice
      ? `<button type="button" class="relative" data-plan="${item.id}">${icon('layers')}
           <strong class="cut">${esc(item.name)}</strong><small>${status(item)}</small>${icon('right')}</button>`
      : `<div class="relative">
          <button type="button" class="child-voice" data-child="${i}">${icon('branch')}
            <span class="fill"><strong class="cut">${esc(item.name)}</strong>
              <small class="cut">${esc(join([item.service?.name, tuning(item)]))}</small></span>
            ${item.users.length ? `<small class="cut" title="${esc(plans(item))}">${esc(plans(item))}</small>` : ''}
          </button>
          <button type="button" class="row-action" data-tune="${item.index}" aria-label="编辑 · ${esc(item.name)}">
            <span>${icon('pen')}编辑</span></button>
        </div>`).join('')}
  </section>`;
}

// Listen to the supplier sample or original recording, never a synthesized take.
// Loading is explicit, and the same transport arbitrates both kinds of playback.
export function mountSample(root, row) {
  const box = root.querySelector('.sample-player');
  if (!box) return;
  const btn = box.querySelector('button');
  const note = box.querySelector('[role=status]');
  const label = btn.innerHTML;
  let take, onIdle, disposed = false;
  const busy = () => btn.disabled || audio.playing || audio.paused;
  function fail() {
    // Only discard invalid media. A blocked autoplay can reuse the downloaded audio.
    if (take && audio.failed) {
      endSample();
      URL.revokeObjectURL(take.url);
      take = null;
    }
    note.textContent = row.clip ? '原声无法播放，请重试。' : '样音无法播放，请重试。';
    if (!box.getClientRects().length) message(note.textContent);
  }
  function syncButtons() {
    const pause = document.getElementById('pauseSample');
    if (pause) pause.hidden = disposed || !audio.playing;
    for (const play of document.querySelectorAll('.tone-hear[data-key="' + CSS.escape(row.key) + '"]')) {
      play.disabled = btn.disabled;
      play.setAttribute('aria-pressed', String(audio.playing));
      play.title = audio.playing ? '暂停' : audio.paused ? '继续' : row.clip ? '播放原声' : '播放样音';
      play.setAttribute('aria-label', play.title + ' · ' + row.name);
    }
  }
  function update() {
    btn.innerHTML = audio.playing ? icon('pause') + '暂停' : label;
    syncButtons();
    if (!disposed && onIdle && !busy()) onIdle();
  }
  const audio = transport(box, update, fail);
  box.querySelector('input').setAttribute('aria-label', row.clip ? '原声进度' : '样音进度');
  btn.onclick = async () => {
    note.textContent = '';
    if (take) return audio.play(take);
    endSample();
    const generation = viewState.generation;
    const body = row.clip ? { action: 'read', id: row.clip.id } :
      { action: 'preview_sample', source: row.service.key, url: row.preview };
    btn.disabled = true;
    syncButtons();
    btn.textContent = '加载中…';
    try {
      const data = await bounded(bridge.apiPost('library', body), 22000);
      if (disposed || !box.isConnected || generation !== viewState.generation) return;
      if (!data?.audio) throw Error();
      const clip = makeClip({ audio_base64: data.audio, mime: data.mime || 'audio/mpeg' }, row, '样音');
      take = { clip, url: URL.createObjectURL(clip.blob) };
      audio.play(take);
    } catch {
      if (!disposed && generation === viewState.generation) fail();
    } finally {
      btn.disabled = false;
      update();
    }
  };
  return {
    node: box, id: row.clip?.id, syncButtons,
    whenIdle(refresh) {
      if (busy()) onIdle = refresh;
      else refresh();
    },
    dispose() {
      disposed = true;
      btn.disabled = false;
      audio.dispose();
      syncButtons();
      if (take) URL.revokeObjectURL(take.url);
    },
  };
}
