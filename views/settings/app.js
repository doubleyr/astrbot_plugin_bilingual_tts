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

const TENDENCY_LEVELS = [0, 25, 50, 75, 100];

const TENDENCY_TIERS = {
  0: { label: "按需发", hint: "平时只发文字，明确要求语音时再发。" },
  25: { label: "偶尔发", hint: "优先给情绪明显的短句配语音。" },
  50: { label: "适中", hint: "日常短句可以发语音，长篇回复通常只发文字。" },
  75: { label: "经常发", hint: "大多数回复都会配语音，长列表和大段代码除外。" },
  100: { label: "尽量都发", hint: "适合朗读的内容尽量发语音。静音、冷却和跳过规则仍然生效。" },
};

function snapTendency(val, fallback = 50) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(0, Math.min(100, n));
  const snapped = Math.round(clamped / 25) * 25;
  return TENDENCY_LEVELS.includes(snapped) ? snapped : fallback;
}

function getTendencyTier(val) {
  const snapped = snapTendency(val, 50);
  return TENDENCY_TIERS[snapped] || TENDENCY_TIERS[50];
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
  singleRoundTool: document.getElementById("single_round_tool"),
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
  cttsApiKeyToggle: document.getElementById("ctts-api-key-toggle"),
  cttsModel: document.getElementById("ctts-model"),
  cttsVoiceId: document.getElementById("ctts-voice-id"),
  cttsSpeed: document.getElementById("ctts-speed"),
  cttsVolumeWrap: document.getElementById("ctts-volume-wrap"),
  cttsVolume: document.getElementById("ctts-volume"),
  cttsFormat: document.getElementById("ctts-format"),
  cttsPing: document.getElementById("ctts-ping"),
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
  tendencyGroup: document.getElementById("tendency-group"),
  tendencyValue: document.getElementById("tendency-value"),
  tendencyHint: document.getElementById("tendency-hint"),
  enableCustomJudge: document.getElementById("enable_custom_judge"),
  wrapCustomJudge: document.getElementById("wrap-custom-judge"),
  customJudgeRules: document.getElementById("custom_judge_rules"),
  outputModeGroup: document.getElementById("output-mode-group"),
  enableTextClean: document.getElementById("enable_text_clean"),
  wrapCustomClean: document.getElementById("wrap-custom-clean"),
  customCleanRules: document.getElementById("custom_clean_rules"),
  cleanRulesWarn: document.getElementById("clean-rules-warn"),
  skipCodeAndUrl: document.getElementById("skip_code_and_url"),
  skipRegexRules: document.getElementById("skip_regex_rules"),
  skipRulesWarn: document.getElementById("skip-rules-warn"),
  overridesCountPill: document.getElementById("overrides-count-pill"),
  overridesList: document.getElementById("overrides-list"),
  btnAddOverride: document.getElementById("btn-add-override"),
  ovModal: document.getElementById("override-modal"),
  ovCloseX: document.getElementById("ov-close-x"),
  ovSessionPick: document.getElementById("ov-session-pick"),
  ovUmo: document.getElementById("ov-umo"),
  ovName: document.getElementById("ov-name"),
  ovLang: document.getElementById("ov-lang"),
  ovTendency: document.getElementById("ov-tendency"),
  ovMuted: document.getElementById("ov-muted"),
  ovCancel: document.getElementById("ov-cancel"),
  ovSave: document.getElementById("ov-save"),
  cttsPresets: document.getElementById("ctts-presets"),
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
  speakTendency: 50,
  customTtsModels: [],
  activeCustomTtsId: "",
  editingCustomTtsId: null,
  whitelistUmos: [],
  blacklistUmos: [],
  sessionOverrides: [],
  editingOverrideUmo: null,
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
    single_round_tool: cfg.single_round_tool,
    active_custom_tts_id: cfg.active_custom_tts_id,
    custom_tts_models: JSON.stringify(cfg.custom_tts_models || []),
    output_mode: cfg.output_mode,
    enable_whitelist: cfg.enable_whitelist,
    whitelist_umos: JSON.stringify(cfg.whitelist_umos || []),
    enable_blacklist: cfg.enable_blacklist,
    blacklist_umos: JSON.stringify(cfg.blacklist_umos || []),
    session_overrides: JSON.stringify(cfg.session_overrides || []),
    enable_text_clean: adv.enable_text_clean,
    custom_clean_rules: adv.custom_clean_rules,
    skip_code_and_url: adv.skip_code_and_url,
    skip_regex_rules: adv.skip_regex_rules,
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
  const tendency = snapTendency(state.speakTendency, 50);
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

function setSpeakTendency(val) {
  const snapped = snapTendency(val, 50);
  state.speakTendency = snapped;
  const idx = TENDENCY_LEVELS.indexOf(snapped);
  for (const btn of el.tendencyGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("active", Number(btn.dataset.tendency) === snapped);
  }
  moveSegThumb(el.tendencyGroup, idx >= 0 ? idx : 2);
  syncTendencyUI();
}

function syncTendencyUI() {
  const val = snapTendency(state.speakTendency, 50);
  const smartOn = Boolean(el.enableSmartJudge.checked);
  if (smartOn) {
    const tier = getTendencyTier(val);
    el.tendencyValue.textContent = `${val} · ${tier.label}`;
    el.tendencyHint.textContent = tier.hint;
  } else {
    el.tendencyValue.textContent =
      val <= 0 ? "0% · 按需发" : val >= 100 ? "100% · 尽量都发" : `${val}% · 纯概率`;
    el.tendencyHint.textContent =
      val <= 0
        ? "平时只发文字，明确要求语音时再发。"
        : val >= 100
        ? "每次都尝试发语音。静音、冷却和跳过规则仍然有效。"
        : `每次回复有 ${val}% 的机会发语音。`;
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

  el.overridesCountPill.textContent = `${state.sessionOverrides.length} 项`;
  el.overridesCountPill.classList.toggle("hidden", state.sessionOverrides.length === 0);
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
    const protoLabels = {
      fish_audio: "Fish Audio",
      openai: "OpenAI",
      minimax: "MiniMax",
      mimo: "MiMo",
      nimo: "MiMo",
    };
    tag.textContent = protoLabels[m.protocol] || "Fish Audio";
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

const PROTOCOL_FORMATS = {
  fish_audio: ["mp3", "wav", "opus"],
  openai: ["mp3", "wav", "opus", "flac"],
  minimax: ["mp3", "wav", "flac"],
  mimo: ["mp3", "wav", "pcm16"],
};

const DANGEROUS_REGEX_CHECKS = [
  [/\([^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]/, "【将拦截保存】存在嵌套量词，可能引发灾难性回溯"],
  [/\([^)]*\|[^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]|\([^)]*(?<!\\)[+*](?!\?)[^)]*\|[^)]*\)[+*]/, "【将拦截保存】存在交替量词组合，可能导致指数级回溯"],
  [/\(\s*\)[+*]/, "【将拦截保存】存在空匹配循环，可能导致死循环"],
  [/\.\*\.\*|\.\+\.\+|\.\*\?\.\+|\.\+\?\.\*/, "【性能提示】存在连续通配符，长文本下可能引发回溯"],
  [/\.\*(?!\?)[^\n]*\.\*(?!\?)|\.\+(?!\?)[^\n]*\.\+(?!\?)/, "【性能提示】存在多个贪婪通配符，长文本下易引发回溯"],
];

function checkRegexTextareaDanger(textareaEl, warnEl, splitArrow, titlePrefix) {
  if (!textareaEl || !warnEl) return;
  const raw = textareaEl.value || "";
  const warnings = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    let pat = line;
    if (splitArrow && line.includes("=>")) {
      pat = line.split("=>", 1)[0].trim();
    }
    if (!pat) continue;
    if (pat.length > 500) {
      warnings.push(`第 ${i + 1} 行：正则长度超过 500 字符`);
      continue;
    }
    let matchedDanger = false;
    for (const [rx, reason] of DANGEROUS_REGEX_CHECKS) {
      if (rx.test(pat)) {
        warnings.push(`第 ${i + 1} 行「${pat.slice(0, 32)}」：${reason}`);
        matchedDanger = true;
        break;
      }
    }
    if (!matchedDanger) {
      try {
        new RegExp(pat);
      } catch (_) {
        warnings.push(`第 ${i + 1} 行「${pat.slice(0, 32)}」：非合法正则，运行时将按纯文本匹配`);
      }
    }
  }
  if (warnings.length > 0) {
    const shown = warnings.slice(0, 4);
    if (warnings.length > 4) shown.push(`另有 ${warnings.length - 4} 条告警...`);
    warnEl.textContent = `${titlePrefix}检测提示：\n${shown.join("\n")}`;
    warnEl.classList.remove("hidden");
  } else {
    warnEl.textContent = "";
    warnEl.classList.add("hidden");
  }
}

