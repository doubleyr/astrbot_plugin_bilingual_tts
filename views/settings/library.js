import { pages, state, syncState, textDrafts, viewState } from './store.js';
import {
  clipText,
  cloneProtocol,
  connectionName,
  controlsFor,
  impactedPlans,
  modelFor,
  modelUsers,
  providerFor,
  sharedModel,
  sourceKey,
  usesText,
} from './models.js';
import { $, action, confirmRemoval, dialog, esc, icon } from './components.js';
import { bounded, bridge } from './bridge.js';
import { flushChanges, showConflict, snapshot } from './sync.js';
import { refresh } from './plans.js';
import { renderShelf } from './studio.js';
import { detachConnection } from './voices.js';
import { editHost, editModel, openConnectionPicker } from './connections.js';
import { describeClip } from './analysis.js';
function clonePage(key) {
  const choices = [
    ...state.models.map((m) => ({ active_custom_tts_id: m.id })),
    ...state.providers.filter((p) => p.protocol).map((p) => ({ tts_provider_id: p.id })),
  ];
  const d = choices.find((v) => sourceKey(v) === key) || choices[0] || {};
  cloneManager(d, controlsFor(d) || {}, choices);
}
function cloneManager(d, controls, choices) {
  const protocol = cloneProtocol(d),
    source = sourceKey(d);
  const m = modelFor(d),
    host = providerFor(d);
  const needsText = usesText(protocol),
    cloud = ['minimax', 'openai'].includes(protocol);
  const hints = {
    cosy: '选择后填写原文。试听和合成时将音频及原文发送至 CosyVoice2 接口，建议使用 8–10 秒录音。',
    mimo: '试听和合成时将参考音频发送到当前 MiMo 接口，使用 VoiceClone 模型。',
    fish_audio: '选择后填写原文。试听和合成时将音频及原文发送给 Fish Audio，建议 10–30 秒清晰单人录音。',
    minimax:
      'MiniMax 需要 10 秒至 5 分钟录音。首次调用合成（含插件试听）可能收取克隆费，未使用的音色可能在 7 天后过期。',
    openai:
      '需要已开通自定义音色的账户、支持该接口的服务和同一人的授权录音。参考音频建议 10–60 秒，至少 5 秒有效语音和 15 个转写词元。',
  };
  const box = document.createElement('div');
  box.id = 'cloneManager';
  box.setAttribute('aria-label', '音色管理');
  const label = (v) =>
    modelFor(v) ? connectionName(modelFor(v)) : providerFor(v)?.label || providerFor(v)?.id || '';
  const currentLabel = source ? label(d) : '请选择供应商';
  const count = source ? state.voices.filter((o) => sourceKey(o) === source).length : 0;
  let destination = 'AstrBot 后台连接';
  if (m) {
    try {
      destination = new URL(controls.base_url).origin;
    } catch {
      destination = '请核对连接地址';
    }
  }
  box.innerHTML = `<div class="heading"><h2>音色管理</h2>${viewState.toneVisit ? `<a class="btn soft" href="#/${viewState.toneVisit.page}" id="returnVoice">${icon('left')}返回${pages[viewState.toneVisit.page]}</a>` : ''}</div>
 <div class="clone-card"><div class="dialog-body">
  <div class="field connection">
   <div class="source-label"><label>供应商</label><button type="button" id="cloneAddModel" class="link">${icon('plus')}接入新 API</button></div>
   <div class="sound">
    <button type="button" class="select fill ${!source ? 'unfilled' : ''}" id="cloneSourceBtn" aria-haspopup="dialog">
     <span class="miniwave">${icon(m ? 'server' : 'layers')}</span>
     <span class="cut">${esc(currentLabel)}</span>
     ${source ? `<small>${esc(sharedModel(d) || '')}</small>` : ''}
     ${icon('down')}
    </button>
    ${m ? action('cloneModify', 'pen', '编辑共享连接') : host ? action('cloneModify', 'pen', '设置供应商模型') : ''}
   </div>
   <small>${source ? esc(sharedModel(d) || '默认模型') + ' · ' + count + ' 个声音共用连接' + (host ? ' · AstrBot 后台托管' : '') : '可先整理录音，点击上方「接入新 API」或「选择供应商」后再选择克隆方式。'}</small>
  </div>
  ${source ? `<div class="clone-guide"><strong>${cloud ? '云端创建' : '即时克隆'} · ${esc(sharedModel(d))}</strong><small>${esc(destination)}</small><small>${esc(hints[protocol] || '请确认模型支持克隆。')}</small></div>` : ''}
  <div class="tabs segments"><button id="clips">参考音频</button><button id="tones">音色 ID</button></div>
  <section id="tonePanel">
   <label class="field" id="idField">音色 ID<input id="toneValue" maxlength="200" placeholder="输入要收藏的音色 ID" autocomplete="off"></label>
   <label class="field" id="archiveLabel" hidden>已失效连接的音色 ID<input id="archiveId" readonly></label>
   <div class="tone-heading"><strong id="presetTitle">我的预设</strong><button class="link" id="addTone">${icon('plus')}存为预设</button></div>
   <button id="archive" class="link" hidden></button>
  </section>
  <section id="clipPanel">
   <input type="file" id="clipInput" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden>
   <label class="field">音频名称<input id="clipName" maxlength="80" placeholder="留空自动编号（如 音频1）"></label>
   <button class="btn soft" id="uploadClip">${icon('plus')}上传音频</button>
   <small>MP3 或 WAV，最大 4 MiB。仅上传已获授权的录音。</small>
   <small>上传只存到 AstrBot 主机。建议用单人干声，避开伴奏、混响和其他人声。</small>
   <audio controls hidden preload="none" id="original"></audio>
  </section>
  <div id="toneEdit" hidden></div><div id="toneList"></div>
  <section id="cloneOptions" hidden>
   <strong id="clipTitle"></strong>
   <button type="button" id="inspectClip" class="btn soft">${icon('wave')}检查录音</button>
   <div id="audioReport" class="notice" hidden role="status"></div>
   ${!cloud ? '<label class="field">参考音频原文<textarea rows="3" maxlength="2000" id="referenceText" placeholder="逐字填写录音中说的话"></textarea></label><small>Fish 和 CosyVoice2 需要原文。修改只影响以后选用的声音。</small><button class="btn" id="saveText">保存原文</button>' : ''}
   ${
     cloud
       ? `<label class="field">克隆音色名称<input id="cloneName" maxlength="80" placeholder="留空使用音频名称"></label>
    ${
      protocol === 'openai'
        ? `<label class="field">授权记录 ID<input id="consentId" placeholder="已有授权可填，或上传下方录音" maxlength="200"></label>
    <div id="consentPanel">
     <label class="field">本人授权录音<div class="select-wrap"><select id="consentLang"><option value="zh">中文</option><option value="en">English</option></select>${icon('down')}</div></label>
     <small id="consentWords"></small>
     <input id="consentFile" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">
    </div>`
        : ''
    }
    <label class="cloud-check"><input type="checkbox" id="cloudOK"><span>已获得声音所有者授权，同意将录音发送到「${esc(label(d))}」创建云端音色，可能产生费用。</span></label>
    <small>创建成功会保存为预设。删除本地条目不会删除云端音色。</small>`
       : ''
   }
  </section>
  <small class="tone-fine">库内操作独立保存。请在声音库选用并保存声音。</small>
 </div>
 <div class="tone-msg" role="status"></div>
 <div class="action"><button class="btn primary" id="toneApply">创建云端音色</button></div></div>`;
  $('#cloning').replaceChildren(box);
  const live = () => box.isConnected;
  const q = (s) => box.querySelector(s),
    input = q('#toneValue'),
    audio = q('#original'),
    list = q('#toneList'),
    edit = q('#toneEdit'),
    msg = q('.tone-msg');
  const visit = viewState.toneVisit?.source === source ? viewState.toneVisit : null;
  const known = new Set(choices.map(sourceKey));
  let archive = !source;
  let clips = !visit?.voice,
    selected = visit?.selected || '',
    busy = false;
  input.value = visit?.voice || '';
  function stop() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio.hidden = true;
  }
  function dispose() {
    stop();
    box.remove();
    $('#toneSelect')?.dispatchEvent(new Event('refreshlabel'));
  }
  box.addEventListener('dispose', dispose);
  const refreshClone = (nextKey = source) => {
    dispose();
    clonePage(nextKey);
  };
  const reopenClonePicker = () => {
    openConnectionPicker({
      current: source,
      onSelect: (key) => {
        dialog.close();
        refreshClone(key);
      },
      onAdd: () =>
        editModel(
          null,
          (model) => {
            dialog.close();
            refreshClone('m:' + model.id);
          },
          reopenClonePicker
        ),
      onEditModel: (cm) => editModel(cm, reopenClonePicker, reopenClonePicker),
      onDeleteModel: (cm) =>
        confirmRemoval(
          '连接',
          cm.name,
          modelUsers(cm),
          () => {
            detachConnection(cm);
            if (source === 'm:' + cm.id) {
              dialog.close();
              refreshClone('');
            } else reopenClonePicker();
          },
          reopenClonePicker,
          () => {}
        ),
      onEditHost: (ch) => editHost(ch, { tts_provider_id: ch.id }, reopenClonePicker),
      back: () => {
        dialog.close();
        refreshClone(source);
      },
    });
  };
  q('#cloneSourceBtn').onclick = reopenClonePicker;
  q('#cloneAddModel').onclick = () =>
    editModel(
      null,
      (model) => {
        dialog.close();
        refreshClone('m:' + model.id);
      },
      () => dialog.close()
    );
  if (m) {
    q('[data-a=cloneModify]').onclick = () =>
      editModel(
        m,
        () => {
          dialog.close();
          refreshClone(source);
        },
        () => dialog.close()
      );
  } else if (host) {
    q('[data-a=cloneModify]').onclick = () =>
      editHost(host, d, () => {
        dialog.close();
        refreshClone(source);
      });
  }
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    if (e.target === q('#toneEdit input')) q('#editOK').click();
    else if (e.target === input && edit.hidden) q('#addTone').click();
  };
  function showTextState() {
    if (!cloud) q('#saveText').textContent = textDrafts.has(selected) ? '保存原文 · 未保存' : '保存原文';
    q('.tone-fine').textContent = textDrafts.size
      ? '有 ' + textDrafts.size + ' 条原文仅暂存在本页。刷新前请在参考音频中保存原文。'
      : '库内操作独立保存。请在声音库选用并保存声音。';
  }
  function buttons() {
    const chosen = state.library.find((t) => t.mime && t.id === selected);
    q('#toneApply').disabled = busy || !edit.hidden || (clips && !chosen);
    q('#toneApply').hidden = !(clips && cloud && chosen);
    q('.action').hidden = q('#toneApply').hidden;
    panel.hidden = !(clips && chosen && edit.hidden);
    q('.clone-guide')?.toggleAttribute('hidden', !clips);
    q('#clipTitle').textContent = chosen ? '已选 · ' + chosen.name : '';
    showTextState();
    box.dataset.busy = String(busy);

    q('#addTone').disabled =
      archive ||
      busy ||
      !input.value.trim() ||
      state.library.some((t) => t.source === source && t.voice === input.value.trim());
    q('#uploadClip').disabled = busy;
  }
  function render() {
    edit.hidden = true;
    edit.replaceChildren();
    q('#tonePanel').hidden = clips;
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
    q('#archive').hidden = !source || !detached.length;
    q('#archive').textContent = archive ? '返回当前连接' : '查看失效连接的预设（' + detached.length + '）';
    q('#archiveLabel').hidden = !archive;
    q('#idField').hidden = q('#addTone').hidden = archive;
    q('#presetTitle').textContent = archive ? '原连接不可用，仅可查看、改名或删除' : '我的预设';
    const rows = clips
      ? state.library.filter((t) => t.mime)
      : archive
        ? detached
        : state.library.filter((t) => t.source === source && !t.mime);
    list.innerHTML =
      rows
        .map((t) => {
          const active = clips
            ? selected === t.id
            : (archive ? q('#archiveId').value : input.value.trim()) === t.voice;
          return `<div class="option-row ${active ? 'selected' : ''}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${clips && textDrafts.has(t.id) ? '有未保存的原文 · ' : ''}${clips ? (t.mime === 'audio/wav' ? 'WAV' : 'MP3') + ' · ' + Math.ceil(t.size / 1024) + ' KB' : esc(t.voice)}</small></span></button>
    <div class="option-tools">${clips ? '<button class="icon listen" aria-label="试听原音">' + icon('play') + '</button>' : ''}
    <button class="icon rename" aria-label="重命名">${icon('pen')}</button><button class="icon trash" aria-label="删除">${icon('bin')}</button></div></div>`;
        })
        .join('') ||
      `<small class="tone-empty">${clips ? '暂无参考音频' : archive ? '暂无预设' : '暂无预设，可直接填写音色 ID'}</small>`;
    [...list.children].forEach((row, i) => {
      const t = rows[i];
      if (!t) return;
      row.querySelector('.option-main').onclick = () => {
        if (clips) changeClip(t.id);
        else if (archive) q('#archiveId').value = t.voice;
        else input.value = t.voice;
        msg.textContent = '';
        render();
        if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' });
      };
      row.querySelector('.rename').onclick = () => manage('rename', t);
      row.querySelector('.trash').onclick = () => manage('delete', t);
      if (clips)
        row.querySelector('.listen').onclick = () =>
          request({ action: 'read', id: t.id }, async (r) => {
            audio.src = 'data:' + r.mime + ';base64,' + r.audio;
            audio.hidden = false;
            try {
              await audio.play();
            } catch {
              msg.textContent = '请点击播放器试听，或检查文件格式。';
            }
          });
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
            '。若请求已提交，请先查供应商后台，避免重复创建。'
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
          : '') + (viewState.toneVisit?.draft.sample_id === t.id ? '<p>当前草稿也需要重选音色。</p>' : '')
      : '<p>仅移除本地预设。已保存的声音仍使用原 ID，云端音色不会删除。</p>';
    msg.textContent = '';
    edit.hidden = false;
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
              clear(viewState.toneVisit?.draft);
              viewState.toneVisit?.draft.drafts?.forEach(clear);
              if (viewState.toneVisit?.selected === t.id) viewState.toneVisit.selected = '';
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
    archive = !archive;
    msg.textContent = '';
    render();
  };
  q('#addTone').onclick = () => manage('preset');
  q('#tones').onclick = () => {
    clips = false;
    if (cloud) q('#cloudOK').checked = false;
    stop();
    msg.textContent = '';
    render();
  };
  q('#clips').onclick = () => {
    clips = true;
    msg.textContent = '';
    render();
  };
  input.oninput = render;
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
          changeClip(r.id);
          q('#clipName').value = '';
          stop();
          render();
          msg.textContent = '已上传并选中';
          if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' });
        }
      );
    };
    reader.readAsDataURL(file);
  };
  const panel = q('#cloneOptions');
  if (!cloud && !needsText && source) {
    const extra = document.createElement('details');
    extra.innerHTML = '<summary>可选 · 管理其他模型使用的原文</summary>';
    while (panel.children.length > 1) extra.append(panel.children[1]);
    panel.append(extra);
  }
  if (cloud)
    q('#cloudOK').onchange = () => {
      msg.textContent = '';
    };
  if (protocol === 'openai') {
    for (const el of box.querySelectorAll('#consentId,#consentLang,#consentFile')) {
      el.addEventListener('input', () => {
        q('#cloudOK').checked = false;
      });
    }
    const words = () =>
      (q('#consentWords').textContent =
        '请由样本本人单独录制：' +
        (q('#consentLang').value === 'zh'
          ? '我是此声音的拥有者并授权OpenAI使用此声音创建语音合成模型'
          : 'I am the owner of this voice and I consent to OpenAI using this voice to create a synthetic voice model.'));
    q('#consentLang').onchange = words;
    words();
    q('#consentId').oninput = () => (q('#consentPanel').hidden = !!q('#consentId').value.trim());
  }
  const transcript = () => {
    if (textDrafts.has(selected)) return textDrafts.get(selected);
    const item = state.library.find((t) => t.id === selected && t.mime);
    return item ? clipText(item, visit?.draft || d) : '';
  };
  if (!cloud) {
    q('#referenceText').value = transcript();
    q('#referenceText').oninput = (e) => {
      if (!selected) return;
      const item = state.library.find((t) => t.id === selected && t.mime);
      if (item && e.target.value === clipText(item, visit?.draft || d)) textDrafts.delete(selected);
      else textDrafts.set(selected, e.target.value);
      showTextState();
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
    if (!cloud) q('#referenceText').value = transcript();
    if (cloud) {
      q('#cloudOK').checked = false;
      q('#cloneName').value = '';
      if (protocol === 'openai') {
        q('#consentId').value = '';
        q('#consentFile').value = '';
        q('#consentPanel').hidden = false;
      }
    }
  }
  function checkLength(file) {
    return new Promise((resolve, reject) => {
      const a = new Audio(),
        url = URL.createObjectURL(file);
      const end = (ok) => {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        ok ? resolve() : reject(Error('录音时长不符合要求或无法读取，请检查文件'));
      };
      const timer = setTimeout(() => end(false), 7000);
      a.onloadedmetadata = () =>
        end(
          protocol === 'minimax' ? a.duration >= 10 && a.duration <= 300 : a.duration > 0 && a.duration <= 60
        );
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
    if (!q('#cloudOK').checked) return fail('请先确认授权、接口和费用。');
    const body = {
      action: 'clone',
      source,
      protocol,
      id: selected,
      name: q('#cloneName').value.trim(),
      confirmed: true,
    };
    const consentFile = q('#consentFile')?.files[0];
    if (protocol === 'openai') {
      body.consent = q('#consentId').value.trim();
      if (!body.consent && (!consentFile || consentFile.size > 4194304))
        return fail('请提供授权记录 ID 或不超过 4 MiB 的本人授权录音。');
      body.language = q('#consentLang').value;
    }
    q('#cloudOK').checked = false;
    await request(
      body,
      (r) => {
        if (!r.voice) throw Error('未返回云端音色 ID，请先核对供应商后台');
        input.value = r.voice;
        clips = false;
        stop();
        render();
        msg.textContent = r.unsaved
          ? '已创建，但保存预设失败。请记下音色 ID：' + r.voice
          : '已创建并保存为预设。' + '可在声音库中选择。';
      },
      async () => {
        const ref = await bounded(bridge.apiPost('library', { action: 'read', id: selected }));
        const bin = Uint8Array.from(atob(ref.audio), (c) => c.charCodeAt(0));
        await checkLength(new Blob([bin], { type: ref.mime }));
        if (protocol === 'openai' && !body.consent) {
          await checkLength(consentFile);
          body.recording = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = () => reject(Error('无法读取授权录音'));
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
  q('#toneApply').onclick = createClone;
  render();
  request({ action: 'list' }, () => {
    for (const id of textDrafts.keys()) if (!state.library.some((t) => t.id === id)) textDrafts.delete(id);
    if (!cloud) {
      if (!selected && !visit && textDrafts.size) selected = textDrafts.keys().next().value;
      q('#referenceText').value = transcript();
    }
    render();
  });
}

export { clonePage };
