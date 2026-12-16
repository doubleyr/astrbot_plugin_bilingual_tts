const bridge = window.AstrBotPluginView;

const PREVIEW_PLACEHOLDERS = {
  日语: "こんにちは、音声テストです。",
  英语: "Hello, this is a voice preview.",
  韩语: "안녕하세요, 음성 테스트입니다.",
  粤语: "你好呀，呢個係語音試聽測試。",
  中文: "你好呀，这是一段语音试听测试。",
  跟随正文: "你好呀，这是一段语音试听测试。",
};

const OUTPUT_LABELS = {
  voice_then_text: "语音在前",
  text_then_voice: "文字在前",
  voice_only: "仅发语音",
};

const TENDENCY_TIERS = [
  { max: 20, label: "极低意愿", hint: "极低意愿：仅在对方明确要求或情绪极强时开口" },
  { max: 45, label: "偏低意愿", hint: "偏低意愿：克制开口，只挑最有情绪起伏的简短互动" },
  { max: 75, label: "适中意愿", hint: "适中意愿：日常短句开口，长文、代码或列表保持静默" },
  { max: 99, label: "偏高意愿", hint: "偏高意愿：除大段代码或长列表外，多数对话都会开口" },
  { max: 100, label: "极高意愿", hint: "极高意愿：除纯代码/长表格等明显不适合朗读的内容外，几乎必说" },
];

function getTendencyTier(val) {
  const n = Math.max(1, Math.min(100, Math.round(Number(val) || 100)));
  for (const tier of TENDENCY_TIERS) {
    if (n <= tier.max) return tier;
  }
  return TENDENCY_TIERS[TENDENCY_TIERS.length - 1];
}

const el = {
  versionBadge: document.getElementById("version-badge"),
  statusDot: document.getElementById("status-dot"),
  statusSummary: document.getElementById("status-summary"),
  enableLabel: document.getElementById("enable-label"),
  nativeWarning: document.getElementById("native-warning"),
  toast: document.getElementById("toast"),
  toastText: document.getElementById("toast-text"),
  saveBtn: document.getElementById("save-btn"),
  floatingSaveBar: document.getElementById("floating-save-bar"),
  floatingText: document.getElementById("floating-text"),
  floatingDiscardBtn: document.getElementById("floating-discard-btn"),
  floatingSaveBtn: document.getElementById("floating-save-btn"),
  enable: document.getElementById("enable"),
  wrapOfficialTts: document.getElementById("wrap-official-tts"),
  ttsProvider: document.getElementById("tts_provider_id"),
  enableAdvancedTts: document.getElementById("enable_advanced_tts"),
  advTtsBadge: document.getElementById("adv-tts-badge"),
  wrapCustomTts: document.getElementById("wrap-custom-tts"),
  customTtsList: document.getElementById("custom-tts-list"),
  btnAddCustomTts: document.getElementById("btn-add-custom-tts"),
  cttsModal: document.getElementById("custom-tts-modal"),
  cttsModalTitle: document.getElementById("ctts-modal-title"),
  cttsCloseX: document.getElementById("ctts-close-x"),
  cttsName: document.getElementById("ctts-name"),
  cttsProtocol: document.getElementById("ctts-protocol"),
  cttsBaseUrl: document.getElementById("ctts-base-url"),
  cttsApiKey: document.getElementById("ctts-api-key"),
  cttsModel: document.getElementById("ctts-model"),
  cttsVoiceId: document.getElementById("ctts-voice-id"),
  cttsSpeed: document.getElementById("ctts-speed"),
  cttsVolumeWrap: document.getElementById("ctts-volume-wrap"),
  cttsVolume: document.getElementById("ctts-volume"),
  cttsFormat: document.getElementById("ctts-format"),
  cttsCancel: document.getElementById("ctts-cancel"),
  cttsSave: document.getElementById("ctts-save"),
  previewText: document.getElementById("preview-text"),
  previewBtn: document.getElementById("preview-btn"),
  previewBtnIcon: document.getElementById("preview-btn-icon"),
  previewSpinner: document.getElementById("preview-spinner"),
  previewBtnLabel: document.getElementById("preview-btn-label"),
  previewPlayerWrap: document.getElementById("preview-player-wrap"),
  playerToggle: document.getElementById("player-toggle"),
  iconPlay: document.getElementById("icon-play"),
  iconPause: document.getElementById("icon-pause"),
  playerEq: document.getElementById("player-eq"),
  playerProgressBar: document.getElementById("player-progress-bar"),
  playerProgressFill: document.getElementById("player-progress-fill"),
  playerTime: document.getElementById("player-time"),
  previewUsed: document.getElementById("preview-used"),
  previewAudio: document.getElementById("preview-audio"),
  voiceLanguage: document.getElementById("voice_language"),
  langChips: document.getElementById("lang-chips"),
  enableSmartJudge: document.getElementById("enable_smart_judge"),
  groupSmart: document.getElementById("group-smart"),
  speakTendency: document.getElementById("speak_tendency"),
  tendencyValue: document.getElementById("tendency-value"),
  tendencyHint: document.getElementById("tendency-hint"),
  enableCustomJudge: document.getElementById("enable_custom_judge"),
  wrapCustomJudge: document.getElementById("wrap-custom-judge"),
  customJudgeRules: document.getElementById("custom_judge_rules"),
  outputModeGroup: document.getElementById("output-mode-group"),
  enableTextClean: document.getElementById("enable_text_clean"),
  wrapCustomClean: document.getElementById("wrap-custom-clean"),
  customCleanRules: document.getElementById("custom_clean_rules"),
  enableWhitelist: document.getElementById("enable_whitelist"),
  whitelistCountPill: document.getElementById("whitelist-count-pill"),
  wrapWhitelist: document.getElementById("wrap-whitelist"),
  whitelistChips: document.getElementById("whitelist-chips"),
  btnPickWhitelist: document.getElementById("btn-pick-whitelist"),
  enableBlacklist: document.getElementById("enable_blacklist"),
  blacklistCountPill: document.getElementById("blacklist-count-pill"),
  wrapBlacklist: document.getElementById("wrap-blacklist"),
  blacklistChips: document.getElementById("blacklist-chips"),
  btnPickBlacklist: document.getElementById("btn-pick-blacklist"),
  advancedCard: document.getElementById("advanced-card"),
  advancedTrigger: document.getElementById("advanced-trigger"),
  advancedBodyWrap: document.getElementById("advanced-body-wrap"),
  maxVoiceLength: document.getElementById("max_voice_length"),
  groupCooldown: document.getElementById("group_cooldown"),
  autoCleanCache: document.getElementById("auto_clean_cache"),
  customPromptTemplate: document.getElementById("custom_prompt_template"),
  umoModal: document.getElementById("umo-modal"),
  modalCloseX: document.getElementById("modal-close-x"),
  modalSelectedCount: document.getElementById("modal-selected-count"),
  modalSelectedBox: document.getElementById("modal-selected-box"),
  tabRecorded: document.getElementById("tab-recorded"),
  tabManual: document.getElementById("tab-manual"),
  panelRecorded: document.getElementById("panel-recorded"),
  panelManual: document.getElementById("panel-manual"),
  modalSearch: document.getElementById("modal-search"),
  modalRefreshBtn: document.getElementById("modal-refresh-btn"),
  modalSessionList: document.getElementById("modal-session-list"),
  modalManualInput: document.getElementById("modal-manual-input"),
  modalManualAdd: document.getElementById("modal-manual-add"),
  modalCancel: document.getElementById("modal-cancel"),
  modalConfirm: document.getElementById("modal-confirm"),
};