function setApiKeyVisible(visible) {
  el.cttsApiKey.type = visible ? "text" : "password";
  if (el.cttsApiKeyToggle) {
    el.cttsApiKeyToggle.textContent = visible ? "隐藏" : "显示";
  }
}

function syncCttsProtocolFields() {
  const proto = el.cttsProtocol.value || "fish_audio";
  const showVol = proto === "fish_audio" || proto === "minimax";
  el.cttsVolumeWrap.classList.toggle("hidden", !showVol);
  const urlPh = {
    fish_audio: "https://api.fish.audio",
    openai: "https://api.openai.com/v1",
    minimax: "https://api.minimaxi.com/v1（海外用 api.minimax.io/v1）",
    mimo: "https://api.xiaomimimo.com/v1",
  };
  const modelPh = {
    fish_audio: "s1 / s3-pro",
    openai: "tts-1 / FunAudioLLM/CosyVoice2-0.5B",
    minimax: "speech-2.8-hd / speech-02-hd",
    mimo: "mimo-v2.5-tts / mimo-v2.5-tts-voicedesign",
  };
  const voicePh = {
    fish_audio: "留空或填 Fish Audio reference_id",
    openai: "如：alloy / nova 或硅基流动音色 ID",
    minimax: "如：female-shaonv / male-qn-qingse",
    mimo: "留空默认 mimo_default；voicedesign 模型填固定声线描述",
  };
  el.cttsBaseUrl.placeholder = urlPh[proto] || "https://api.fish.audio";
  el.cttsModel.placeholder = modelPh[proto] || "s1";
  el.cttsVoiceId.placeholder = voicePh[proto] || "留空或填音色 ID";

  const allowed = PROTOCOL_FORMATS[proto] || ["mp3", "wav"];
  for (const opt of el.cttsFormat.options) {
    const ok = allowed.includes(opt.value);
    opt.disabled = !ok;
    opt.hidden = !ok;
  }
  if (!allowed.includes(el.cttsFormat.value)) {
    el.cttsFormat.value = allowed[0] || "mp3";
  }
}

