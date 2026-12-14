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
  ttsProvider: document.getElementById("tts_provider_id"),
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
  triggerModeGroup: document.getElementById("trigger-mode-group"),
  rowProbability: document.getElementById("row-probability"),
  groupSmart: document.getElementById("group-smart"),
  triggerProbability: document.getElementById("trigger_probability"),
  probValue: document.getElementById("prob-value"),
  enableCustomJudge: document.getElementById("enable_custom_judge"),
  wrapCustomJudge: document.getElementById("wrap-custom-judge"),
  customJudgeRules: document.getElementById("custom_judge_rules"),
  judgeProvider: document.getElementById("judge_provider_id"),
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
  triggerMode: "smart",
  outputMode: "voice_then_text",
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
    trigger_mode: cfg.trigger_mode,
    trigger_probability: cfg.trigger_probability,
    enable_custom_judge: cfg.enable_custom_judge,
    custom_judge_rules: cfg.custom_judge_rules,
    judge_provider_id: cfg.judge_provider_id,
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
  const modeText =
    state.triggerMode === "probability"
      ? `按概率 ${el.probValue.textContent}`
      : "智能判断";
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

function setTriggerMode(mode) {
  state.triggerMode = mode === "probability" ? "probability" : "smart";
  const idx = state.triggerMode === "probability" ? 1 : 0;
  for (const btn of el.triggerModeGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("active", btn.dataset.mode === state.triggerMode);
  }
  moveSegThumb(el.triggerModeGroup, idx);
  setOpen(el.rowProbability, state.triggerMode === "probability");
  setOpen(el.groupSmart, state.triggerMode === "smart");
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

function syncProbLabel() {
  const val = Number.parseFloat(el.triggerProbability.value);
  const pct = Number.isFinite(val) ? Math.round(val * 100) : 100;
  el.probValue.textContent = `${pct}%`;
  el.triggerProbability.style.setProperty("--range-pct", `${pct}%`);
}

function syncVisibility() {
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
  const probVal = Number.parseFloat(el.triggerProbability.value);

  return {
    enable: Boolean(el.enable.checked),
    tts_provider_id: el.ttsProvider.value || "",
    voice_language: (el.voiceLanguage.value || "").trim() || "日语",
    trigger_mode: state.triggerMode,
    trigger_probability: Number.isFinite(probVal) ? probVal : 1.0,
    enable_custom_judge: Boolean(el.enableCustomJudge.checked),
    custom_judge_rules: (el.customJudgeRules.value || "").trim(),
    judge_provider_id: el.judgeProvider.value || "",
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

    const res = await bridge.apiPost("tts/preview", {
      text: (el.previewText.value || "").trim(),
      tts_provider_id: el.ttsProvider.value || "",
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
  el.triggerModeGroup.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".seg-btn");
    if (!btn) return;
    setTriggerMode(btn.dataset.mode);
    markDirty();
  });

  el.outputModeGroup.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".seg-btn");
    if (!btn) return;
    setOutputMode(btn.dataset.output);
    markDirty();
  });

  // 滑块
  el.triggerProbability.addEventListener("input", () => {
    syncProbLabel();
    markDirty();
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
    el.judgeProvider,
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

    setTriggerMode(cfg.trigger_mode || "smart");
    el.triggerProbability.value = String(cfg.trigger_probability ?? 1.0);
    syncProbLabel();

    el.enableCustomJudge.checked = Boolean(cfg.enable_custom_judge);
    el.customJudgeRules.value = cfg.custom_judge_rules || "";
    el.judgeProvider.value = cfg.judge_provider_id || "";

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
    populateSelect(
      el.judgeProvider,
      data?.chat_providers || [],
      cfg.judge_provider_id || "",
      "默认（主模型一轮内顺手判断）"
    );
    applyConfig(cfg);
  } catch (err) {
    el.statusSummary.textContent = "配置加载失败";
    showToast(`加载配置失败：${err?.message || "未知错误"}`, true);
  }
}

init();