const state = {
  outputMode: "voice_then_text",
  customTtsModels: [],
  activeCustomTtsId: "",
  editingCustomTtsId: null,
  whitelistUmos: [],
  blacklistUmos: [],
  sessions: [],
  sessionMap: new Map(),
  modalTarget: null,
  modalDraft: [],
  toastTimer: null,
  isApplying: false,
  baselineConfig: null,
  baselineSnapshot: "",
};

function setOpen(node, open) {
  if (!node) return;
  node.dataset.open = open ? "true" : "false";
}

function setSessions(list) {
  state.sessions = Array.isArray(list) ? list : [];
  state.sessionMap = new Map();
  for (const s of state.sessions) {
    if (s && s.umo) state.sessionMap.set(s.umo, s);
  }
}

function flattenConfig(cfg) {
  const adv = cfg.advanced || {};
  return {
    enable: cfg.enable,
    tts_provider_id: cfg.tts_provider_id,
    voice_language: cfg.voice_language,
    enable_smart_judge: cfg.enable_smart_judge,
    speak_tendency: cfg.speak_tendency,
    enable_custom_judge: cfg.enable_custom_judge,
    custom_judge_rules: cfg.custom_judge_rules,
    enable_advanced_tts: cfg.enable_advanced_tts,
    active_custom_tts_id: cfg.active_custom_tts_id,
    custom_tts_models: JSON.stringify(cfg.custom_tts_models || []),
    output_mode: cfg.output_mode,
    enable_whitelist: cfg.enable_whitelist,
    whitelist_umos: JSON.stringify(cfg.whitelist_umos || []),
    enable_blacklist: cfg.enable_blacklist,
    blacklist_umos: JSON.stringify(cfg.blacklist_umos || []),
    enable_text_clean: adv.enable_text_clean,
    custom_clean_rules: adv.custom_clean_rules,
    max_voice_length: adv.max_voice_length,
    group_cooldown: adv.group_cooldown,
    auto_clean_cache: adv.auto_clean_cache,
    custom_prompt_template: adv.custom_prompt_template,
  };
}

function countChangedFields(currentPayload) {
  if (!state.baselineConfig) return 0;
  const a = flattenConfig(state.baselineConfig);
  const b = flattenConfig(currentPayload);
  let diff = 0;
  for (const key of Object.keys(a)) {
    if (a[key] !== b[key]) diff += 1;
  }
  return diff;
}

function updateLiveStatus() {
  const enabled = Boolean(el.enable.checked);
  el.enableLabel.textContent = enabled ? "已启用" : "已暂停";
  el.statusDot.classList.toggle("is-off", !enabled);

  if (!enabled) {
    el.statusSummary.textContent = "已暂停接管，仅输出文字回复";
    return;
  }
  const lang = (el.voiceLanguage.value || "").trim() || "日语";
  const tendency = parseIntOrDefault(el.speakTendency.value, 50, 1, 100);
  const baseMode = el.enableSmartJudge.checked
    ? `智能判断 · 倾向 ${tendency}`
    : `纯概率 ${tendency}%`;
  const modeText = el.enableAdvancedTts.checked ? `高级TTS · ${baseMode}` : baseMode;
  const outText = OUTPUT_LABELS[state.outputMode] || "语音在前";
  el.statusSummary.textContent = `${modeText} · ${lang} · ${outText}`;
}