function openCustomTtsModal(existing = null) {
  state.editingCustomTtsId = existing ? existing.id : null;
  el.cttsModalTitle.textContent = existing ? "编辑自定义 TTS 模型" : "添加自定义 TTS 模型";
  const rawProto = existing?.protocol || "fish_audio";
  const proto = rawProto === "nimo" ? "mimo" : rawProto;
  const defUrls = {
    fish_audio: "https://api.fish.audio",
    openai: "https://api.openai.com/v1",
    minimax: "https://api.minimaxi.com/v1",
    mimo: "https://api.xiaomimimo.com/v1",
  };
  el.cttsProtocol.value = proto;
  el.cttsName.value = existing?.name || "";
  el.cttsBaseUrl.value = existing?.base_url || defUrls[proto] || "https://api.fish.audio";
  el.cttsApiKey.value = existing?.api_key || "";
  el.cttsModel.value = existing?.model || "";
  el.cttsVoiceId.value = existing?.voice_id || "";
  el.cttsSpeed.value = String(existing?.speed ?? 1.0);
  el.cttsVolume.value = String(existing?.volume ?? 0);
  el.cttsFormat.value = existing?.format || "mp3";
  setApiKeyVisible(false);
  syncCttsProtocolFields();
  setOpen(el.cttsModal, true);
}

function closeCustomTtsModal() {
  setOpen(el.cttsModal, false);
  setApiKeyVisible(false);
  state.editingCustomTtsId = null;
}

