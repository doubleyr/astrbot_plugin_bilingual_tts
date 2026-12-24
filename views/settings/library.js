import { state, syncState, textDrafts, viewState } from './store.js';
import {
  clipText,
  cloneProtocol,
  connectionName,
  controlsFor,
  effectiveProfile,
  impactedPlans,
  modelFor,
  providerFor,
  sharedModel,
  sourceKey,
  usesText,
} from './models.js';
import { builtinVoicesFor } from './presets.js';
import { $, esc, icon, opt } from './components.js';
import { bounded, bridge } from './bridge.js';
import { flushChanges, showConflict, snapshot } from './sync.js';
import { refresh } from './plans.js';
import { renderShelf } from './studio.js';
import { describeClip } from './analysis.js';
function openLibrary(visit = null) {
  const key = visit?.source || sourceKey(viewState.desk?.read?.() || state.voices[state.test.voice]);
  const box = document.createElement('dialog');
  box.id = 'cloneManager';
  box.setAttribute('aria-label', '音色管理');
  document.body.append(box);
  box.oncancel = e => {
    if (box.dataset.busy === 'true') e.preventDefault();
  };
  box.onclose = () => {
    box.querySelector('audio')?.pause();
    box.remove();
    $('#toneSelect')?.dispatchEvent(new Event('refreshlabel'));
  };
  box.onclick = e => {
    if (e.target !== box || box.dataset.busy === 'true') return;
    const r = box.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
  };
  const choices = [
    ...state.models.map((m) => ({ active_custom_tts_id: m.id })),
    ...state.providers.filter((p) => p.protocol).map((p) => ({ tts_provider_id: p.id })),
  ];
  const show = (id) => {
    const d = choices.find(v => sourceKey(v) === id) || choices[0] || {};
    cloneManager(box, d, choices, visit, show);
  };
  show(key);
  box.showModal();
}
function cloneManager(box, d, choices, visit, show) {
  const draftVoice = visit?.draft || viewState.desk?.read?.();
  const apply = sourceKey(d) && sourceKey(draftVoice) === sourceKey(d)
    ? visit?.apply || viewState.desk?.applyTone : null;
  if (apply) d = draftVoice;
  const protocol = cloneProtocol(d),
    source = sourceKey(d);
  const m = modelFor(d);
  const profile = effectiveProfile(d);
  const cloning = source ? profile?.cloning || 'none' : 'none';
  const needsText = usesText(protocol),
    cloud = cloning === 'cloud',
    instant = cloning === 'instant',
    unsupported = !!source && cloning === 'none';
  const hints = {
    cosy: '合成时发送录音和原文（必填），直接克隆声音；建议 3–10 秒清晰单人干声。',
    mimo: '合成时将录音发送至 MiMo VoiceClone，无需原文；建议清晰单人干声。',
    fish_audio: '合成时发送录音和原文（必填），直接克隆声音；建议 10–30 秒清晰单人录音。',
    minimax: '官方要求 10 秒至 5 分钟清晰单人 MP3/WAV 录音，无需原文；首次使用克隆音色可能收取克隆费。',
    openai: '官方要求参考音频和本人声明录音须来自同一人，每段不超过 60 秒。',
    elevenlabs: '需 ElevenLabs Starter 及以上付费订阅；官方建议 10 秒至 3 分钟清晰单人无噪音录音（超过 3 分钟可能降质），无需原文。',
    dashscope: '复刻音色与当前模型绑定（换模型需重新创建）；推荐 10–20 秒（5–60 秒内，采样率 ≥16 kHz），支持 CosyVoice 与 Qwen-Audio-TTS；cosyvoice-v3.5 仅支持复刻/设计音色。',
    stepfun: '官方要求 5–10 秒清晰单人 MP3/WAV 录音（stepaudio-2.5-tts 最短支持 3 秒）；原文选填（留空由官方自动识别）。',
    gpt_sovits: '推荐 3–10 秒清晰单人干声（超过 10 秒易截断），原文选填；api_v2 要求音频在服务端本地，仅本机部署可直接选用，远程服务请把服务端路径填到「音色 ID」。',
    volcengine: '火山豆包声音复刻需先在火山引擎控制台获取 S_ 开头的 Speaker ID，再填入「音色 ID」并选用 seed-icl-2.0 模型（录音要求 10–30 秒清晰干声）。',
    edge_tts: 'Edge TTS 不支持克隆，请切到「音色 ID」选官方内置音色。',
    azure: 'Azure 不支持自助克隆，请切到「音色 ID」选官方内置音色。',
    gemini: 'Gemini 不支持克隆，请切到「音色 ID」选预置音色。',
    deepseek: 'DeepSeek 不支持克隆，请切到「音色 ID」选 stella 或 tide。',
  };
  const guideHint =
    protocol === 'dashscope' && unsupported
      ? 'Qwen3-TTS 模型不支持声音复刻，请切换至「音色 ID」（如 Cherry）或改用 CosyVoice / Qwen-Audio-TTS 模型。'
      : hints[protocol] || '';
  const guideTitle = cloud ? '云端创建' : instant ? '即时克隆' : '不支持克隆';
  const label = (v) =>
    modelFor(v) ? connectionName(modelFor(v)) : providerFor(v)?.label || providerFor(v)?.id || '';
  let destination = 'AstrBot 托管';
  if (m) {
    if (m.protocol === 'edge_tts') {
      destination = '本机 edge-tts 库';
    } else {
      try {
        destination = new URL(m.base_url).origin;
      } catch {
        destination = '请核对连接地址';
      }
    }
  }
  box.innerHTML = `<div class="dialog-title"><h3>音色管理</h3><button class="icon" id="closeLibrary" aria-label="关闭音色管理">${icon('x')}</button></div>
 <div class="clone-card"><div class="dialog-body">
  <div class="library-top">
    <div class="tabs segments"><button id="clips">参考音频</button><button id="tones">音色 ID</button></div>
    ${visit ? `<span class="cut service-label" title="${esc(sharedModel(d))}">${esc(label(d))} · ${esc(sharedModel(d))}</span>`
      : choices.length ? `<div class="select-wrap"><select aria-label="语音服务" id="librarySource">${choices.map(o => opt(sourceKey(o), label(o), sourceKey(o) === source)).join('')}</select>${icon('down')}</div>`
      : '<small>尚未添加语音服务，可管理本地录音。</small>'}
  </div>
  <div class="library-grid">
   <section class="library-browser">
    <div class="library-filter"><input type="search" id="toneSearch" aria-label="搜索音色"><small id="toneCount"></small></div>
    <div id="toneList" tabindex="0" aria-label="音色列表"></div>
    <button id="archive" class="link" hidden></button>
   </section>
   <section class="library-detail">
    <div id="toneEdit" hidden></div>
    <section id="tonePanel">
     <label class="field" id="idField">音色 ID<input id="libraryValue" maxlength="200" placeholder="选择已有 ID 或直接输入" autocomplete="off"></label>
     <label class="field" id="archiveLabel" hidden>原服务不可用 · 仅可查看<input id="archiveId" readonly></label>
     <div class="tone-heading">
       <button class="link" id="resetTone">使用默认音色</button>
       <button class="btn soft" id="addTone">${icon('plus')}存为预设</button>
     </div>
     <small id="presetTitle"></small>
    </section>
    <section id="clipPanel">
     <input type="file" id="clipInput" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden>
     <label class="field">音频名称<input id="clipName" maxlength="80" placeholder="留空自动编号"></label>
     <button class="btn soft" id="uploadClip">${icon('plus')}上传音频</button>
     <small>MP3 或 WAV，最大 4 MiB。上传后保存在 AstrBot 主机。</small>
     <audio controls hidden preload="none" id="original"></audio>
    </section>
    ${source ? `<div class="clone-guide"><strong>${guideTitle}</strong><small>${esc(guideHint)}</small><small>${esc(destination)}</small></div>` : ''}
  <section id="cloneOptions" hidden>
   <strong id="clipTitle"></strong>
   <button type="button" id="inspectClip" class="btn soft">${icon('wave')}检查录音</button>
   <div id="audioReport" class="notice" hidden role="status"></div>
   ${!cloud && !unsupported ? '<label class="field">参考音频原文<textarea rows="3" maxlength="2000" id="referenceText" placeholder="逐字填写录音中说的话"></textarea></label><small>修改原文不影响已保存的声音。</small><button class="btn" id="saveText">保存原文</button>' : ''}
   ${unsupported ? '<small>当前语音服务或模型不支持直接克隆，可在此管理本地录音，或切换上方「音色 ID」选用可用音色。</small>' : ''}
   ${
     cloud
       ? `<label class="field">克隆音色名称<input id="cloneName" maxlength="80" placeholder="留空使用音频名称"></label>
    ${
      protocol === 'openai'
        ? `<label class="field">声明记录 ID<input id="consentId" placeholder="填写已有 ID 或上传下方录音" maxlength="200"></label>
    <div id="consentPanel">
     <label class="field">本人声明录音<div class="select-wrap"><select id="consentLang"><option value="zh">中文</option><option value="en">English</option></select>${icon('down')}</div></label>
     <small>请按 <a href="https://developers.openai.com/api/docs/guides/custom-voices" target="_blank" rel="noopener noreferrer">OpenAI 官方示例 ↗</a> 单独录制。</small>
     <input id="consentFile" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">
    </div>`
        : ''
    }
    ${
      protocol === 'stepfun'
        ? `<label class="field">参考音频原文（选填）<textarea rows="2" maxlength="500" id="stepfunText" placeholder="留空由阶跃星辰自动识别，填写可提升复刻准确度"></textarea></label>`
        : ''
    }
    ${
      protocol === 'elevenlabs'
        ? `<label class="key-reset"><input type="checkbox" id="elNoise"> 移除背景噪音（remove_background_noise）</label>`
        : ''
    }
    ${
      protocol === 'dashscope'
        ? `<label class="key-reset"><input type="checkbox" id="dsPreprocess"> 音频预处理（降噪与人声增强，enable_preprocess）</label>`
        : ''
    }
    <small>创建时会将录音发给「${esc(label(d))}」，返回的音色 ID 自动存为预设。</small>`
       : ''
   }
  </section>
   </section>
  </div>
 </div>
 <div class="tone-msg" role="status"></div>
 <div class="action">
   <small class="tone-fine"></small>
   <button class="btn primary" id="cloudCreate">创建云端音色</button>
   <button class="btn primary" id="toneApply">选用</button>
   <button class="btn" id="doneLibrary">完成</button>
 </div></div>`;
  const live = () => box.isConnected && input.isConnected;
  const q = (s) => box.querySelector(s),
    input = q('#libraryValue'),
    audio = q('#original'),
    list = q('#toneList'),
    edit = q('#toneEdit'),
    msg = q('.tone-msg');
  const known = new Set(choices.map(sourceKey));
  let archive = !source;
  let clips = (!visit && !unsupported) || !!d.sample_id,
    selected = apply ? d.sample_id || '' : '',
    useDefault = !!(apply && d.use_default_tone),
    busy = false;
  const search = q('#toneSearch');
  input.value = apply ? d.voice_id || '' : '';
  q('#doneLibrary').onclick = () => box.close();
  q('#resetTone').onclick = () => {
    useDefault = true;
    input.value = '';
    render();
  };
  q('#toneApply').onclick = () => {
    if (busy || !apply || q('#toneApply').disabled) return;
    const text = clips && (needsText || protocol === 'gpt_sovits') ? transcript().trim() : '';
    apply(clips ? '' : input.value.trim(), clips ? selected : '', text);
    box.close();
  };
  function stop() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio.hidden = true;
  }
  q('#closeLibrary').onclick = () => box.close();
  if (q('#librarySource')) q('#librarySource').onchange = e => {
    stop();
    show(e.target.value);
  };
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    if (e.target === q('#toneEdit input')) q('#editOK').click();
    else if (e.target === input && edit.hidden) q(apply ? '#toneApply' : '#addTone').click();
  };
  function showTextState() {
    if (!cloud && !unsupported && q('#saveText'))
      q('#saveText').textContent = textDrafts.has(selected) ? '保存原文 · 未保存' : '保存原文';
    q('.tone-fine').textContent = textDrafts.size
      ? '有 ' + textDrafts.size + ' 条原文尚未保存到库中。'
      : apply ? '选用后需保存声音。' : '素材修改自动保存。';
  }
  function buttons() {
    const chosen = state.library.find(t => t.mime && t.id === selected);
    const create = clips && cloud && chosen && edit.hidden;
    const canApply = !!apply && edit.hidden && (clips ? instant : !archive);
    const valid = clips ? chosen && (!needsText || transcript().trim()) : input.value.trim() || useDefault;
    q('#cloudCreate').disabled = busy;
    q('#cloudCreate').hidden = !create;
    q('#toneApply').hidden = !canApply;
    q('#toneApply').disabled = busy || !valid;
    q('#toneApply').textContent = clips ? '选用音频' : useDefault ? '选用默认音色' : '选用 ID';
    q('#doneLibrary').hidden = !!create || canApply;
    q('#doneLibrary').disabled = busy;
    q('#resetTone').hidden = !apply || archive;
    q('#resetTone').setAttribute('aria-pressed', String(useDefault));
    panel.hidden = !(clips && chosen && edit.hidden);
    q('.clone-guide')?.toggleAttribute('hidden', !clips);
    q('#clipTitle').textContent = chosen ? '已选 · ' + chosen.name : '';
    showTextState();
    box.dataset.busy = String(busy);
    q('#closeLibrary').disabled = busy;

    q('#addTone').disabled =
      archive ||
      busy ||
      !input.value.trim() ||
      state.library.some((t) => t.source === source && t.voice === input.value.trim());
    q('#uploadClip').disabled = busy;
  }
  const officialVoices = source
    ? builtinVoicesFor(controlsFor(d)?.protocol || '', sharedModel(d), m?.base_url || '')
    : [];
  function render() {
    edit.hidden = true;
    search.disabled = false;
    edit.replaceChildren();
    q('#tonePanel').hidden = clips;
    q('#archive').hidden = clips;
    search.placeholder = clips ? '搜索音频名称' : '搜索名称、语言或音色 ID';
    q('#clipPanel').hidden = !clips;
    for (const [id, on] of [
      ['#tones', !clips],
      ['#clips', clips],
    ]) {
      q(id).classList.toggle('on', on);
      q(id).setAttribute('aria-pressed', String(on));
    }
    const detached = state.library.filter((t) => !t.mime && !known.has(t.source));
    if (!detached.length && source) archive = false;
    q('#archive').hidden = clips || !source || !detached.length;
    q('#archive').textContent = archive ? '返回当前服务' : '查看失效服务的预设（' + detached.length + '）';
    q('#archiveLabel').hidden = !archive;
    q('#idField').hidden = q('#addTone').hidden = archive;
    q('#presetTitle').textContent = archive
      ? '失效服务的预设仍可改名或删除。'
      : useDefault
        ? '已选择当前服务的默认音色。'
        : officialVoices.length
          ? '可直接点选左侧官方内置音色（双击即选用），也可手填其他 ID 并存为预设。'
          : '预设只在当前语音服务下可用。';
    const term = search.value.trim().toLowerCase();
    const match = (t) =>
      !term || (t.name + ' ' + (t.voice || '') + ' ' + (t.tag || '')).toLowerCase().includes(term);

    if (clips || archive) {
      const pool = clips ? state.library.filter((t) => t.mime) : detached;
      const rows = pool.filter(match);
      q('#toneCount').textContent = term ? rows.length + ' / ' + pool.length : '共 ' + pool.length + ' 项';
      list.innerHTML =
        rows
          .map((t, idx) => {
            const active = clips ? selected === t.id : q('#archiveId').value === t.voice;
            return `<div class="option-row ${active ? 'selected' : ''}" data-kind="custom" data-idx="${idx}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${clips && textDrafts.has(t.id) ? '有未保存的原文 · ' : ''}${clips ? (t.mime === 'audio/wav' ? 'WAV' : 'MP3') + ' · ' + Math.ceil(t.size / 1024) + ' KB' : esc(t.voice)}</small></span></button>
    <div class="option-tools">${clips ? '<button class="icon listen" aria-label="试听原音">' + icon('play') + '</button>' : ''}
    <button class="icon rename" aria-label="重命名">${icon('pen')}</button><button class="icon trash" aria-label="删除">${icon('bin')}</button></div></div>`;
          })
          .join('') ||
        `<small class="tone-empty">${term ? '没有匹配的条目' : clips ? '暂无参考音频' : '暂无音色 ID'}</small>`;
      list.querySelectorAll('[data-kind="custom"]').forEach((row) => {
        const t = rows[Number(row.dataset.idx)];
        if (!t) return;
        row.querySelector('.option-main').onclick = () => {
          if (clips) changeClip(t.id);
          else q('#archiveId').value = t.voice;
          msg.textContent = '';
          render();
          if (clips && !panel.hidden && matchMedia('(max-width: 740px)').matches)
            panel.scrollIntoView({ block: 'nearest' });
        };
        row.querySelector('.rename').onclick = () => manage('rename', t);
        row.querySelector('.trash').onclick = () => manage('delete', t);
        if (clips)
          row.querySelector('.listen').onclick = () =>
            request({ action: 'read', id: t.id }, async (r) => {
              audio.src = 'data:' + r.mime + ';base64,' + r.audio;
              audio.hidden = false;
              audio.scrollIntoView({ block: 'nearest' });
              try {
                await audio.play();
              } catch {
                msg.textContent = '请点击播放器试听，或检查文件格式。';
              }
            });
      });
      buttons();
      return;
    }

    const customPool = state.library.filter((t) => t.source === source && !t.mime);
    const customRows = customPool.filter(match);
    const officialRows = officialVoices.filter(match);
    const totalPool = customPool.length + officialVoices.length;
    const totalMatched = customRows.length + officialRows.length;
    q('#toneCount').textContent = term ? totalMatched + ' / ' + totalPool : '共 ' + totalPool + ' 项';

    const curVal = input.value.trim();
    const parts = [];
    if (customRows.length) {
      if (officialRows.length) {
        parts.push(`<div class="tone-group-title"><span>我的收藏预设</span><small>${customRows.length}</small></div>`);
      }
      parts.push(
        customRows
          .map((t, idx) => {
            const active = curVal === t.voice;
            return `<div class="option-row ${active ? 'selected' : ''}" data-kind="custom" data-idx="${idx}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${esc(t.voice)}</small></span></button>
    <div class="option-tools"><button class="icon rename" aria-label="重命名">${icon('pen')}</button><button class="icon trash" aria-label="删除">${icon('bin')}</button></div></div>`;
          })
          .join('')
      );
    }
    if (officialRows.length) {
      parts.push(
        `<div class="tone-group-title"><span>官方内置音色</span><small>${officialRows.length} · 点击即选</small></div>`
      );
      parts.push(
        officialRows
          .map((t, idx) => {
            const active = curVal === t.voice;
            return `<div class="option-row builtin-row ${active ? 'selected' : ''}" data-kind="builtin" data-idx="${idx}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${esc(t.voice)}</small></span>${t.tag ? `<span class="tone-badge">${esc(t.tag)}</span>` : ''}</button></div>`;
          })
          .join('')
      );
    }
    list.innerHTML =
      parts.join('') ||
      `<small class="tone-empty">${term ? '没有匹配的条目' : '暂无音色 ID，可在右侧手动输入并存为预设'}</small>`;
    list.querySelectorAll('[data-kind="custom"]').forEach((row) => {
      const t = customRows[Number(row.dataset.idx)];
      if (!t) return;
      row.querySelector('.option-main').onclick = () => {
        input.value = t.voice;
        useDefault = false;
        msg.textContent = '';
        render();
      };
      row.querySelector('.option-main').ondblclick = () => {
        if (apply && !busy) {
          input.value = t.voice;
          useDefault = false;
          q('#toneApply').click();
        }
      };
      row.querySelector('.rename').onclick = () => manage('rename', t);
      row.querySelector('.trash').onclick = () => manage('delete', t);
    });
    list.querySelectorAll('[data-kind="builtin"]').forEach((row) => {
      const t = officialRows[Number(row.dataset.idx)];
      if (!t) return;
      const btn = row.querySelector('.option-main');
      btn.onclick = () => {
        input.value = t.voice;
        useDefault = false;
        msg.textContent = '';
        render();
      };
      btn.ondblclick = () => {
        if (apply && !busy) {
          input.value = t.voice;
          useDefault = false;
          q('#toneApply').click();
        }
      };
    });
    buttons();
  }

  async function request(body, done, prepare) {
    if (busy) return;
    const exclusive = body.action === 'delete' || body.action === 'clone';
    if (
      exclusive &&
      (syncState.failed || syncState.saving || syncState.deleting || snapshot() !== syncState.baseline)
    ) {
      msg.textContent = '请先完成顶部的配置保存，再继续操作。';
      msg.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (exclusive) body.revision = syncState.revision;
    if (body.action === 'delete') syncState.deleting = true;
    busy = true;
    buttons();
    msg.textContent =
      body.action === 'upload'
        ? '正在上传…'
        : body.action === 'clone'
          ? '正在检查录音并创建音色，请勿重复提交…'
          : body.action === 'preset'
            ? '正在保存预设…'
            : '';
    q('.dialog-body').inert = true;
    try {
      if (prepare) await prepare();
      if (!live()) return;
      const r = await bounded(bridge.apiPost('library', body), body.action === 'clone' ? 105000 : 35000);
      if (!live()) return;
      if (r?.conflict) {
        showConflict();
        msg.textContent = '设置已更新，本次操作已取消。';
        return;
      }
      if (!r || r.error) throw Error(r?.error || '未收到操作结果');
      if (r.revision) syncState.revision = r.revision;
      if (r.items) {
        state.library = r.items;
        $('#libraryWarning').hidden = true;
      }
      if (r.delete_failed) {
        if (r.detached && done) await done(r);
        msg.textContent = (r.detached ? '已解除声音引用。' : '') + '音色库删除失败，检查存储后可再次删除。';
        return;
      }
      if (done) await done(r);
    } catch (e) {
      msg.textContent =
        body.action === 'clone'
          ? (e.message || '创建失败').replace('请重试', '请核对结果') +
            '。若请求已提交，请先查语音服务后台，避免重复创建。'
          : e.message || '操作失败，请重试';
    } finally {
      if (body.action === 'delete') {
        syncState.deleting = false;
        flushChanges();
      }
      busy = false;
      q('.dialog-body').inert = false;
      buttons();
      if (msg.textContent && live()) msg.scrollIntoView({ block: 'nearest' });
    }
  }
  function manage(action, t = {}) {
    const users = t.mime ? state.voices.filter((v) => v.sample_id === t.id) : [];
    const affected = impactedPlans(users);
    const impact = t.mime
      ? (users.length
          ? `<p>以下声音需要重选音色：${users.map((v) => esc(v.name)).join('、')}。关联的 ${affected.length} 个方案暂不发声，其他设置保留。</p>`
          : '') + ((visit?.draft || viewState.desk?.read?.())?.sample_id === t.id ? '<p>当前草稿也需要重选音色。</p>' : '')
      : '<p>仅移除本地预设。已保存的声音仍使用原 ID，云端音色不会删除。</p>';
    msg.textContent = '';
    edit.hidden = false;
    search.disabled = true;
    buttons();
    const del = action === 'delete';
    edit.innerHTML =
      (del
        ? `<p>确定删除「${esc(t.name)}」？</p>${impact}`
        : '<input maxlength="80" placeholder="输入名称" aria-label="名称">') +
      `<div class="gather"><button class="btn" id="editCancel">取消</button><button class="btn ${del ? 'danger' : 'primary'}" id="editOK">${del ? '删除' : '保存'}</button></div>`;
    if (!del) {
      const name = q('#toneEdit input');
      name.value = t.name || '';
      name.placeholder = t.mime ? '留空自动编号（如 音频1）' : '留空自动编号（如 音色1）';
      name.select();
    }
    edit.scrollIntoView({ block: 'nearest' });
    q('#editCancel').onclick = render;
    q('#editOK').onclick = () =>
      request(
        {
          action,
          id: t.id || '',
          name: q('#toneEdit input')?.value.trim(),
          source: t.source || source,
          voice: t.mime ? '' : t.voice || input.value.trim(),
        },
        () => {
          if (del) {
            stop();
            if (selected === t.id) changeClip('');
            if (archive) q('#archiveId').value = '';
            else if (!t.mime && input.value.trim() === t.voice) input.value = '';
            if (t.mime) {
              if (!state.library.some((item) => item.id === t.id)) textDrafts.delete(t.id);
              const clear = (v) => {
                if (v?.sample_id !== t.id) return;
                delete v.sample_id;
                delete v.sample_text;
                v.tone_missing = true;
              };
              users.forEach(clear);
              const draft = visit?.draft || viewState.desk?.read?.();
              draft?.drafts?.forEach(clear);
              if (draft?.sample_id === t.id) {
                clear(draft);
                $('#toneSelect')?.dispatchEvent(new Event('missing'));
              }
              affected.forEach(refresh);
              renderShelf();
              flushChanges();
            }
            msg.textContent = '已删除「' + t.name + '」';
          }
          render();
        }
      );
  }
  q('#archive').onclick = () => {
    search.value = '';
    archive = !archive;
    msg.textContent = '';
    render();
  };
  q('#addTone').onclick = () => manage('preset');
  q('#tones').onclick = () => {
    search.value = '';
    clips = false;
    stop();
    msg.textContent = '';
    render();
  };
  q('#clips').onclick = () => {
    search.value = '';
    clips = true;
    msg.textContent = '';
    render();
  };
  search.oninput = () => { list.scrollTop = 0; render(); };
  input.oninput = () => { useDefault = false; render(); };
  q('#uploadClip').onclick = () => q('#clipInput').click();
  q('#clipInput').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    if (!/\.(mp3|wav)$/i.test(file.name) || !file.size || file.size > 4194304) {
      msg.textContent = '请选择不超过 4 MiB 的 MP3 或 WAV 文件';
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      msg.textContent = '文件读取失败';
    };
    reader.onload = () => {
      if (!live()) return;
      request(
        { action: 'upload', name: q('#clipName').value.trim(), audio: reader.result.split(',')[1] },
        (r) => {
          search.value = '';
          changeClip(r.id);
          q('#clipName').value = '';
          stop();
          render();
          msg.textContent = '已上传并选中';
          if (clips && !panel.hidden && matchMedia('(max-width: 740px)').matches)
          panel.scrollIntoView({ block: 'nearest' });
        }
      );
    };
    reader.readAsDataURL(file);
  };
  const panel = q('#cloneOptions');
  if (!cloud && !unsupported && !needsText && source) {
    const extra = document.createElement('details');
    extra.innerHTML =
      protocol === 'gpt_sovits'
        ? '<summary>可选 · 填写参考音频原文（建议填写以提升效果）</summary>'
        : '<summary>可选 · 管理其他模型使用的原文</summary>';
    while (panel.children.length > 3) extra.append(panel.children[3]);
    panel.append(extra);
  }
  if (protocol === 'openai') {
    q('#consentId').oninput = () => (q('#consentPanel').hidden = !!q('#consentId').value.trim());
  }
  const transcript = () => {
    if (textDrafts.has(selected)) return textDrafts.get(selected);
    const item = state.library.find((t) => t.id === selected && t.mime);
    return item ? clipText(item, visit?.draft || d) : '';
  };
  if (!cloud && !unsupported && q('#referenceText')) {
    q('#referenceText').value = transcript();
    q('#referenceText').oninput = (e) => {
      if (!selected) return;
      const item = state.library.find((t) => t.id === selected && t.mime);
      if (item && e.target.value === clipText(item, visit?.draft || d)) textDrafts.delete(selected);
      else textDrafts.set(selected, e.target.value);
      buttons();
    };
    q('#saveText').onclick = () => saveText();
  }
  function saveText() {
    const text = q('#referenceText').value.trim();
    return request({ action: 'transcript', id: selected, text }, () => {
      textDrafts.delete(selected);
      render();
      msg.textContent = text ? '原文已保存' : '已清除库内原文';
    });
  }
  function changeClip(id) {
    if (selected === id) return;
    selected = id;
    q('#audioReport').hidden = true;
    stop();
    if (!cloud && !unsupported && q('#referenceText')) q('#referenceText').value = transcript();
    if (cloud) {
      q('#cloneName').value = '';
      if (protocol === 'openai') {
        q('#consentId').value = '';
        q('#consentFile').value = '';
        q('#consentPanel').hidden = false;
      }
      if (protocol === 'stepfun' && q('#stepfunText')) {
        q('#stepfunText').value = transcript();
      }
      if (q('#elNoise')) q('#elNoise').checked = false;
      if (q('#dsPreprocess')) q('#dsPreprocess').checked = false;
    }
  }
  function checkLength(file) {
    return new Promise((resolve, reject) => {
      const a = new Audio(),
        url = URL.createObjectURL(file);
      const end = (ok) => {
        clearTimeout(timer);
        a.removeAttribute('src');
        a.load();
        URL.revokeObjectURL(url);
        ok ? resolve() : reject(Error('录音时长不符合当前模型要求或无法读取，请检查文件'));
      };
      const timer = setTimeout(() => end(false), 7000);
      a.onloadedmetadata = () => {
        const dur = a.duration;
        if (protocol === 'minimax') end(dur >= 10 && dur <= 300);
        else if (protocol === 'elevenlabs') end(dur >= 1 && dur <= 180);
        else if (protocol === 'dashscope') end(dur >= 5 && dur <= 60);
        else if (protocol === 'stepfun') end(dur >= 3 && dur <= 15);
        else end(dur > 0 && dur <= 60);
      };
      a.onerror = () => end(false);
      a.preload = 'metadata';
      a.src = url;
    });
  }
  async function createClone() {
    if (busy || !selected) return;
    const fail = (text) => {
      msg.textContent = text;
      msg.scrollIntoView({ block: 'nearest' });
    };
    const body = {
      action: 'clone',
      source,
      protocol,
      id: selected,
      name: q('#cloneName').value.trim(),
    };
    const consentFile = q('#consentFile')?.files[0];
    if (protocol === 'openai') {
      body.consent = q('#consentId').value.trim();
      if (!body.consent && (!consentFile || consentFile.size > 4194304))
        return fail('请提供声明记录 ID 或不超过 4 MiB 的本人声明录音。');
      body.language = q('#consentLang').value;
    }
    if (protocol === 'stepfun' && q('#stepfunText')?.value.trim()) {
      body.sample_text = q('#stepfunText').value.trim();
    }
    if (protocol === 'elevenlabs' && q('#elNoise')?.checked) {
      body.remove_background_noise = true;
    }
    if (protocol === 'dashscope' && q('#dsPreprocess')?.checked) {
      body.enable_preprocess = true;
    }
    await request(
      body,
      (r) => {
        if (!r.voice) throw Error('未返回云端音色 ID，请先核对语音服务后台');
        input.value = r.voice;
        search.value = '';
        useDefault = archive = false;
        clips = false;
        stop();
        render();
        msg.textContent = r.unsaved
          ? '已创建，但保存预设失败。请记下音色 ID：' + r.voice
          : '已创建并保存为预设。';
      },
      async () => {
        const ref = await bounded(bridge.apiPost('library', { action: 'read', id: selected }));
        if (!ref?.audio) throw Error(ref?.error || '无法读取参考音频，请刷新后重试');
        const bin = Uint8Array.from(atob(ref.audio), (c) => c.charCodeAt(0));
        await checkLength(new Blob([bin], { type: ref.mime }));
        if (protocol === 'openai' && !body.consent) {
          await checkLength(consentFile);
          body.recording = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = () => reject(Error('无法读取声明录音'));
            reader.readAsDataURL(consentFile);
          });
        }
      }
    );
  }
  q('#inspectClip').onclick = () =>
    request({ action: 'read', id: selected }, async (r) => {
      const out = q('#audioReport');
      out.hidden = false;
      out.textContent = '正在本机检查录音…';
      try {
        const bytes = Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0));
        const ctx = new OfflineAudioContext(1, 1, 16000);
        const decoded = await bounded(ctx.decodeAudioData(bytes.buffer), 10000);
        if (!live()) return;
        out.textContent = describeClip(decoded, protocol);
      } catch {
        out.textContent = '浏览器无法分析此文件。可尝试转为标准 WAV 后再上传。';
      }
      out.scrollIntoView({ block: 'nearest' });
    });
  q('#cloudCreate').onclick = createClone;
  render();
  request({ action: 'list' }, () => {
    for (const id of textDrafts.keys()) if (!state.library.some((t) => t.id === id)) textDrafts.delete(id);
    if (!cloud && !unsupported && q('#referenceText')) {
      if (!selected && !visit && textDrafts.size) selected = textDrafts.keys().next().value;
      q('#referenceText').value = transcript();
    }
    render();
  });
}

export { openLibrary };
