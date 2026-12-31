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
  remoteSovits,
  sameKeyTarget,
  sharedModel,
  sourceKey,
  usesText,
} from './models.js';
import { builtinVoicesFor } from './presets.js';
import { toneMetadata } from './tone-metadata.js';
import { $, esc, icon, opt } from './components.js';
import { bounded, bridge } from './bridge.js';
import { flushChanges, showConflict, snapshot } from './sync.js';
import { refresh } from './plans.js';
import { describeClip } from './analysis.js';
import { directories, directoryConflict, discover } from './voice-directory.js';

const DISCOVERY_CFG = {
  fish_audio: {
    tabLabel: '在线搜索',
    localLabel: '我的预设',
    btnLabel: '搜索',
    placeholder: '关键词或 32 位音色 ID',
    hint: '搜社区/官方/我的音色，或直接输 32 位 ID 反查。',
    scopes: [
      ['public', '公开社区'],
      ['licensed', '官方授权'],
      ['self', '我的音色'],
      ['lookup', '按 ID 反查'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['yue', '粤语 (yue)'],
    ],
    sorts: [
      ['score', '综合热度'],
      ['task_count', '调用最多'],
      ['created_at', '最新创建'],
    ],
  },
  elevenlabs: {
    tabLabel: '在线语音库',
    localLabel: '我的预设',
    btnLabel: '搜索',
    placeholder: '音色名称或风格词',
    hint: '搜公共库并加入账号，或在「我的账号库」查看已有音色。',
    scopes: [
      ['shared', '公共语音库'],
      ['featured', '官方精选'],
      ['account', '我的账号库'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
    ],
    sorts: [
      ['trending', '热门趋势'],
      ['usage_character_count_1y', '年调用量'],
      ['created_date', '最新上线'],
      ['cloned_by_count', '收藏最多'],
    ],
  },
  gemini: {
    tabLabel: '在线扩展库',
    localLabel: '预置 30',
    btnLabel: '搜索',
    placeholder: '英文名称或风格词',
    hint: '拉取 2,000+ 扩展音色（无样音，选用后试听）。',
    scopes: [
      ['prebuilt', '扩展预置库'],
      ['all', '含自定义音色'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh-CN', '中文 (zh-CN)'],
      ['ja-JP', '日语 (ja-JP)'],
      ['en-US', '美式 (en-US)'],
      ['en-GB', '英式 (en-GB)'],
      ['ko-KR', '韩语 (ko-KR)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
      ['neutral', '中性'],
    ],
  },
  minimax: {
    tabLabel: '在线全量/克隆',
    localLabel: '内置收录',
    btnLabel: '拉取列表',
    placeholder: '输入关键词筛选',
    hint: '拉取当前账号全部系统及克隆音色，不合成语音。',
    clientFilter: true,
    scopes: [
      ['all', '全部（系统+克隆）'],
      ['system', '仅系统音色'],
      ['cloning', '仅克隆/设计'],
    ],
  },
  edge_tts: {
    tabLabel: '在线全量',
    localLabel: '常用音色',
    btnLabel: '拉取全量',
    placeholder: '关键词或语言码（如 fr / de / zh）',
    hint: '免费免 Key，拉取在线音色。',
    clientFilter: true,
    localLangFilter: [
      ['', '全部语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['multi', '多语种'],
    ],
  },
};

export const supportsDiscovery = protocol => Object.hasOwn(DISCOVERY_CFG, protocol);

function openLibrary(visit) {
  const key = visit.source;
  const box = document.createElement('dialog');
  box.id = 'cloneManager';
  box.setAttribute('aria-label', '音色管理');
  document.body.append(box);
  box.oncancel = e => {
    if (box.dataset.busy === 'true') e.preventDefault();
  };
  box.onclose = () => {
    viewState.checkLibraryConnection = null;
    box.querySelectorAll('audio').forEach((a) => a.pause());
    box.remove();
    visit.close?.();
  };
  box.onclick = e => {
    if (e.target !== box || box.dataset.busy === 'true') return;
    const r = box.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
  };
  const choices = [
    ...state.models.map((m) => ({ active_custom_tts_id: m.id })),
    ...state.providers.filter((p) => p.protocol).map((p) => ({ tts_provider_id: p.id })),
  ].filter(controlsFor);
  const show = (id) => {
    const d = choices.find(v => sourceKey(v) === id) || choices[0] || {};
    cloneManager(box, d, choices, visit, show);
  };
  show(key);
  box.showModal();
}
function cloneManager(box, d, choices, visit, show) {
  const draftVoice = visit.draft;
  const apply = sourceKey(d) && sourceKey(draftVoice) === sourceKey(d)
    ? visit.apply : null;
  if (draftVoice && apply) d = draftVoice;
  const fixed = !!visit.draft;
  const protocol = cloneProtocol(d),
    source = sourceKey(d);
  // Freeze the destination on open or explicit service selection, including during local audio checks.
  const hostRevision = providerFor(d)?.revision;
  const targetModel = sharedModel(d);
  const m = modelFor(d);
  const profile = effectiveProfile(d);
  const serverPath = remoteSovits(m);
  const cloning = source ? profile?.cloning || 'none' : 'none';
  const needsText = usesText(protocol),
    cloud = cloning === 'cloud',
    instant = cloning === 'instant',
    unsupported = !!source && cloning === 'none';
  const hints = {
    cosy: '3–10 秒单人干声，必填原文，合成时即时克隆。',
    mimo: '单人干声，无需原文，合成时即时克隆。',
    fish_audio: '10–30 秒单人录音，必填原文，合成时即时克隆。',
    minimax: '10 秒–5 分钟 MP3/WAV，无需原文；首次使用可能收取克隆费。',
    openai: '参考录音与本人声明录音须为同一人，各 ≤ 60 秒。',
    elevenlabs: '需 Starter+ 订阅；建议 10 秒–3 分钟无噪音录音，无需原文。',
    dashscope: '5–60 秒（推荐 10–20 秒，≥16 kHz），与当前模型绑定；仅 CosyVoice / Qwen-Audio 支持。',
    stepfun: '5–10 秒 MP3/WAV（2.5 最短 3 秒），原文选填。',
    gpt_sovits: '3–10 秒单人干声，原文选填；仅本机可直接选用，远程在「选择音色」填服务端路径。',
    volcengine: '先在火山控制台拿 S_ 开头 Speaker ID，填入「选择音色」并选 seed-icl-2.0。',
    edge_tts: '不支持克隆，请在「选择音色」选用内置音色。',
    azure: '不支持克隆，请在「选择音色」选用内置音色。',
    gemini: '不支持克隆，请在「选择音色」选用预置音色。',
    deepseek: '不支持克隆，请在「选择音色」选 stella 或 tide。',
  };
  const guideHint =
    protocol === 'dashscope' && unsupported
      ? 'Qwen3-TTS 不支持复刻，请切「选择音色」或换用 CosyVoice / Qwen-Audio-TTS。'
      : hints[protocol] || '';
  const guideTitle = cloud ? '云端创建' : instant ? '即时克隆' : serverPath ? '需服务端路径' : '不支持克隆';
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
  const serviceProto = controlsFor(d)?.protocol || '';
  const discCfg = source ? DISCOVERY_CFG[serviceProto] || null : null;

  const serviceSummary = fixed ? `${label(d)} · ${sharedModel(d)}` : '';
  box.innerHTML = `<div class="dialog-title">
   <div class="library-head-copy">
    <h3>音色管理</h3>
    ${fixed ? `<small class="cut service-label" title="${esc(serviceSummary)}">${esc(serviceSummary)}</small>` : ''}
   </div>
   <button class="icon" id="closeLibrary" aria-label="关闭音色管理">${icon('x')}</button>
  </div>
 <div class="clone-card"><div class="dialog-body">
  <div class="library-top${fixed ? ' is-visit' : ''}">
    <div class="tabs segments">
      <button id="tones">选择音色</button>
      <button id="clips">${unsupported ? '录音管理' : cloud ? '云端克隆' : '参考录音'}</button>
    </div>
    ${fixed ? ''
      : choices.length ? `<div class="select-wrap"><select aria-label="语音服务" id="librarySource">${choices.map(o => opt(sourceKey(o), label(o), sourceKey(o) === source)).join('')}</select>${icon('down')}</div>`
      : '<small>尚未添加语音服务，可管理本地录音。</small>'}
  </div>
  <div class="library-grid">
   <section class="library-browser">
    <div id="toneModeBar" class="tone-mode-bar" hidden>
      <div class="tone-mode-pills" role="tablist" aria-label="音色来源">
        <button type="button" id="modeLocal" class="tone-mode-btn" role="tab"></button>
        <button type="button" id="modeOnline" class="tone-mode-btn" role="tab"></button>
      </div>
      <small id="onlineMeta" class="cut"></small>
    </div>
    <div class="library-filter">
      <input type="search" id="toneSearch" aria-label="搜索音色">
      <button type="button" class="btn soft" id="onlineSearchBtn" hidden></button>
      <small id="toneCount"></small>
    </div>
    <div id="onlineControls" class="online-controls" hidden></div>
    <div id="toneTags" class="tone-tags" role="tablist" aria-label="音色分类筛选" hidden></div>
    <div id="toneList" tabindex="0" aria-label="音色列表"></div>
    <button id="archive" class="link" hidden></button>
   </section>
   <section class="library-detail">
    <div id="toneEdit" hidden></div>
    <section id="tonePanel">
     <div id="toneSelected" class="tone-selected" hidden></div>
     <audio controls hidden preload="none" id="onlinePlayer"></audio>
     <div class="tone-input-bar">
      <label class="field" id="idField"><span class="id-label">${serverPath ? '服务端参考音频路径' : '手动输入音色 ID'}</span><input id="libraryValue" maxlength="200" placeholder="${serverPath ? '填写服务端文件路径' : '点选音色或直接输入 ID'}" autocomplete="off"></label>
      <div class="tone-heading">
        <button class="link" id="resetTone"><span class="lbl-long">使用默认音色</span><span class="lbl-short">默认</span></button>
        <button class="btn soft" id="addTone">${icon('plus')}<span class="lbl-long">存为预设</span><span class="lbl-short">存预设</span></button>
      </div>
     </div>
     <label class="field" id="archiveLabel" hidden>原服务不可用 · 仅可查看<input id="archiveId" readonly></label>
     <small id="presetTitle"></small>
    </section>
    <section id="clipPanel">
     <input type="file" id="clipInput" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden>
     <label class="field">音频名称<input id="clipName" maxlength="80" placeholder="留空自动编号"></label>
     <button class="btn soft" id="uploadClip">${icon('plus')}上传音频</button>
     <small>MP3/WAV ≤ 4 MiB，存 AstrBot 主机，取消调音不删除。</small>
     <audio controls hidden preload="none" id="original"></audio>
    </section>
    ${source ? `<div class="clone-guide"><strong>${guideTitle}</strong><small>${esc(guideHint)}</small><small>${esc(destination)}</small></div>` : ''}
  <section id="cloneOptions" hidden>
   <div class="gather"><strong id="clipTitle"></strong><button type="button" class="btn soft" id="listenClip">播放原声</button></div>
   <button type="button" id="inspectClip" class="btn soft">${icon('wave')}检查录音</button>
   <div id="audioReport" class="notice" hidden role="status"></div>
   ${!cloud && !unsupported ? '<label class="field">参考音频原文<textarea rows="3" maxlength="2000" id="referenceText" placeholder="逐字填写录音中说的话"></textarea></label><small>修改原文不影响已保存的声音。</small><button class="btn" id="saveText">保存原文</button>' : ''}
   ${unsupported && !serverPath ? '<small>当前服务不支持克隆，可在此管理本地录音。</small>' : ''}
   ${
     cloud
       ? `<label class="field">克隆音色名称<input id="cloneName" maxlength="80" placeholder="留空使用音频名称"></label>
    ${
      protocol === 'openai'
        ? `<label class="field">声明记录 ID<input id="consentId" placeholder="填写已有 ID 或上传下方录音" maxlength="200"></label>
    <div id="consentPanel">
     <label class="field">本人声明录音<div class="select-wrap"><select id="consentLang"><option value="zh">中文</option><option value="en">English</option></select>${icon('down')}</div></label>
     <small>按 <a href="https://developers.openai.com/api/docs/guides/custom-voices" target="_blank" rel="noopener noreferrer">OpenAI 官方示例 ↗</a> 录制。</small>
     <input id="consentFile" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">
    </div>`
        : ''
    }
    ${
      protocol === 'stepfun'
        ? `<label class="field">参考音频原文（选填）<textarea rows="2" maxlength="500" id="stepfunText" placeholder="留空自动识别，填写可提升准确度"></textarea></label>`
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
    <small>每次创建都会上传录音至「${esc(label(d))}」，可能计费。取消调音不会撤销创建。</small>`
       : ''
   }
  </section>
   </section>
  </div>
 </div>
 <div class="tone-msg" role="status"></div>
 <div class="action">
   <small class="tone-fine cut"></small>
   <button class="btn primary" id="cloudCreate">创建云端音色</button>
   <button class="btn primary" id="toneApply">选用</button>
   <button class="btn" id="doneLibrary">完成</button>
 </div></div>`;
  const live = () => box.isConnected && input.isConnected;
  const q = (s) => box.querySelector(s),
    card = q('.clone-card'),
    input = q('#libraryValue'),
    audio = q('#original'),
    onlineAudio = q('#onlinePlayer'),
    list = q('#toneList'),
    tagsBar = q('#toneTags'),
    modeBar = q('#toneModeBar'),
    onlineControls = q('#onlineControls'),
    onlineSearchBtn = q('#onlineSearchBtn'),
    selectedCard = q('#toneSelected'),
    edit = q('#toneEdit'),
    msg = q('.tone-msg');
  const known = new Set(choices.map(sourceKey));
  let archive = !source;
  let clips = !!visit.clips,
    selected = visit.selected || d.sample_id || '',
    useDefault = !!(apply && d.use_default_tone && protocol !== 'gpt_sovits'),
    busy = false;
  const search = q('#toneSearch');
  input.value = apply ? d.voice_id || '' : visit.voice || '';

  const officialVoices = source
    ? builtinVoicesFor(serviceProto, sharedModel(d), m?.base_url || '')
    : [];
  const officialById = new Map(officialVoices.map(t => [t.voice, t]));
  const featuredVoices = officialVoices.filter((t) => t.featured);
  const tagCounts = new Map();
  for (const t of officialVoices) {
    if (t.tag) tagCounts.set(t.tag, (tagCounts.get(t.tag) || 0) + 1);
  }
  const TAG_ORDER = ['通用', '角色', '配音有声', '新闻播报', '客服教育', '方言', '多语种', '英语', '日语', '韩语'];
  const sortedTags = [...tagCounts.entries()].sort((a, b) => {
    const ia = TAG_ORDER.indexOf(a[0]);
    const ib = TAG_ORDER.indexOf(b[0]);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return 0;
  });
  const hasTagFilters = officialVoices.length >= 12 && (featuredVoices.length > 0 || tagCounts.size >= 2);
  const tagChips = [];
  if (hasTagFilters) {
    if (featuredVoices.length > 0) {
      tagChips.push({ key: '__featured__', label: '精选', count: featuredVoices.length });
    }
    if (tagCounts.size >= 2) {
      for (const [tag, count] of sortedTags) {
        tagChips.push({ key: tag, label: tag, count });
      }
    }
    tagChips.push({ key: '__all__', label: '全部', count: officialVoices.length });
  }
  let activeTag = featuredVoices.length > 0 ? '__featured__' : '__all__';
  if (hasTagFilters && input.value.trim()) {
    const initialHit = officialById.get(input.value.trim());
    if (initialHit && activeTag === '__featured__' && !initialHit.featured) {
      activeTag = tagCounts.size >= 2 && initialHit.tag ? initialHit.tag : '__all__';
    }
  }
  let didInitialScroll = false;
  let renderedCustomRows = [];
  let renderedOfficialRows = [];
  let renderedOnlineRows = [];

  const initialCustomCount = state.library.filter((t) => t.source === source && !t.mime).length;
  let onlineMode = !!discCfg && (visit.online || (!visit.voice && !input.value && !officialVoices.length && !initialCustomCount));
  const onlineState = {
    loading: false,
    loaded: false,
    error: '',
    items: [],
    selected: null,
    pickedOnline: false,
    hasMore: false,
    nextPage: null,
    nextPageToken: '',
    total: null,
    totalIsExact: false,
    scope: discCfg?.scopes?.[0]?.[0] || 'all',
    language: '',
    gender: '',
    sort: discCfg?.sorts?.[0]?.[0] || '',
    localLang: '',
    lastQuery: '',
    reqSeq: 0,
  };
  let playingPreviewUrl = '';
  let loadingPreviewUrl = '';
  let previewSeq = 0;

  // A hand-entered or saved ID can also match an online result.
  function setToneId(id, pickedOnline = false) {
    input.value = id;
    useDefault = false;
    onlineState.pickedOnline = pickedOnline;
  }

  if (discCfg) {
    q('#modeLocal').textContent = discCfg.localLabel;
    q('#modeOnline').textContent = discCfg.tabLabel;
    onlineSearchBtn.textContent = discCfg.btnLabel;
    const ctrlParts = [];
    if (discCfg.scopes) {
      ctrlParts.push(
        `<div class="select-wrap"><select id="onlineScope" aria-label="检索范围">${discCfg.scopes.map(([v, l]) => opt(v, l, v === onlineState.scope)).join('')}</select>${icon('down')}</div>`
      );
    }
    if (discCfg.langs) {
      ctrlParts.push(
        `<div class="select-wrap"><select id="onlineLang" aria-label="语种筛选">${discCfg.langs.map(([v, l]) => opt(v, l, false)).join('')}</select>${icon('down')}</div>`
      );
    }
    if (discCfg.localLangFilter) {
      ctrlParts.push(
        `<div class="select-wrap"><select id="onlineLocalLang" aria-label="语种筛选">${discCfg.localLangFilter.map(([v, l]) => opt(v, l, false)).join('')}</select>${icon('down')}</div>`
      );
    }
    if (discCfg.genders) {
      ctrlParts.push(
        `<div class="select-wrap"><select id="onlineGender" aria-label="性别筛选">${discCfg.genders.map(([v, l]) => opt(v, l, false)).join('')}</select>${icon('down')}</div>`
      );
    }
    if (discCfg.sorts) {
      ctrlParts.push(
        `<div class="select-wrap" id="onlineSortWrap"><select id="onlineSort" aria-label="排序方式">${discCfg.sorts.map(([v, l]) => opt(v, l, v === onlineState.sort)).join('')}</select>${icon('down')}</div>`
      );
    }
    onlineControls.innerHTML = ctrlParts.join('');
    const filters = { onlineScope: 'scope', onlineLang: 'language', onlineGender: 'gender', onlineSort: 'sort' };
    for (const [id, key] of Object.entries(filters)) {
      q('#' + id)?.addEventListener('change', e => {
        onlineState[key] = e.target.value;
        if (key === 'scope' && serviceProto === 'elevenlabs')
          q('#onlineSortWrap').hidden = onlineState.scope === 'account';
        // Keep initial discovery explicit. Later changes supersede even a pending first page.
        if (onlineState.loaded || onlineState.loading) fetchOnline({ replace: true });
      });
    }
    q('#onlineLocalLang')?.addEventListener('change', (e) => {
      onlineState.localLang = e.target.value;
      list.scrollTop = 0;
      render();
    });
    q('#modeLocal').onclick = () => {
      if (busy || !onlineMode) return;
      onlineMode = false;
      search.value = '';
      stopOnlinePreview();
      msg.textContent = '';
      list.scrollTop = 0;
      render();
    };
    q('#modeOnline').onclick = () => {
      if (busy || onlineMode) return;
      onlineMode = true;
      archive = false;
      search.value = onlineState.lastQuery;
      msg.textContent = '';
      list.scrollTop = 0;
      render();
    };
    onlineSearchBtn.onclick = () => {
      if (busy || onlineState.loading) return;
      fetchOnline({ append: false });
    };
  }

  function stopOnlinePreview() {
    previewSeq++;
    playingPreviewUrl = '';
    loadingPreviewUrl = '';
    onlineAudio.pause();
    onlineAudio.removeAttribute('src');
    onlineAudio.load();
    onlineAudio.hidden = true;
  }
  onlineAudio.onended = onlineAudio.onpause = () => {
    if (!onlineAudio.ended && onlineAudio.currentTime > 0 && !onlineAudio.paused) return;
    if (onlineAudio.ended || onlineAudio.paused) {
      if (playingPreviewUrl) {
        playingPreviewUrl = '';
        if (onlineMode && live()) render({ preserveScroll: true });
      }
    }
  };

  async function playOnlineSample(url) {
    if (!url) return;
    if (playingPreviewUrl === url) {
      stopOnlinePreview();
      render({ preserveScroll: true });
      return;
    }
    stopOnlinePreview();
    const seq = ++previewSeq;
    loadingPreviewUrl = url;
    msg.textContent = '正在加载试听音频…';
    render({ preserveScroll: true });
    try {
      const r = await bounded(
        bridge.apiPost('library', { action: 'preview_sample', source, url }),
        22000
      );
      if (!live() || seq !== previewSeq) return;
      if (!r || r.error || !r.audio) throw Error(r?.error || '试听音频获取失败');
      loadingPreviewUrl = '';
      playingPreviewUrl = url;
      onlineAudio.src = 'data:' + (r.mime || 'audio/mpeg') + ';base64,' + r.audio;
      onlineAudio.hidden = false;
      msg.textContent = '';
      render({ preserveScroll: true });
      try {
        await onlineAudio.play();
      } catch {
        msg.textContent = '已加载试听音频，请点击播放器播放。';
      }
    } catch (e) {
      if (!live() || seq !== previewSeq) return;
      loadingPreviewUrl = '';
      playingPreviewUrl = '';
      msg.textContent = e.message || '试听音频加载失败';
      render({ preserveScroll: true });
    }
  }

  const hostChanged = () => hostRevision !== providerFor(d)?.revision;
  function discardOnline() {
    // A replacement host may already have a fresh directory.
    if (!hostChanged()) directories.delete(source);
    onlineState.reqSeq++;
    if (onlineState.pickedOnline) setToneId('');
    if (onlineMode && !clips && !archive) search.value = '';
    onlineState.lastQuery = '';
    onlineState.items = [];
    onlineState.selected = onlineState.firstPage = null;
    onlineState.loading = onlineState.loaded = onlineState.hasMore = false;
    onlineState.error = m ? directoryConflict : '托管服务已变更，请刷新页面后重新选择';
    render();
  }

  // A pending save can replace the host while the picker is open.
  viewState.checkLibraryConnection = () => {
    if (live() && hostChanged() && (onlineState.loaded || onlineState.loading)) discardOnline();
  };

  async function fetchOnline({ append = false, replace = false } = {}) {
    if (!discCfg || (onlineState.loading && !replace)) return;
    if (hostChanged()) return discardOnline();
    const seq = ++onlineState.reqSeq;
    const query = discCfg.clientFilter ? '' : search.value.trim();
    if (!append) {
      onlineState.lastQuery = search.value.trim();
      onlineState.error = '';
    }
    onlineState.loading = true;
    msg.textContent = '';
    render({ preserveScroll: append });
    const body = {
      action: 'discover',
      source,
      query,
      scope: onlineState.scope,
      language: onlineState.language,
      gender: onlineState.gender,
      sort: onlineState.sort,
      page_size: serviceProto === 'gemini' ? 30 : 20,
    };
    if (source.startsWith('p:')) body.host_revision = hostRevision;
    if (append) {
      if (onlineState.nextPageToken) body.page_token = onlineState.nextPageToken;
      else if (onlineState.nextPage != null) body.page = onlineState.nextPage;
    } else if (serviceProto === 'elevenlabs' && onlineState.scope !== 'account') {
      body.page = 0;
    } else if (serviceProto === 'fish_audio') {
      body.page = 1;
    }
    try {
      // A manual search also uses the saved connection, never an unsaved replacement.
      if (m) {
        const saved = JSON.parse(syncState.baseline).custom_tts_models.find(item => item.id === m.id);
        if (!saved || m.api_key || !!saved.has_api_key !== !!m.has_api_key || !sameKeyTarget(saved, m))
          throw Error('请先保存语音服务，再查询在线音色。');
      }
      const r = await discover(body);
      if (!live() || seq !== onlineState.reqSeq) return;
      if (r?.conflict) return discardOnline();
      if (!r || r.error) throw Error(r?.error || '在线查询失败');
      const incoming = Array.isArray(r.items) ? r.items : [];
      if (append) {
        const seen = new Set(onlineState.items.map((x) => x.voice));
        for (const item of incoming) {
          if (!seen.has(item.voice)) {
            seen.add(item.voice);
            onlineState.items.push(item);
          }
        }
      } else {
        onlineState.items = incoming;
        onlineState.firstPage = body;
      }
      onlineState.loaded = true;
      visit.results?.(source, onlineState.items, onlineState.firstPage);
      onlineState.hasMore = !!r.has_more;
      onlineState.nextPage = r.next_page ?? null;
      onlineState.nextPageToken = r.next_page_token || '';
      onlineState.total = typeof r.total === 'number' ? r.total : null;
      onlineState.totalIsExact = !!r.total_is_exact;
      onlineState.error = '';
    } catch (e) {
      if (!live() || seq !== onlineState.reqSeq) return;
      onlineState.error = e.message || '在线查询失败，请检查网络、密钥或代理';
      if (!append) {
        onlineState.items = [];
        onlineState.hasMore = false;
      }
    } finally {
      if (live() && seq === onlineState.reqSeq) {
        onlineState.loading = false;
        render({ preserveScroll: append });
      }
    }
  }

  q('#doneLibrary').onclick = () => box.close();
  q('#resetTone').onclick = () => {
    setToneId('');
    useDefault = true;
    render({ preserveScroll: true });
  };
  q('#toneApply').onclick = () => {
    if (busy || q('#toneApply').disabled || q('#toneApply').hidden) return;
    if (!apply) {
      visit.choose?.(source, input.value.trim(), onlineState.selected);
      return box.close();
    }
    const text = clips && (needsText || protocol === 'gpt_sovits') ? transcript().trim() : '';
    apply(clips ? '' : input.value.trim(), clips ? selected : '', text);
    box.close();
  };
  function stop() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio.hidden = true;
    stopOnlinePreview();
  }
  q('#closeLibrary').onclick = () => box.close();
  if (q('#librarySource')) q('#librarySource').onchange = e => {
    stop();
    visit.selected = selected;
    visit.clips = clips;
    show(e.target.value);
  };
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    if (e.target === search && onlineMode && !clips && !archive) {
      e.preventDefault();
      if (!discCfg?.clientFilter || !onlineState.loaded) fetchOnline({ append: false });
      return;
    }
    if (e.target === q('#toneEdit input')) q('#editOK').click();
    else if (e.target === input && edit.hidden) q(apply ? '#toneApply' : '#addTone').click();
  };
  function currentToneInfo() {
    if (useDefault) {
      return { title: '服务默认音色', sub: '使用当前语音服务默认音色', tag: '默认', note: '' };
    }
    const val = input.value.trim();
    if (!val) return null;
    const customHit = state.library.find((t) => t.source === source && !t.mime && t.voice === val);
    if (customHit) return { title: customHit.name, sub: val, tag: '收藏预设', note: '' };
    const officialHit = officialById.get(val);
    if (officialHit)
      return { title: officialHit.name, sub: val, tag: officialHit.tag || '官方', note: officialHit.note || '' };
    const onlineHit = onlineState.selected;
    if (onlineHit)
      return {
        title: onlineHit.name,
        sub: val,
        tag: onlineHit.tag || '在线',
        note: [onlineHit.desc, onlineHit.author].filter(Boolean).join(' · '),
      };
    return { title: '自定义音色 ID', sub: val, tag: '手填', note: '' };
  }
  function showTextState() {
    if (!cloud && !unsupported && q('#saveText'))
      q('#saveText').textContent = textDrafts.has(selected) ? '保存原文 · 未保存' : '保存原文';
    const info = !clips && !archive ? currentToneInfo() : null;
    q('.tone-fine').textContent = textDrafts.size
      ? '有 ' + textDrafts.size + ' 条原文尚未保存到库中。'
      : info && apply
        ? '选用后可试听，保存声音后生效。'
        : apply ? '选用后需保存声音。' : '素材修改自动保存。';
  }
  function buttons() {
    const chosen = state.library.find(t => t.mime && t.id === selected);
    const create = clips && cloud && chosen && edit.hidden;
    const canApply = edit.hidden && (apply ? (clips ? instant : !archive) :
      !!visit.choose && !clips && !archive && !!input.value.trim());
    const valid = clips ? chosen && (!needsText || transcript().trim()) : input.value.trim() || useDefault;
    q('#cloudCreate').disabled = busy;
    q('#cloudCreate').hidden = !create;
    q('#toneApply').hidden = !canApply;
    q('#toneApply').disabled = busy || !valid;
    q('#toneApply').textContent = clips ? '选用录音' : useDefault ? '选用默认音色' : '选用音色';
    q('#doneLibrary').hidden = !!create || canApply;
    q('#doneLibrary').disabled = busy;
    q('#resetTone').hidden = !apply || archive || protocol === 'gpt_sovits';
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
    if (onlineSearchBtn) onlineSearchBtn.disabled = busy || onlineState.loading;
  }
  let lastTagBarKey = '';
  function renderTagBar(term) {
    const showTags = hasTagFilters && !clips && !archive && !onlineMode;
    tagsBar.hidden = !showTags;
    if (!showTags) {
      lastTagBarKey = '';
      return;
    }
    const searching = !!term;
    tagsBar.classList.toggle('is-searching', searching);
    const key = (searching ? 'search' : activeTag) + ':' + tagChips.length;
    if (key === lastTagBarKey) return;
    lastTagBarKey = key;
    const prevLeft = tagsBar.scrollLeft;
    tagsBar.innerHTML = tagChips
      .map((c) => {
        const on = !searching && activeTag === c.key;
        return `<button type="button" class="tone-chip${on ? ' on' : ''}" role="tab" aria-selected="${on}" data-tag="${esc(c.key)}"><span>${esc(c.label)}</span><small>${c.count}</small></button>`;
      })
      .join('');
    tagsBar.scrollLeft = prevLeft;
  }
  function renderSelectedCard() {
    // Online filters replace the page, not the current selection or its playing sample.
    const id = input.value.trim();
    const hit = onlineState.items.find(item => item.voice === id);
    if (onlineState.selected?.voice !== id || (hit && !playingPreviewUrl && !loadingPreviewUrl))
      onlineState.selected = hit;
    const info = !clips && !archive ? currentToneInfo() : null;
    selectedCard.hidden = !info;
    const sample = onlineState.selected?.preview_url;
    if (playingPreviewUrl && playingPreviewUrl !== sample || loadingPreviewUrl && loadingPreviewUrl !== sample)
      stopOnlinePreview();
    if (!info) return selectedCard.replaceChildren();
    selectedCard.innerHTML = `<div class="tone-selected-head"><strong class="cut">${esc(info.title)}</strong>${info.tag ? `<span class="tone-badge">${esc(info.tag)}</span>` : ''}</div><small class="cut tone-selected-id">${esc(info.sub)}</small>${info.note ? `<small class="cut tone-selected-note" title="${esc(info.note)}">${esc(info.note)}</small>` : ''}`;
    if (sample) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'btn soft online-play';
      play.disabled = loadingPreviewUrl === sample;
      play.textContent = playingPreviewUrl === sample ? '停止样音' : '播放样音';
      play.onclick = () => playOnlineSample(sample);
      selectedCard.append(play);
    }
  }
  tagsBar.onclick = (e) => {
    const btn = e.target.closest('[data-tag]');
    if (!btn || busy) return;
    activeTag = btn.dataset.tag;
    if (search.value) search.value = '';
    list.scrollTop = 0;
    render();
    const activeChip = tagsBar.querySelector('.tone-chip.on');
    activeChip?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  };
  list.onclick = (e) => {
    if (e.target.closest('.online-more')) {
      if (!busy && !onlineState.loading && onlineState.hasMore) fetchOnline({ append: true });
      return;
    }
    const row = e.target.closest('.option-row');
    if (!row || busy) return;
    const kind = row.dataset.kind;
    const idx = Number(row.dataset.idx);
    if (kind === 'online') {
      const t = renderedOnlineRows[idx];
      if (!t) return;
      if (e.target.closest('.online-add-account')) {
        request(
          {
            action: 'add_shared',
            source,
            public_owner_id: t.public_owner_id,
            voice: t.voice,
            name: t.name,
          },
          (r) => {
            if (!r.voice) throw Error('未返回音色 ID');
            if (r.target_changed) {
              discardOnline();
              msg.textContent = '已加入原 ElevenLabs 音色库。连接已变更，未保存或选用。可复制原服务返回的音色 ID。';
              showReturnedId(r.voice, '原服务返回的音色 ID');
              return;
            }
            setToneId(r.voice);
            msg.textContent = r.unsaved
              ? '已加入 ElevenLabs 账号，但本地保存失败，ID：' + r.voice
              : '已加入 ElevenLabs 账号并存为本地预设';
            render({ preserveScroll: true });
          }
        );
        return;
      }
      if (e.target.closest('.online-save-preset')) {
        request({ action: 'preset', source, name: t.name, voice: t.voice }, () => {
          setToneId(t.voice);
          msg.textContent = '已存为本地预设：' + t.name;
          render({ preserveScroll: true });
        });
        return;
      }
      if (!e.target.closest('.option-main')) return;
      setToneId(t.voice, true);
      msg.textContent = '';
      render({ preserveScroll: true });
      return;
    }
    if (kind === 'builtin') {
      const t = renderedOfficialRows[idx];
      if (!t || !e.target.closest('.option-main')) return;
      setToneId(t.voice);
      msg.textContent = '';
      render({ preserveScroll: true });
      return;
    }
    const t = renderedCustomRows[idx];
    if (!t) return;
    if (e.target.closest('.rename')) return manage('rename', t);
    if (e.target.closest('.trash')) return manage('delete', t);
    if (!e.target.closest('.option-main')) return;
    if (clips) {
      changeClip(t.id);
      msg.textContent = '';
      render({ preserveScroll: true });
      if (!panel.hidden && matchMedia('(max-width: 740px)').matches)
        panel.scrollIntoView({ block: 'nearest' });
    } else if (archive) {
      q('#archiveId').value = t.voice;
      msg.textContent = '';
      render({ preserveScroll: true });
    } else {
      setToneId(t.voice);
      msg.textContent = '';
      render({ preserveScroll: true });
    }
  };
  q('#listenClip').onclick = () => {
    if (selected) request({ action: 'read', id: selected }, async (r) => {
        audio.src = 'data:' + r.mime + ';base64,' + r.audio;
        audio.hidden = false;
        audio.scrollIntoView({ block: 'nearest' });
        try {
          await audio.play();
        } catch {
          msg.textContent = '请点击播放器试听，或检查文件格式。';
        }
      });
  };
  list.ondblclick = (e) => {
    if (clips || archive || !apply || busy) return;
    const row = e.target.closest('.option-row');
    if (!row || !e.target.closest('.option-main')) return;
    const idx = Number(row.dataset.idx);
    const kind = row.dataset.kind;
    const t =
      kind === 'builtin'
        ? renderedOfficialRows[idx]
        : kind === 'online'
          ? renderedOnlineRows[idx]
          : renderedCustomRows[idx];
    if (!t) return;
    setToneId(t.voice, kind === 'online');
    q('#toneApply').click();
  };
  function render({ preserveScroll = false } = {}) {
    const prevScroll = preserveScroll ? list.scrollTop : 0;
    edit.hidden = true;
    search.disabled = false;
    edit.replaceChildren();
    card.classList.toggle('is-clips', clips);
    card.classList.toggle('is-tones', !clips);
    q('#tonePanel').hidden = clips;
    q('#archive').hidden = clips;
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
    const showModeBar = !!discCfg && !clips && !archive;
    modeBar.hidden = !showModeBar;
    const inOnline = showModeBar && onlineMode;
    if (showModeBar) {
      q('#modeLocal').classList.toggle('on', !onlineMode);
      q('#modeLocal').setAttribute('aria-selected', String(!onlineMode));
      q('#modeOnline').classList.toggle('on', onlineMode);
      q('#modeOnline').setAttribute('aria-selected', String(onlineMode));
      q('#onlineMeta').textContent = onlineMode
        ? onlineState.loading
          ? '正在查询…'
          : onlineState.loaded
            ? `已载入 ${onlineState.items.length} 条`
            : '按需在线拉取'
        : '';
    }
    onlineControls.hidden = !inOnline;
    onlineSearchBtn.hidden = !inOnline;
    if (inOnline) {
      onlineSearchBtn.textContent = onlineState.loading
        ? '查询中…'
        : discCfg.clientFilter && onlineState.loaded
          ? '刷新'
          : discCfg.btnLabel;
    }
    search.placeholder = clips
      ? '搜索音频名称'
      : inOnline
        ? discCfg.placeholder
        : hasTagFilters
          ? '全量搜索名称、语种或音色 ID'
          : '搜索名称、语言或音色 ID';

    q('#archive').hidden = clips || !source || !detached.length || inOnline;
    q('#archive').textContent = archive ? '返回当前服务' : '查看失效服务的预设（' + detached.length + '）';
    q('#archiveLabel').hidden = !archive;
    q('#idField').hidden = q('#addTone').hidden = archive;
    q('#presetTitle').textContent = archive
      ? '失效服务的预设仍可改名或删除。'
      : useDefault
        ? '已选当前服务默认音色。'
        : inOnline
          ? discCfg.hint
          : officialVoices.length
            ? '点选内置音色或手填 ID。'
            : '可手填 ID 并存为本地预设。';
    const term = search.value.trim().toLowerCase();
    const match = t => {
      if (!term) return true;
      const preset = clips || archive ? null : officialById.get(t.voice);
      const { languages, gender } = toneMetadata(serviceProto, preset, inOnline ? t : null);
      return [t.name, t.voice, t.tag, t.meta, t.note, t.language, t.desc, ...languages, gender]
        .join(' ').toLowerCase().includes(term);
    };

    renderTagBar(term);
    renderSelectedCard();

    if (clips || archive) {
      const pool = clips ? state.library.filter((t) => t.mime) : detached;
      const rows = pool.filter(match);
      renderedCustomRows = rows;
      renderedOfficialRows = [];
      renderedOnlineRows = [];
      q('#toneCount').textContent = term ? rows.length + ' / ' + pool.length : '共 ' + pool.length + ' 项';
      list.innerHTML =
        rows
          .map((t, idx) => {
            const active = clips ? selected === t.id : q('#archiveId').value === t.voice;
            return `<div class="option-row ${active ? 'selected' : ''}" data-kind="custom" data-idx="${idx}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${clips && textDrafts.has(t.id) ? '有未保存的原文 · ' : ''}${clips ? (t.mime === 'audio/wav' ? 'WAV' : 'MP3') + ' · ' + Math.ceil(t.size / 1024) + ' KB' : esc(t.voice)}</small></span></button>
    <div class="option-tools">
    <button class="icon rename" aria-label="重命名">${icon('pen')}</button><button class="icon trash" aria-label="删除">${icon('bin')}</button></div></div>`;
          })
          .join('') ||
        `<small class="tone-empty">${term ? '没有匹配的条目' : clips ? '暂无参考音频' : '暂无音色 ID'}</small>`;
      if (preserveScroll) list.scrollTop = prevScroll;
      buttons();
      return;
    }

    if (inOnline) {
      renderedCustomRows = [];
      renderedOfficialRows = [];
      const curVal = input.value.trim();
      const savedSet = new Set(
        state.library.filter((t) => t.source === source && !t.mime).map((t) => t.voice)
      );
      let rows = onlineState.items;
      if (discCfg.clientFilter && onlineState.loaded) {
        if (serviceProto === 'edge_tts' && onlineState.localLang) {
          const lf = onlineState.localLang;
          rows = rows.filter((t) =>
            lf === 'multi'
              ? String(t.voice || '').includes('Multilingual')
              : String(t.language || '').toLowerCase().startsWith(lf)
          );
        }
        if (term) rows = rows.filter(match);
      }
      renderedOnlineRows = rows;
      q('#toneCount').textContent = onlineState.loading
        ? '查询中…'
        : !onlineState.loaded
          ? ''
          : discCfg.clientFilter && (term || onlineState.localLang)
            ? rows.length + ' / ' + onlineState.items.length
            : onlineState.totalIsExact && onlineState.total != null
              ? rows.length + ' / ' + onlineState.total
              : rows.length + (onlineState.hasMore ? '+' : '') + ' 项';

      if (onlineState.loading && !onlineState.items.length) {
        list.innerHTML = '<small class="tone-empty">正在向语音服务查询在线音色…</small>';
      } else if (onlineState.error && !onlineState.items.length) {
        list.innerHTML = `<small class="tone-empty tone-error">${esc(onlineState.error)}</small>`;
      } else if (!onlineState.loaded) {
        list.innerHTML = `<div class="tone-empty online-intro"><strong>${esc(discCfg.tabLabel)}</strong><small>${esc(discCfg.hint)}</small><small>点击上方「${esc(discCfg.btnLabel)}」或按回车开始加载。</small></div>`;
      } else if (!rows.length) {
        list.innerHTML = `<small class="tone-empty">${onlineState.error ? esc(onlineState.error) : '没有匹配的在线音色，请调整关键词或筛选条件'}</small>`;
      } else {
        const parts = rows.map((t, idx) => {
          const active = curVal === t.voice;
          const saved = savedSet.has(t.voice);
          const subLine = [t.voice, t.desc, t.author].filter(Boolean).join(' · ');
          const saveBtn = t.can_add
            ? `<button type="button" class="icon online-add-account" aria-label="加入账号并存为预设" title="加入 ElevenLabs 账号并存为预设">${icon(saved ? 'check' : 'download')}</button>`
            : `<button type="button" class="icon online-save-preset" aria-label="${saved ? '已存为预设' : '存为本地预设'}" title="${saved ? '已存为本地预设' : '存为本地预设'}" ${saved ? 'disabled' : ''}>${icon(saved ? 'check' : 'plus')}</button>`;
          return `<div class="option-row online-row ${active ? 'selected' : ''}" data-kind="online" data-idx="${idx}">
    <button type="button" class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut">${esc(subLine)}</small></span>${t.tag ? `<span class="tone-badge">${esc(t.tag)}</span>` : ''}</button>
    <div class="option-tools">${saveBtn}</div></div>`;
        });
        if (onlineState.error) {
          parts.push(`<small class="tone-empty tone-error">${esc(onlineState.error)}</small>`);
        }
        if (onlineState.hasMore) {
          parts.push(
            `<button type="button" class="btn soft online-more" ${onlineState.loading ? 'disabled' : ''}>${onlineState.loading ? '正在加载更多…' : '加载更多'}</button>`
          );
        }
        list.innerHTML = parts.join('');
      }
      if (preserveScroll) list.scrollTop = prevScroll;
      buttons();
      return;
    }

    const customPool = state.library.filter((t) => t.source === source && !t.mime);
    const customRows = customPool.filter(match);
    // Searching always scans the full official catalog; otherwise respect the active category chip.
    const officialPool =
      term || !hasTagFilters || activeTag === '__all__'
        ? officialVoices
        : activeTag === '__featured__'
          ? featuredVoices
          : officialVoices.filter((t) => t.tag === activeTag);
    const officialRows = term ? officialVoices.filter(match) : officialPool;
    renderedCustomRows = customRows;
    renderedOfficialRows = officialRows;
    renderedOnlineRows = [];

    const totalPool = customPool.length + officialVoices.length;
    const totalShown = customRows.length + officialRows.length;
    q('#toneCount').textContent = term
      ? '全量 ' + totalShown + ' / ' + totalPool
      : totalShown < totalPool
        ? totalShown + ' / ' + totalPool
        : '共 ' + totalPool + ' 项';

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
    <small class="cut tone-id">${esc(t.voice)}</small></span></button>
    <div class="option-tools"><button class="icon rename" aria-label="重命名">${icon('pen')}</button><button class="icon trash" aria-label="删除">${icon('bin')}</button></div></div>`;
          })
          .join('')
      );
    }
    if (officialRows.length) {
      const groupLabel = term
        ? '全量搜索结果'
        : !hasTagFilters || activeTag === '__all__'
          ? '官方内置音色'
          : activeTag === '__featured__'
            ? '精选官方音色'
            : `官方 · ${activeTag}`;
      const groupNote = term
        ? `${officialRows.length} 项`
        : `${officialRows.length} · 点击即选`;
      parts.push(
        `<div class="tone-group-title"><span>${esc(groupLabel)}</span><small>${esc(groupNote)}</small></div>`
      );
      parts.push(
        officialRows
          .map((t, idx) => {
            const active = curVal === t.voice;
            return `<div class="option-row builtin-row ${active ? 'selected' : ''}" data-kind="builtin" data-idx="${idx}">
    <button class="option-main" aria-pressed="${active}"><span class="option-copy"><strong class="cut">${esc(t.name)}</strong>
    <small class="cut tone-id">${esc(t.voice)}</small></span>${t.tag ? `<span class="tone-badge">${esc(t.tag)}</span>` : ''}</button></div>`;
          })
          .join('')
      );
    }
    list.innerHTML =
      parts.join('') ||
      `<small class="tone-empty">${term ? '没有匹配的音色，可直接在下方手填 ID' : '暂无音色 ID，可手动输入并存为预设'}</small>`;
    if (preserveScroll) {
      list.scrollTop = prevScroll;
    } else if (!didInitialScroll) {
      didInitialScroll = true;
      list.querySelector('.option-row.selected')?.scrollIntoView({ block: 'nearest' });
    }
    buttons();
  }

  function showReturnedId(voice, label) {
    const id = document.createElement('input');
    id.readOnly = true;
    id.setAttribute('aria-label', label);
    id.value = voice;
    id.onclick = () => id.select();
    msg.append(id);
  }

  async function request(body, done, prepare) {
    if (busy) return;
    const cloudWrite = body.action === 'clone' || body.action === 'add_shared';
    const exclusive = body.action === 'delete' || cloudWrite;
    if (
      exclusive &&
      (syncState.failed || syncState.saving || syncState.deleting || snapshot() !== syncState.baseline)
    ) {
      msg.textContent = '请先完成顶部的配置保存，再继续操作。';
      msg.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (exclusive) body.revision = syncState.revision;
    if (cloudWrite && source.startsWith('p:')) body.host_revision = hostRevision;
    if (body.action === 'delete') syncState.deleting = true;
    busy = true;
    buttons();
    msg.textContent =
      body.action === 'upload'
        ? '正在上传…'
        : body.action === 'clone'
          ? '正在检查录音并创建音色，请勿重复提交…'
          : body.action === 'add_shared'
            ? '正在添加到 ElevenLabs 账号并保存预设…'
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
        if (onlineState.loaded || onlineState.loading) discardOnline();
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
          : '') + (visit.draft?.sample_id === t.id ? '<p>当前草稿也需要重选音色。</p>' : '')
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
    q('#editCancel').onclick = () => render({ preserveScroll: true });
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
            else if (!t.mime && input.value.trim() === t.voice) setToneId('');
            if (t.mime) {
              if (!state.library.some((item) => item.id === t.id)) textDrafts.delete(t.id);
              const clear = (v) => {
                if (v?.sample_id !== t.id) return;
                delete v.sample_id;
                delete v.sample_text;
                v.tone_missing = true;
              };
              users.forEach(clear);
              const draft = visit.draft;
              draft?.drafts?.forEach(clear);
              if (draft?.sample_id === t.id) {
                clear(draft);
                $('#toneSelect')?.dispatchEvent(new Event('missing'));
              }
              affected.forEach(refresh);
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
    search.value = onlineMode ? onlineState.lastQuery : '';
    clips = false;
    stop();
    msg.textContent = '';
    list.scrollTop = 0;
    render();
  };
  q('#clips').onclick = () => {
    search.value = '';
    clips = true;
    stopOnlinePreview();
    msg.textContent = '';
    list.scrollTop = 0;
    render();
  };
  search.oninput = () => {
    if (onlineMode && !discCfg?.clientFilter && !clips && !archive) return;
    list.scrollTop = 0;
    render();
  };
  input.oninput = () => {
    useDefault = onlineState.pickedOnline = false;
    render({ preserveScroll: true });
  };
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
          visit.uploaded?.(source, r.id);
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
  if (cloud && protocol === 'openai') {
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
    if (source.startsWith('p:')) {
      const saved = state.voices.find(v => v.id === d.id && sourceKey(v) === source);
      if (saved) body.preset_id = saved.id;
      body.target_model = targetModel;
    }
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
        setToneId(r.pending ? '' : r.voice);
        onlineMode = false;
        search.value = '';
        archive = false;
        clips = false;
        stop();
        render();
        if (r.pending) {
          msg.textContent = '已提交创建，请稍后到服务后台确认就绪，别重复提交。先复制下面音色 ID，可用后手动填入。';
          showReturnedId(r.voice, '待确认的音色 ID');
          return;
        }
        msg.textContent = r.unsaved
          ? '已创建，但保存预设失败。请记下音色 ID：' + r.voice
          : '已创建并保存为预设。';
      },
      async () => {
        const ref = await bounded(bridge.apiPost('library', {
          action: 'read', id: body.id, source, host_revision: hostRevision, target_model: targetModel,
        }));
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
      q('#referenceText').value = transcript();
    }
    render();
    if (visit.manage) {
      const item = state.library.find(item => item.id === visit.manage.id);
      if (item) manage(visit.manage.action, item);
      visit.manage = null;
    }
  });
}

export { openLibrary };