function setDirty(dirty, diffCount = 0) {
  setOpen(el.floatingSaveBar, dirty);
  if (dirty) {
    el.floatingText.textContent =
      diffCount > 0 ? `有 ${diffCount} 项未保存更改` : "有未保存的修改";
  }
}

function markDirty() {
  updateLiveStatus();
  if (!state.isApplying) {
    const payload = buildConfigPayload();
    const dirty = state.baselineSnapshot
      ? JSON.stringify(payload) !== state.baselineSnapshot
      : true;
    setDirty(dirty, dirty ? countChangedFields(payload) : 0);
  }
}

function showToast(message, isError = false) {
  if (state.toastTimer) clearTimeout(state.toastTimer);
  el.toastText.textContent = message;
  el.toast.classList.toggle("is-error", isError);
  el.toast.classList.add("is-visible");
  el.toast.setAttribute("aria-hidden", "false");
  state.toastTimer = setTimeout(() => {
    el.toast.classList.remove("is-visible");
    el.toast.setAttribute("aria-hidden", "true");
  }, 2800);
}

function populateSelect(selectEl, providers, currentValue, defaultLabel) {
  const frag = document.createDocumentFragment();
  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = defaultLabel;
  frag.appendChild(defaultOpt);

  let foundCurrent = !currentValue;
  for (const item of providers || []) {
    const opt = document.createElement("option");
    opt.value = item.id;
    opt.textContent = item.label || item.id;
    if (item.id === currentValue) foundCurrent = true;
    frag.appendChild(opt);
  }

  if (currentValue && !foundCurrent) {
    const fallbackOpt = document.createElement("option");
    fallbackOpt.value = currentValue;
    fallbackOpt.textContent = `${currentValue}（当前已保存）`;
    frag.appendChild(fallbackOpt);
  }
  selectEl.innerHTML = "";
  selectEl.appendChild(frag);
  selectEl.value = currentValue || "";
}

function syncLangUI() {
  const val = (el.voiceLanguage.value || "").trim() || "日语";
  for (const btn of el.langChips.querySelectorAll(".chip")) {
    btn.classList.toggle("active", btn.dataset.lang === val);
  }
  el.previewText.placeholder =
    PREVIEW_PLACEHOLDERS[val] || `输入${val}或中文台词，留空将自动生成${val}试听`;
}

function moveSegThumb(groupEl, index) {
  const thumb = groupEl.querySelector(".seg-thumb");
  if (!thumb) return;
  thumb.style.transform = `translateX(${index * 100}%)`;
}

function setOutputMode(mode) {
  const valid = ["voice_then_text", "text_then_voice", "voice_only"];
  const idx = valid.indexOf(mode);
  state.outputMode = idx >= 0 ? mode : "voice_then_text";
  for (const btn of el.outputModeGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("active", btn.dataset.output === state.outputMode);
  }
  moveSegThumb(el.outputModeGroup, idx >= 0 ? idx : 0);
}

function syncTendencyUI() {
  const val = parseIntOrDefault(el.speakTendency.value, 50, 1, 100);
  const smartOn = Boolean(el.enableSmartJudge.checked);
  const pct = ((val - 1) / 99) * 100;
  el.speakTendency.style.setProperty("--range-pct", `${pct.toFixed(2)}%`);
  if (smartOn) {
    const tier = getTendencyTier(val);
    el.tendencyValue.textContent = `${val} · ${tier.label}`;
    el.tendencyHint.textContent = tier.hint;
  } else {
    el.tendencyValue.textContent = val >= 100 ? "100% · 每条必发" : `${val}% · 纯概率`;
    el.tendencyHint.textContent =
      val >= 100
        ? "纯概率模式：每条回复都会触发语音合成（受最大字数与冷却限制）"
        : `纯概率模式：每条回复有 ${val}% 的概率触发语音（未命中零额外 Token）`;
  }
}

function syncVisibility() {
  const advOn = Boolean(el.enableAdvancedTts.checked);
  setOpen(el.wrapOfficialTts, !advOn);
  setOpen(el.wrapCustomTts, advOn);
  el.advTtsBadge.classList.toggle("hidden", !advOn);
  setOpen(el.groupSmart, el.enableSmartJudge.checked);
  setOpen(el.wrapCustomJudge, el.enableCustomJudge.checked);
  setOpen(el.wrapCustomClean, el.enableTextClean.checked);
  setOpen(el.wrapWhitelist, el.enableWhitelist.checked);
  setOpen(el.wrapBlacklist, el.enableBlacklist.checked);

  el.whitelistCountPill.textContent = `${state.whitelistUmos.length} 项`;
  el.whitelistCountPill.classList.toggle(
    "hidden",
    !el.enableWhitelist.checked || state.whitelistUmos.length === 0
  );

  el.blacklistCountPill.textContent = `${state.blacklistUmos.length} 项`;
  el.blacklistCountPill.classList.toggle(
    "hidden",
    !el.enableBlacklist.checked || state.blacklistUmos.length === 0
  );
}