function buildCustomTtsModalEntry() {
  const validProtos = ["fish_audio", "openai", "minimax", "mimo"];
  const protocol = validProtos.includes(el.cttsProtocol.value) ? el.cttsProtocol.value : "fish_audio";
  const defNames = {
    fish_audio: "Fish Audio 直连",
    openai: "OpenAI 兼容直连",
    minimax: "MiniMax T2A v2",
    mimo: "小米 MiMo TTS",
  };
  const name = (el.cttsName.value || "").trim() || defNames[protocol];
  const base_url = (el.cttsBaseUrl.value || "").trim();
  const speedNum = Number.parseFloat(el.cttsSpeed.value);
  const speed = Number.isFinite(speedNum) ? Math.max(0.25, Math.min(2.0, speedNum)) : 1.0;
  const volNum = Number.parseFloat(el.cttsVolume.value);
  const volume = Number.isFinite(volNum) ? Math.max(-20, Math.min(20, volNum)) : 0;
  return {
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
}

async function pingCustomTtsFromModal() {
  const entry = buildCustomTtsModalEntry();
  if (!entry.base_url) {
    showToast("请先填写 API 地址", true);
    return;
  }
  el.cttsPing.disabled = true;
  const oldLabel = el.cttsPing.textContent;
  el.cttsPing.textContent = "测试中...";
  try {
    const res = await bridge.apiPost("tts/ping", { custom_tts_model: entry });
    const ms = res?.latency_ms ?? "?";
    const detail = res?.detail ? ` · ${res.detail}` : "";
    showToast(`连通成功（${ms}ms${detail}）`);
  } catch (err) {
    showToast(`连通失败：${err?.message || "未知错误"}`, true);
  } finally {
    el.cttsPing.disabled = false;
    el.cttsPing.textContent = oldLabel;
  }
}

function saveCustomTtsFromModal() {
  const entry = buildCustomTtsModalEntry();
  if (!entry.base_url) {
    showToast("请填写 API 地址", true);
    return;
  }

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

const CTTS_PRESETS = {
  fish: {
    name: "Fish Audio 官方",
    protocol: "fish_audio",
    base_url: "https://api.fish.audio",
    model: "s1",
    format: "mp3",
  },
  openai: {
    name: "OpenAI 官方 TTS",
    protocol: "openai",
    base_url: "https://api.openai.com/v1",
    model: "gpt-4o-mini-tts",
    format: "mp3",
  },
  siliconflow: {
    name: "硅基流动 CosyVoice2",
    protocol: "openai",
    base_url: "https://api.siliconflow.cn/v1",
    model: "FunAudioLLM/CosyVoice2-0.5B",
    format: "mp3",
  },
  minimax: {
    name: "MiniMax T2A v2",
    protocol: "minimax",
    base_url: "https://api.minimaxi.com/v1",
    model: "speech-2.8-hd",
    format: "mp3",
  },
  mimo: {
    name: "小米 MiMo TTS",
    protocol: "mimo",
    base_url: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.5-tts",
    format: "mp3",
  },
  relay: {
    name: "自定义中转兼容",
    protocol: "fish_audio",
    base_url: "https://",
    model: "s1",
    format: "mp3",
  },
};

function renderSessionOverrides() {
  const container = el.overridesList;
  container.innerHTML = "";
  if (!state.sessionOverrides.length) {
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.style.padding = "6px 2px";
    empty.textContent = "还没单独设置过。所有群聊和私聊都沿用全局设置。";
    container.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const ov of state.sessionOverrides) {
    const item = document.createElement("div");
    item.className = "ctts-item";
    item.style.cursor = "default";

    const main = document.createElement("div");
    main.className = "ctts-item-main";
    const info = document.createElement("div");
    info.className = "ctts-info";

    const nameRow = document.createElement("div");
    nameRow.className = "ctts-name-row";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = ov.name || getUmoDisplay(ov.umo);
    nameRow.appendChild(titleSpan);
    if (ov.muted) {
      const mTag = document.createElement("span");
      mTag.className = "ctts-proto-tag";
      mTag.textContent = "已静音";
      nameRow.appendChild(mTag);
    }

    const meta = document.createElement("div");
    meta.className = "ctts-meta";
    const tags = [ov.umo];
    if (ov.voice_language) tags.push(`语种: ${ov.voice_language}`);
    if (ov.speak_tendency !== null && ov.speak_tendency !== undefined) {
      tags.push(`倾向: ${ov.speak_tendency}`);
    }
    meta.textContent = tags.join(" · ");

    info.appendChild(nameRow);
    info.appendChild(meta);
    main.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "ctts-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn-ghost btn-sm";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => openOverrideModal(ov));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-ghost btn-sm";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => {
      state.sessionOverrides = state.sessionOverrides.filter((x) => x.umo !== ov.umo);
      renderSessionOverrides();
      syncVisibility();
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

function openOverrideModal(existing = null) {
  state.editingOverrideUmo = existing ? existing.umo : null;
  const frag = document.createDocumentFragment();
  const defOpt = document.createElement("option");
  defOpt.value = "";
  defOpt.textContent = "-- 手动填写或从已记录会话挑选 --";
  frag.appendChild(defOpt);
  for (const s of state.sessions) {
    const opt = document.createElement("option");
    opt.value = s.umo;
    opt.textContent = `${s.name || s.umo} (${s.umo})`;
    frag.appendChild(opt);
  }
  el.ovSessionPick.innerHTML = "";
  el.ovSessionPick.appendChild(frag);

  el.ovUmo.value = existing?.umo || "";
  el.ovName.value = existing?.name || "";
  el.ovLang.value = existing?.voice_language || "";
  el.ovTendency.value =
    existing?.speak_tendency !== null && existing?.speak_tendency !== undefined
      ? String(existing.speak_tendency)
      : "";
  el.ovMuted.checked = Boolean(existing?.muted);
  el.ovSessionPick.value = existing?.umo && state.sessionMap.has(existing.umo) ? existing.umo : "";
  setOpen(el.ovModal, true);
}

function closeOverrideModal() {
  setOpen(el.ovModal, false);
  state.editingOverrideUmo = null;
}

function saveOverrideFromModal() {
  const umo = (el.ovUmo.value || "").trim();
  if (!umo) {
    showToast("请填写目标 UMO 或群号", true);
    return;
  }
  const voice_language = (el.ovLang.value || "").trim();
  const rawT = (el.ovTendency.value || "").trim();
  let speak_tendency = null;
  if (rawT !== "") {
    speak_tendency = snapTendency(rawT, 50);
  }
  const muted = Boolean(el.ovMuted.checked);
  if (!voice_language && speak_tendency === null && !muted) {
    showToast("请选一种语言、调整说话倾向或打开静音。", true);
    return;
  }
  const known = state.sessionMap.get(umo);
  const name = (el.ovName.value || "").trim() || (known?.name && known.name !== umo ? known.name : "");
  const entry = { umo, name, voice_language, speak_tendency, muted };

  const targetKey = state.editingOverrideUmo || umo;
  const idx = state.sessionOverrides.findIndex((x) => x.umo === targetKey);
  if (idx >= 0) {
    state.sessionOverrides[idx] = entry;
    state.sessionOverrides = state.sessionOverrides.filter(
      (x, i) => i === idx || x.umo !== umo
    );
  } else {
    const dupIdx = state.sessionOverrides.findIndex((x) => x.umo === umo);
    if (dupIdx >= 0) {
      state.sessionOverrides[dupIdx] = entry;
    } else {
      state.sessionOverrides.push(entry);
    }
  }
  renderSessionOverrides();
  syncVisibility();
  markDirty();
  closeOverrideModal();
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
  const tendencyVal = snapTendency(state.speakTendency, 50);

  return {
    enable: Boolean(el.enable.checked),
    tts_provider_id: el.ttsProvider.value || "",
    voice_language: (el.voiceLanguage.value || "").trim() || "日语",
    enable_smart_judge: Boolean(el.enableSmartJudge.checked),
    speak_tendency: tendencyVal,
    enable_custom_judge: Boolean(el.enableCustomJudge.checked),
    custom_judge_rules: (el.customJudgeRules.value || "").trim(),
    enable_advanced_tts: Boolean(el.enableAdvancedTts.checked),
    single_round_tool: el.singleRoundTool.checked,
    active_custom_tts_id: state.activeCustomTtsId || "",
    custom_tts_models: state.customTtsModels.map((m) => ({ ...m })),
    output_mode: state.outputMode,
    enable_whitelist: Boolean(el.enableWhitelist.checked),
    whitelist_umos: [...state.whitelistUmos],
    enable_blacklist: Boolean(el.enableBlacklist.checked),
    blacklist_umos: [...state.blacklistUmos],
    session_overrides: state.sessionOverrides.map((x) => ({ ...x })),
    advanced: {
      enable_text_clean: Boolean(el.enableTextClean.checked),
      custom_clean_rules: (el.customCleanRules.value || "").trim(),
      skip_code_and_url: Boolean(el.skipCodeAndUrl.checked),
      skip_regex_rules: (el.skipRegexRules.value || "").trim(),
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

  // 说话倾向 5 格分段胶囊
  el.tendencyGroup.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".seg-btn");
    if (!btn) return;
    setSpeakTendency(Number(btn.dataset.tendency));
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
  el.cttsPresets.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".chip");
    if (!btn) return;
    const preset = CTTS_PRESETS[btn.dataset.preset];
    if (!preset) return;
    el.cttsName.value = preset.name;
    el.cttsProtocol.value = preset.protocol;
    el.cttsBaseUrl.value = preset.base_url;
    el.cttsModel.value = preset.model;
    el.cttsFormat.value = preset.format;
    syncCttsProtocolFields();
  });
  el.btnAddOverride.addEventListener("click", () => openOverrideModal(null));
  el.ovCloseX.addEventListener("click", closeOverrideModal);
  el.ovCancel.addEventListener("click", closeOverrideModal);
  el.ovSave.addEventListener("click", saveOverrideFromModal);
  el.ovModal.addEventListener("click", (ev) => {
    if (ev.target === el.ovModal) closeOverrideModal();
  });
  el.ovSessionPick.addEventListener("change", () => {
    const umo = el.ovSessionPick.value;
    if (!umo) return;
    el.ovUmo.value = umo;
    const s = state.sessionMap.get(umo);
    if (s && s.name && !el.ovName.value.trim()) {
      el.ovName.value = s.name;
    }
  });
  el.cttsProtocol.addEventListener("change", () => {
    const defUrls = new Set([
      "",
      "https://api.fish.audio",
      "https://api.openai.com/v1",
      "https://api.minimaxi.com/v1",
      "https://api.xiaomimimo.com/v1",
    ]);
    const nextUrls = {
      fish_audio: "https://api.fish.audio",
      openai: "https://api.openai.com/v1",
      minimax: "https://api.minimaxi.com/v1",
      mimo: "https://api.xiaomimimo.com/v1",
    };
    if (defUrls.has((el.cttsBaseUrl.value || "").trim())) {
      el.cttsBaseUrl.value = nextUrls[el.cttsProtocol.value] || "https://api.fish.audio";
    }
    syncCttsProtocolFields();
  });
  if (el.cttsApiKeyToggle) {
    el.cttsApiKeyToggle.addEventListener("click", () => {
      setApiKeyVisible(el.cttsApiKey.type === "password");
    });
  }
  if (el.cttsPing) {
    el.cttsPing.addEventListener("click", pingCustomTtsFromModal);
  }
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
    el.singleRoundTool,
    el.customJudgeRules,
    el.customCleanRules,
    el.skipCodeAndUrl,
    el.skipRegexRules,
    el.maxVoiceLength,
    el.groupCooldown,
    el.autoCleanCache,
    el.customPromptTemplate,
  ]) {
    inputEl.addEventListener("input", markDirty);
    inputEl.addEventListener("change", markDirty);
  }

  el.customCleanRules.addEventListener("input", () =>
    checkRegexTextareaDanger(el.customCleanRules, el.cleanRulesWarn, true, "清洗规则")
  );
  el.customCleanRules.addEventListener("change", () =>
    checkRegexTextareaDanger(el.customCleanRules, el.cleanRulesWarn, true, "清洗规则")
  );
  el.skipRegexRules.addEventListener("input", () =>
    checkRegexTextareaDanger(el.skipRegexRules, el.skipRulesWarn, false, "跳过正则")
  );
  el.skipRegexRules.addEventListener("change", () =>
    checkRegexTextareaDanger(el.skipRegexRules, el.skipRulesWarn, false, "跳过正则")
  );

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
    if (ev.key === "Escape" && el.ovModal.dataset.open === "true") {
      closeOverrideModal();
      return;
    }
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
      tendency = snapTendency(cfg.speak_tendency, 50);
    } else if (!smartEnabled && cfg.trigger_probability !== undefined) {
      const p = Number(cfg.trigger_probability);
      if (Number.isFinite(p)) {
        tendency = snapTendency(p <= 1 ? p * 100 : p, 50);
      }
    }
    setSpeakTendency(tendency);

    el.enableCustomJudge.checked = Boolean(cfg.enable_custom_judge);
    el.customJudgeRules.value = cfg.custom_judge_rules || "";
    el.singleRoundTool.checked = cfg.single_round_tool === true;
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
    state.sessionOverrides = Array.isArray(cfg.session_overrides)
      ? cfg.session_overrides.map((x) => ({ ...x }))
      : [];
    el.skipCodeAndUrl.checked = adv.skip_code_and_url !== false;
    el.skipRegexRules.value = adv.skip_regex_rules || "";
    checkRegexTextareaDanger(el.customCleanRules, el.cleanRulesWarn, true, "清洗规则");
    checkRegexTextareaDanger(el.skipRegexRules, el.skipRulesWarn, false, "跳过正则");

    renderSessionOverrides();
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
