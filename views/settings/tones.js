import { dialog, esc, icon } from './components.js';
import { bounded, bridge } from './bridge.js';
import { state, viewState } from './store.js';
import { clipText, cloneProtocol, providerFor, sourceKey, usesText } from './models.js';
function pickTone(d, apply, resume) {
  const protocol = cloneProtocol(d),
    host = providerFor(d);
  const instant = usesText(protocol) || protocol === 'mimo';
  const box = document.createElement('dialog');
  box.id = 'tonePicker';
  box.setAttribute('aria-label', '选择音色');
  box.innerHTML = `<div class="dialog-title"><h3>选择音色</h3><button class="icon" id="toneClose" aria-label="关闭">${icon('x')}</button></div>
 <div class="dialog-body">
  <div class="tabs segments" id="pickTabs">
   <button type="button" id="pickTabAudio">参考音频</button>
   <button type="button" id="pickTabId">音色 ID</button>
  </div>
  <div class="pick-stage">
   <section id="pickAudioPanel" class="pick-panel"><div id="pickAudio"></div></section>
   <section id="pickIdPanel" class="pick-panel">
    <input id="toneValue" aria-label="音色 ID" maxlength="200" placeholder="${esc(host?.default_voice ? '默认 · ' + host.default_voice : '输入音色 ID')}" autocomplete="off">
    <button type="button" class="link" id="resetTone">使用默认音色</button>
    <div id="pickIds"></div>
   </section>
  </div>
  <a class="btn soft" id="toClone" href="#/cloning">${icon('sliders')}前往音色管理${icon('right')}</a>
  <small id="pickNote"></small>
 </div>
 <div class="action"><button class="btn" id="toneCancel">取消</button><button class="btn primary" id="toneApply">确定</button></div>`;
  document.body.append(box);
  const q = (s) => box.querySelector(s),
    input = q('#toneValue'),
    stage = q('.pick-stage');
  let selected = d.sample_id || '',
    unresolved = !!d.tone_missing;
  let tab = selected ? 'audio' : 'id';
  input.value = d.voice_id || '';
  function syncTabs() {
    const isAudio = tab === 'audio';
    q('#pickTabAudio').classList.toggle('on', isAudio);
    q('#pickTabAudio').setAttribute('aria-pressed', String(isAudio));
    q('#pickTabId').classList.toggle('on', !isAudio);
    q('#pickTabId').setAttribute('aria-pressed', String(!isAudio));
    q('#pickAudioPanel').hidden = !isAudio;
    q('#pickIdPanel').hidden = isAudio;
  }
  q('#pickTabAudio').onclick = () => {
    tab = 'audio';
    syncTabs();
  };
  q('#pickTabId').onclick = () => {
    tab = 'id';
    syncTabs();
  };
  function render() {
    for (const clip of [true, false]) {
      const column = q(clip ? '#pickAudio' : '#pickIds');
      column.replaceChildren();
      const items = state.library.filter((t) =>
        clip ? instant && t.mime : !t.mime && t.source === sourceKey(d)
      );
      if (!items.length) {
        const hint = document.createElement('small');
        hint.className = 'tone-empty';
        hint.textContent = clip
          ? instant
            ? '暂无录音，可前往音色管理上传。'
            : '此连接需先在音色管理创建云端音色，再选择 ID。'
          : '当前连接暂无预设';
        column.append(hint);
      }
      for (const t of items) {
        const row = document.createElement('button');
        row.type = 'button';
        const missing = clip && usesText(protocol) && !clipText(t, d);
        row.className = 'option-row option-main';
        row.disabled = missing;
        row.dataset[clip ? 'clip' : 'voice'] = clip ? t.id : t.voice;
        row.innerHTML = `<span class="option-copy"><strong class="cut">${esc(t.name)}</strong><small class="cut">${clip ? (missing ? '请先在音色管理页补充原文' : esc(usesText(protocol) ? clipText(t, d) : '使用录音')) : esc(t.voice)}</small></span>`;
        row.onclick = () => {
          unresolved = false;
          selected = clip ? t.id : '';
          input.value = clip ? '' : t.voice;
          paint();
        };
        column.append(row);
      }
    }
    syncTabs();
    paint();
  }
  function paint() {
    let valid = !selected && !unresolved;
    for (const row of stage.querySelectorAll('.option-row')) {
      const on = selected ? row.dataset.clip === selected : row.dataset.voice === input.value.trim();
      row.classList.toggle('selected', on);
      row.setAttribute('aria-pressed', String(on));
      if (on && !row.disabled) valid = true;
    }
    q('#toneApply').disabled = !valid;
    q('#resetTone').setAttribute('aria-pressed', String(valid && !selected && !input.value.trim()));
    q('#pickNote').textContent = !valid
      ? '参考音频不可用，请重新选择或补充原文。'
      : selected
        ? '已选参考音频：试听和合成将发送录音' + (usesText(protocol) ? '和原文' : '') + '至当前接口。'
        : input.value.trim()
          ? '已选音色 ID，也可手动修改或切换到参考音频。'
          : '当前使用默认音色，也可选择已有 ID 或切换到参考音频。';
  }
  input.oninput = () => {
    unresolved = false;
    selected = '';
    paint();
  };
  q('#resetTone').onclick = () => {
    unresolved = false;
    input.value = '';
    selected = '';
    paint();
  };
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.isComposing && e.target === input) q('#toneApply').click();
  };
  box.onclose = () => box.remove();
  q('#toneCancel').onclick = q('#toneClose').onclick = () => box.close();
  q('#toneApply').onclick = () => {
    const t = state.library.find((t) => t.id === selected && t.mime);
    apply(selected ? '' : input.value.trim(), selected, t && usesText(protocol) ? clipText(t, d) : '');
    box.close();
  };
  q('#toClone').onclick = (e) => {
    e.preventDefault();
    viewState.toneVisit = {
      page: viewState.page,
      source: sourceKey(d),
      draft: d,
      resume,
      changed: viewState.desk?.changed || dialog.open,
      selected,
      voice: input.value.trim(),
    };
    box.close();
    box.remove();
    location.hash = '/cloning';
  };
  render();
  box.showModal();
  bounded(bridge.apiPost('library', { action: 'list' }))
    .then((r) => {
      if (!box.open) return;
      if (!r?.items) throw Error();
      state.library = r.items;
      render();
    })
    .catch(() => {
      if (box.open) q('#pickNote').textContent = '音色库刷新失败，当前为上次加载的内容。';
    });
}

export { pickTone };