function getUmoDisplay(umo) {
  const found = state.sessionMap.get(umo);
  if (found && found.name && found.name !== umo) {
    return `${found.name} (${umo})`;
  }
  return umo;
}

function renderUmoChips(container, list, onRemove) {
  container.innerHTML = "";
  if (!list.length) {
    const empty = document.createElement("span");
    empty.className = "empty-hint";
    empty.textContent = "暂未选择会话来源";
    container.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const umo of list) {
    const chip = document.createElement("span");
    chip.className = "umo-chip";
    const label = document.createElement("span");
    label.className = "umo-chip-label";
    label.title = umo;
    label.textContent = getUmoDisplay(umo);

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "umo-chip-remove";
    rm.textContent = "×";
    rm.addEventListener("click", () => onRemove(umo));

    chip.appendChild(label);
    chip.appendChild(rm);
    frag.appendChild(chip);
  }
  container.appendChild(frag);
}

function renderCustomTtsList() {
  const container = el.customTtsList;
  container.innerHTML = "";
  if (!state.customTtsModels.length) {
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.style.padding = "8px 4px";
    empty.textContent = "暂无自定义模型，点击右上角「+ 添加模型」（未添加时将自动回退默认 TTS）";
    container.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const m of state.customTtsModels) {
    const isActive = m.id === state.activeCustomTtsId;
    const item = document.createElement("div");
    item.className = `ctts-item${isActive ? " is-active" : ""}`;
    item.addEventListener("click", (ev) => {
      if (ev.target.closest("button")) return;
      state.activeCustomTtsId = m.id;
      renderCustomTtsList();
      markDirty();
    });

    const main = document.createElement("div");
    main.className = "ctts-item-main";
    const radio = document.createElement("span");
    radio.className = "ctts-radio";
    const info = document.createElement("div");
    info.className = "ctts-info";

    const nameRow = document.createElement("div");
    nameRow.className = "ctts-name-row";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = m.name || "未命名模型";
    const tag = document.createElement("span");
    tag.className = "ctts-proto-tag";
    tag.textContent = m.protocol === "openai" ? "OpenAI" : "Fish Audio";
    nameRow.appendChild(nameSpan);
    nameRow.appendChild(tag);

    const meta = document.createElement("div");
    meta.className = "ctts-meta";
    const parts = [];
    if (m.model) parts.push(m.model);
    if (m.voice_id) parts.push(`音色: ${m.voice_id}`);
    parts.push(`语速 ${m.speed ?? 1.0}x`);
    meta.textContent = parts.join(" · ");

    info.appendChild(nameRow);
    info.appendChild(meta);
    main.appendChild(radio);
    main.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "ctts-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn-ghost btn-sm";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => openCustomTtsModal(m));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-ghost btn-sm";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => {
      state.customTtsModels = state.customTtsModels.filter((x) => x.id !== m.id);
      if (state.activeCustomTtsId === m.id) {
        state.activeCustomTtsId = state.customTtsModels[0]?.id || "";
      }
      renderCustomTtsList();
      markDirty();
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    item.appendChild(main);
    item.appendChild(actions);
    frag.appendChild(item);
  }
  container.appendChild(frag);
}

function syncCttsProtocolFields() {
  const isFish = el.cttsProtocol.value !== "openai";
  el.cttsVolumeWrap.classList.toggle("hidden", !isFish);
  el.cttsBaseUrl.placeholder = isFish ? "https://api.fish.audio" : "https://api.openai.com/v1";
  el.cttsModel.placeholder = isFish ? "s1 / s3-pro" : "tts-1 / FunAudioLLM/CosyVoice2-0.5B";
}

function openCustomTtsModal(existing = null) {
  state.editingCustomTtsId = existing ? existing.id : null;
  el.cttsModalTitle.textContent = existing ? "编辑自定义 TTS 模型" : "添加自定义 TTS 模型";
  el.cttsProtocol.value = existing?.protocol || "fish_audio";
  el.cttsName.value = existing?.name || "";
  el.cttsBaseUrl.value = existing?.base_url || (el.cttsProtocol.value === "fish_audio" ? "https://api.fish.audio" : "https://api.openai.com/v1");
  el.cttsApiKey.value = existing?.api_key || "";
  el.cttsModel.value = existing?.model || "";
  el.cttsVoiceId.value = existing?.voice_id || "";
  el.cttsSpeed.value = String(existing?.speed ?? 1.0);
  el.cttsVolume.value = String(existing?.volume ?? 0);
  el.cttsFormat.value = existing?.format || "mp3";
  syncCttsProtocolFields();
  setOpen(el.cttsModal, true);
}

function closeCustomTtsModal() {
  setOpen(el.cttsModal, false);
  state.editingCustomTtsId = null;
}

function saveCustomTtsFromModal() {
  const protocol = el.cttsProtocol.value === "openai" ? "openai" : "fish_audio";
  const name = (el.cttsName.value || "").trim() || (protocol === "fish_audio" ? "Fish Audio 直连" : "OpenAI 兼容直连");
  const base_url = (el.cttsBaseUrl.value || "").trim();
  if (!base_url) {
    showToast("请填写 API 地址", true);
    return;
  }
  const speedNum = Number.parseFloat(el.cttsSpeed.value);
  const speed = Number.isFinite(speedNum) ? Math.max(0.25, Math.min(2.0, speedNum)) : 1.0;
  const volNum = Number.parseFloat(el.cttsVolume.value);
  const volume = Number.isFinite(volNum) ? Math.max(-20, Math.min(20, volNum)) : 0;

  const entry = {
    id: state.editingCustomTtsId || `ctts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    protocol,
    base_url,
    api_key: (el.cttsApiKey.value || "").trim(),
    model: (el.cttsModel.value || "").trim(),
    voice_id: (el.cttsVoiceId.value || "").trim(),
    speed: Math.round(speed * 100) / 100,
    volume: Math.round(volume * 10) / 10,
    format: el.cttsFormat.value || "mp3",
  };

  if (state.editingCustomTtsId) {
    state.customTtsModels = state.customTtsModels.map((x) => (x.id === state.editingCustomTtsId ? entry : x));
  } else {
    state.customTtsModels.push(entry);
    state.activeCustomTtsId = entry.id;
  }
  renderCustomTtsList();
  markDirty();
  closeCustomTtsModal();
}

function renderAllLists() {
  renderUmoChips(el.whitelistChips, state.whitelistUmos, (umo) => {
    state.whitelistUmos = state.whitelistUmos.filter((x) => x !== umo);
    renderAllLists();
    syncVisibility();
    markDirty();
  });
  renderUmoChips(el.blacklistChips, state.blacklistUmos, (umo) => {
    state.blacklistUmos = state.blacklistUmos.filter((x) => x !== umo);
    renderAllLists();
    syncVisibility();
    markDirty();
  });
  syncVisibility();
}

function renderModalSelected() {
  el.modalSelectedCount.textContent = String(state.modalDraft.length);
  el.modalSelectedBox.innerHTML = "";
  if (!state.modalDraft.length) {
    const empty = document.createElement("span");
    empty.className = "empty-hint";
    empty.textContent = "暂无项目";
    el.modalSelectedBox.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const umo of state.modalDraft) {
    const chip = document.createElement("span");
    chip.className = "umo-chip";
    const label = document.createElement("span");
    label.className = "umo-chip-label";
    label.textContent = getUmoDisplay(umo);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "umo-chip-remove";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      state.modalDraft = state.modalDraft.filter((x) => x !== umo);
      renderModalSelected();
      renderModalSessionList();
    });
    chip.appendChild(label);
    chip.appendChild(rm);
    frag.appendChild(chip);
  }
  el.modalSelectedBox.appendChild(frag);
}

function renderModalSessionList() {
  const kw = (el.modalSearch.value || "").trim().toLowerCase();
  el.modalSessionList.innerHTML = "";
  const filtered = state.sessions.filter((s) => {
    if (!kw) return true;
    return (
      (s.name || "").toLowerCase().includes(kw) ||
      (s.umo || "").toLowerCase().includes(kw) ||
      (s.platform || "").toLowerCase().includes(kw)
    );
  });

  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.style.padding = "20px 8px";
    empty.style.textAlign = "center";
    empty.textContent = state.sessions.length
      ? "没有匹配的会话，请换个关键词或切换到「手动输入」"
      : "暂无已记录的会话，机器人收到消息后会自动出现，也可直接手动输入";
    el.modalSessionList.appendChild(empty);
    return;
  }

  const draftSet = new Set(state.modalDraft);
  const frag = document.createDocumentFragment();
  for (const s of filtered) {
    const row = document.createElement("label");
    row.className = "session-item";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = draftSet.has(s.umo);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        if (!state.modalDraft.includes(s.umo)) state.modalDraft.push(s.umo);
      } else {
        state.modalDraft = state.modalDraft.filter((x) => x !== s.umo);
      }
      renderModalSelected();
    });

    const info = document.createElement("div");
    info.className = "session-info";

    const title = document.createElement("div");
    title.className = "session-title";
    title.textContent = s.name || s.umo;
    const umoSpan = document.createElement("span");
    umoSpan.className = "session-umo";
    umoSpan.textContent = ` (${s.umo})`;
    title.appendChild(umoSpan);

    const meta = document.createElement("div");
    meta.className = "session-meta";
    const plat = document.createElement("span");
    plat.textContent = s.platform || "未知";
    const pill = document.createElement("span");
    pill.className =
      "type-pill " +
      (s.chat_type === "私聊"
        ? "is-private"
        : s.chat_type === "群聊"
        ? "is-group"
        : "is-other");
    pill.textContent = s.chat_type || "会话";
    meta.appendChild(plat);
    meta.appendChild(pill);

    info.appendChild(title);
    info.appendChild(meta);
    row.appendChild(cb);
    row.appendChild(info);
    frag.appendChild(row);
  }
  el.modalSessionList.appendChild(frag);
}

function openUmoModal(target) {
  state.modalTarget = target;
  state.modalDraft =
    target === "whitelist" ? [...state.whitelistUmos] : [...state.blacklistUmos];
  el.modalSearch.value = "";
  el.modalManualInput.value = "";
  switchModalTab("recorded");
  renderModalSelected();
  renderModalSessionList();
  setOpen(el.umoModal, true);
}

function closeUmoModal() {
  setOpen(el.umoModal, false);
  state.modalTarget = null;
}

function switchModalTab(tab) {
  const isRec = tab === "recorded";
  el.tabRecorded.classList.toggle("active", isRec);
  el.tabManual.classList.toggle("active", !isRec);
  el.panelRecorded.classList.toggle("hidden", !isRec);
  el.panelManual.classList.toggle("hidden", isRec);
}

function parseIntOrDefault(raw, fallback, minVal, maxVal) {
  if (raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minVal, Math.min(maxVal, parsed));
}

function buildConfigPayload() {
  const rawMaxLen = (el.maxVoiceLength.value || "").trim();
  const rawCooldown = (el.groupCooldown.value || "").trim();
  const tendencyVal = parseIntOrDefault(el.speakTendency.value, 50, 1, 100);

  return {
    enable: Boolean(el.enable.checked),
    tts_provider_id: el.ttsProvider.value || "",
    voice_language: (el.voiceLanguage.value || "").trim() || "日语",
    enable_smart_judge: Boolean(el.enableSmartJudge.checked),
    speak_tendency: tendencyVal,
    enable_custom_judge: Boolean(el.enableCustomJudge.checked),
    custom_judge_rules: (el.customJudgeRules.value || "").trim(),
    enable_advanced_tts: Boolean(el.enableAdvancedTts.checked),
    active_custom_tts_id: state.activeCustomTtsId || "",
    custom_tts_models: state.customTtsModels.map((m) => ({ ...m })),
    output_mode: state.outputMode,
    enable_whitelist: Boolean(el.enableWhitelist.checked),
    whitelist_umos: [...state.whitelistUmos],
    enable_blacklist: Boolean(el.enableBlacklist.checked),
    blacklist_umos: [...state.blacklistUmos],
    advanced: {
      enable_text_clean: Boolean(el.enableTextClean.checked),
      custom_clean_rules: (el.customCleanRules.value || "").trim(),
      max_voice_length: parseIntOrDefault(rawMaxLen, 200, 10, 2000),
      group_cooldown: parseIntOrDefault(rawCooldown, 0, 0, 3600),
      auto_clean_cache: Boolean(el.autoCleanCache.checked),
      custom_prompt_template: (el.customPromptTemplate.value || "").trim(),
    },
  };
}

async function saveConfig() {
  if (el.saveBtn.disabled) return;
  el.saveBtn.disabled = true;
  el.floatingSaveBtn.disabled = true;
  try {
    const payload = buildConfigPayload();
    const res = await bridge.apiPost("config/save", payload);
    if (res && res.config) {
      applyConfig(res.config);
    }
    if (typeof res?.native_tts_enabled === "boolean") {
      setOpen(el.nativeWarning, res.native_tts_enabled);
    }
    setDirty(false);
    showToast("配置已保存并立即生效");
  } catch (err) {
    showToast(`保存失败：${err?.message || "未知错误"}`, true);
  } finally {
    el.saveBtn.disabled = false;
    el.floatingSaveBtn.disabled = false;
  }
}

/* =========================================================
   自定义音频播放器控制
   ========================================================= */
function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function syncPlayerPlayingUI(isPlaying) {
  el.iconPlay.classList.toggle("hidden", isPlaying);
  el.iconPause.classList.toggle("hidden", !isPlaying);
  el.playerEq.classList.toggle("is-playing", isPlaying);
}

function updatePlayerProgress() {
  const cur = el.previewAudio.currentTime || 0;
  const dur = el.previewAudio.duration || 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
  el.playerProgressFill.style.width = `${pct}%`;
  el.playerTime.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
}

async function previewTTS() {
  el.previewBtn.disabled = true;
  el.previewBtnIcon.classList.add("hidden");
  el.previewSpinner.classList.remove("hidden");
  el.previewBtnLabel.textContent = "合成中";

  try {
    el.previewAudio.pause();
    syncPlayerPlayingUI(false);

    const activeCustom = state.customTtsModels.find((m) => m.id === state.activeCustomTtsId) || state.customTtsModels[0] || null;
    const res = await bridge.apiPost("tts/preview", {
      text: (el.previewText.value || "").trim(),
      tts_provider_id: el.ttsProvider.value || "",
      enable_advanced_tts: Boolean(el.enableAdvancedTts.checked),
      custom_tts_id: state.activeCustomTtsId || "",
      custom_tts_model: activeCustom,
      voice_language: (el.voiceLanguage.value || "").trim() || "日语",
    });
    if (!res?.audio_base64) {
      throw new Error("未收到音频数据");
    }
    const mime = res.mime || "audio/wav";
    el.previewAudio.src = `data:${mime};base64,${res.audio_base64}`;
    el.previewUsed.textContent = res.text_used ? `朗读：${res.text_used}` : "试听就绪";
    el.playerProgressFill.style.width = "0%";
    setOpen(el.previewPlayerWrap, true);

    try {
      await el.previewAudio.play();
    } catch (_) {
      // 移动端可能拦截自动播放
    }
  } catch (err) {
    showToast(`试听失败：${err?.message || "未知错误"}`, true);
  } finally {
    el.previewBtn.disabled = false;
    el.previewBtnIcon.classList.remove("hidden");
    el.previewSpinner.classList.add("hidden");
    el.previewBtnLabel.textContent = "试听";
  }
}

function addManualUmo() {
  const val = (el.modalManualInput.value || "").trim();
  if (!val) return;
  if (!state.modalDraft.includes(val)) {
    state.modalDraft.push(val);
  }
  el.modalManualInput.value = "";
  renderModalSelected();
  renderModalSessionList();
}

function bindEvents() {
  // 平滑展开/收起 ? 详情
  document.querySelectorAll(".info-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.detail;
      const box = targetId ? document.getElementById(targetId) : null;
      if (!box) return;
      const willOpen = box.dataset.open !== "true";
      setOpen(box, willOpen);
      btn.classList.toggle("active", willOpen);
    });
  });

  // 高级设置手风琴
  el.advancedTrigger.addEventListener("click", () => {
    const willOpen = el.advancedCard.dataset.open !== "true";
    el.advancedCard.dataset.open = willOpen ? "true" : "false";
    el.advancedTrigger.setAttribute("aria-expanded", willOpen ? "true" : "false");
    setOpen(el.advancedBodyWrap, willOpen);
  });

  // 自定义播放器事件
  el.playerToggle.addEventListener("click", async () => {
    if (!el.previewAudio.src) return;
    if (el.previewAudio.paused) {
      try {
        await el.previewAudio.play();
      } catch (_) {}
    } else {
      el.previewAudio.pause();
    }
  });
  el.previewAudio.addEventListener("play", () => syncPlayerPlayingUI(true));
  el.previewAudio.addEventListener("pause", () => syncPlayerPlayingUI(false));
  el.previewAudio.addEventListener("ended", () => {
    syncPlayerPlayingUI(false);
    updatePlayerProgress();
  });
  el.previewAudio.addEventListener("loadedmetadata", updatePlayerProgress);
  el.previewAudio.addEventListener("timeupdate", updatePlayerProgress);
  el.playerProgressBar.addEventListener("click", (ev) => {
    const dur = el.previewAudio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const rect = el.playerProgressBar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    el.previewAudio.currentTime = ratio * dur;
    updatePlayerProgress();
  });

  // 语言芯片 & 输入
  el.langChips.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".chip");
    if (!btn) return;
    el.voiceLanguage.value = btn.dataset.lang || "日语";
    syncLangUI();
    markDirty();
  });

  el.voiceLanguage.addEventListener("input", () => {
    syncLangUI();
    markDirty();
  });

  // 分段胶囊
  el.outputModeGroup.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".seg-btn");
    if (!btn) return;
    setOutputMode(btn.dataset.output);
    markDirty();
  });

  // 说话倾向滑块
  el.speakTendency.addEventListener("input", () => {
    syncTendencyUI();
    markDirty();
  });

  // 智能判断开关
  el.enableSmartJudge.addEventListener("change", () => {
    syncTendencyUI();
    syncVisibility();
    markDirty();
  });

  // 高级 TTS 开关与自定义模型弹窗
  el.enableAdvancedTts.addEventListener("change", () => {
    syncVisibility();
    markDirty();
  });
  el.btnAddCustomTts.addEventListener("click", () => openCustomTtsModal(null));
  el.cttsProtocol.addEventListener("change", syncCttsProtocolFields);
  el.cttsCloseX.addEventListener("click", closeCustomTtsModal);
  el.cttsCancel.addEventListener("click", closeCustomTtsModal);
  el.cttsSave.addEventListener("click", saveCustomTtsFromModal);
  el.cttsModal.addEventListener("click", (ev) => {
    if (ev.target === el.cttsModal) closeCustomTtsModal();
  });

  // 条件显隐开关
  for (const toggle of [
    el.enableCustomJudge,
    el.enableTextClean,
    el.enableWhitelist,
    el.enableBlacklist,
  ]) {
    toggle.addEventListener("change", () => {
      syncVisibility();
      markDirty();
    });
  }

  for (const inputEl of [
    el.enable,
    el.ttsProvider,
    el.customJudgeRules,
    el.customCleanRules,
    el.maxVoiceLength,
    el.groupCooldown,
    el.autoCleanCache,
    el.customPromptTemplate,
  ]) {
    inputEl.addEventListener("input", markDirty);
    inputEl.addEventListener("change", markDirty);
  }

  // 会话选择器弹窗
  el.btnPickWhitelist.addEventListener("click", () => openUmoModal("whitelist"));
  el.btnPickBlacklist.addEventListener("click", () => openUmoModal("blacklist"));
  el.tabRecorded.addEventListener("click", () => switchModalTab("recorded"));
  el.tabManual.addEventListener("click", () => switchModalTab("manual"));
  el.modalSearch.addEventListener("input", renderModalSessionList);
  el.modalRefreshBtn.addEventListener("click", async () => {
    try {
      const data = await bridge.apiGet("sessions");
      if (Array.isArray(data?.sessions)) {
        setSessions(data.sessions);
        renderModalSessionList();
        renderAllLists();
        showToast("已刷新会话列表");
      }
    } catch (_) {}
  });
  el.modalManualAdd.addEventListener("click", addManualUmo);
  el.modalManualInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addManualUmo();
    }
  });
  el.modalCancel.addEventListener("click", closeUmoModal);
  el.modalCloseX.addEventListener("click", closeUmoModal);
  el.modalConfirm.addEventListener("click", () => {
    if (state.modalTarget === "whitelist") {
      state.whitelistUmos = [...state.modalDraft];
    } else if (state.modalTarget === "blacklist") {
      state.blacklistUmos = [...state.modalDraft];
    }
    renderAllLists();
    markDirty();
    closeUmoModal();
  });
  el.umoModal.addEventListener("click", (ev) => {
    if (ev.target === el.umoModal) closeUmoModal();
  });

  // 撤销更改 & 保存 & 快捷键
  el.floatingDiscardBtn.addEventListener("click", () => {
    if (state.baselineConfig) {
      applyConfig(state.baselineConfig);
      showToast("已撤销未保存的更改");
    }
  });
  el.previewBtn.addEventListener("click", previewTTS);
  el.previewText.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      previewTTS();
    }
  });
  el.saveBtn.addEventListener("click", saveConfig);
  el.floatingSaveBtn.addEventListener("click", saveConfig);

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && el.cttsModal.dataset.open === "true") {
      closeCustomTtsModal();
      return;
    }
    if (ev.key === "Escape" && el.umoModal.dataset.open === "true") {
      closeUmoModal();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
      ev.preventDefault();
      saveConfig();
    }
  });
}

function applyConfig(cfg) {
  state.isApplying = true;
  try {
    const adv = cfg.advanced || {};
    el.enable.checked = Boolean(cfg.enable);
    el.ttsProvider.value = cfg.tts_provider_id || "";
    el.voiceLanguage.value = cfg.voice_language || "日语";
    syncLangUI();

    const smartEnabled =
      cfg.enable_smart_judge !== undefined
        ? Boolean(cfg.enable_smart_judge)
        : cfg.trigger_mode !== "probability";
    el.enableSmartJudge.checked = smartEnabled;

    let tendency = 50;
    if (cfg.speak_tendency !== undefined && cfg.speak_tendency !== null) {
      tendency = parseIntOrDefault(String(cfg.speak_tendency), 50, 1, 100);
    } else if (!smartEnabled && cfg.trigger_probability !== undefined) {
      const p = Number(cfg.trigger_probability);
      if (Number.isFinite(p)) {
        tendency = Math.max(1, Math.min(100, Math.round(p <= 1 ? p * 100 : p)));
      }
    }
    el.speakTendency.value = String(tendency);
    syncTendencyUI();

    el.enableCustomJudge.checked = Boolean(cfg.enable_custom_judge);
    el.customJudgeRules.value = cfg.custom_judge_rules || "";
    el.enableAdvancedTts.checked = Boolean(
      cfg.enable_advanced_tts !== undefined ? cfg.enable_advanced_tts : cfg.enable_tool_calling
    );
    state.customTtsModels = Array.isArray(cfg.custom_tts_models)
      ? cfg.custom_tts_models.map((m) => ({ ...m }))
      : [];
    state.activeCustomTtsId = cfg.active_custom_tts_id || (state.customTtsModels[0]?.id || "");
    renderCustomTtsList();

    setOutputMode(cfg.output_mode || "voice_then_text");

    const textCleanEnabled =
      adv.enable_text_clean !== undefined
        ? adv.enable_text_clean !== false
        : cfg.enable_text_clean !== false;
    el.enableTextClean.checked = textCleanEnabled;
    el.customCleanRules.value = adv.custom_clean_rules ?? cfg.custom_clean_rules ?? "";

    el.enableWhitelist.checked = Boolean(cfg.enable_whitelist);
    state.whitelistUmos = Array.isArray(cfg.whitelist_umos) ? [...cfg.whitelist_umos] : [];

    el.enableBlacklist.checked = Boolean(cfg.enable_blacklist);
    state.blacklistUmos = Array.isArray(cfg.blacklist_umos) ? [...cfg.blacklist_umos] : [];

    renderAllLists();

    const maxLen = Number(adv.max_voice_length ?? 200);
    el.maxVoiceLength.value = maxLen === 200 ? "" : String(maxLen);

    const cooldown = Number(adv.group_cooldown ?? 0);
    el.groupCooldown.value = cooldown === 0 ? "" : String(cooldown);

    el.autoCleanCache.checked = adv.auto_clean_cache !== false;
    el.customPromptTemplate.value = adv.custom_prompt_template || "";

    const snapshotPayload = buildConfigPayload();
    state.baselineConfig = snapshotPayload;
    state.baselineSnapshot = JSON.stringify(snapshotPayload);
    setDirty(false);
    updateLiveStatus();
  } finally {
    state.isApplying = false;
  }
}

async function init() {
  bindEvents();
  if (!bridge || typeof bridge.ready !== "function") {
    el.statusSummary.textContent = "请在 AstrBot WebUI 中打开";
    showToast("未检测到 AstrBot Bridge", true);
    return;
  }
  await bridge.ready();

  try {
    const data = await bridge.apiGet("config");
    if (data?.version) {
      el.versionBadge.textContent = `v${data.version}`;
    }
    setOpen(el.nativeWarning, Boolean(data?.native_tts_enabled));
    if (Array.isArray(data?.sessions)) {
      setSessions(data.sessions);
    }

    const cfg = data?.config || {};
    populateSelect(
      el.ttsProvider,
      data?.tts_providers || [],
      cfg.tts_provider_id || "",
      "自动（默认 / 首个可用 TTS）"
    );

    applyConfig(cfg);
  } catch (err) {
    el.statusSummary.textContent = "配置加载失败";
    showToast(`加载配置失败：${err?.message || "未知错误"}`, true);
  }
}

init();
