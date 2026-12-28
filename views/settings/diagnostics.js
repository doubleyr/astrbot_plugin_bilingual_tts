import { groups, responseStats, turnReport } from './turn-report.js';
import { outputs } from './models.js';
import { copyFieldSelection, esc } from './components.js';
import { state, targetIndex } from './store.js';
import { flushChanges } from './sync.js';
import { bridge, bounded } from './bridge.js';

const decisions = {
  eligible: '已要求模型提交台词', disabled: '总开关关闭', unmatched: '未匹配方案',
  incomplete: '方案缺少配置', changed: '方案已更改',
  unsupported_platform: '当前平台或场景不支持',
  cooldown: '群聊合成间隔内',
};
const skips = {
  invalid_rule: '清洗规则无效', conflicting_voice: '语音参数冲突，已保留正文',
  streaming_order: '流式输出无法保留指定顺序',
  no_tool: '无语音工具调用', no_tag: '无语音标签', score: '缺少评分或分数不足',
  probability: '发声概率未命中', unfinished: '缺少完整正文',
  cooldown: '群聊合成间隔内', short: '没有可朗读内容', long: '超过字数上限',
};
const results = {
  sent: '接口已返回', unknown: '发送结果未知', synthesis: '合成失败', send: '发送异常', cooldown: '群聊合成间隔内',
  busy: '繁忙', expired: '已过期', blocked: '状态变化', cancelled: '取消',
};
const number = (v) => Number.isSafeInteger(v) && v > 0 ? v : 0;
const duration = (v) => v == null ? '—' : v >= 1000 ? (Math.round(number(v) / 10) / 100).toFixed(2) + ' 秒' : number(v) + ' ms';
function distribution(title, labels, counts = {}) {
  const rows = Object.entries(labels).map(([key, label]) => [label, number(counts[key])]);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);
  return `<div class="dist"><h4>${title}<small>${total} 次</small></h4>
    ${total ? rows.filter(([, n]) => n).map(([label, n]) =>
      `<div class="distRow"><span>${label}</span><span aria-hidden="true"><i style="width:${100 * n / total}%"></i></span><b>${n}</b></div>`
    ).join('') : '<small>暂无记录</small>'}</div>`;
}
const labels = {
  ...decisions, ...skips, ...results, pending: '处理中', waiting_body: '等待正文回调',
  expired: '排队过期', body_expired: '等待正文回调超时',
  no_hook: '超过一分钟未见正文回调', incomplete_turn: '超过一分钟未见后续', unconfirmed: '正文未全部确认',
  simple: '简单模式', tool: '工具模式', selected: '通过', missed: '未通过',
  unfinished: '缺少完整正文或仍有其他工具任务', unchanged: '原样朗读',
  started: '开始', submitted: '已入队', ready: '就绪', returned: '正常返回', rejected: '拒收',
  failed: '失败', confirmed: '宿主已确认正文', receipt: '取得消息编号', accepted: '已受理',
  synthesize: '请求合成', download: '下载音频', resolved: '实际参数',
  ...Object.fromEntries(Object.entries(outputs).map(([id, item]) => [id, item.label])),
};
const stages = {
  decision: '检查', mode: '模式', probability: '概率判断', skip: '跳过', model: '等待模型回复',
  clean: '台词', queue: '排队', synthesis: '合成', request: '服务请求', parameters: '声音参数',
  body: '正文', send: '语音发送', delivery: '语音结果',
};
const fields = {
  score: '评分', threshold: '门槛', probability: '发声概率', draw: '抽样值',
  speed: '语速', before: '原字数', after: '处理后', max_length: '字数上限', service: '连接',
  http: 'HTTP', limit: '并发上限', budget: '超时秒数', protocol: '协议',
  model: '模型', voice: '音色', platform: '平台', message_id: '消息编号',
  parts: '本次文字段数', required: '总段数', error: '异常', detail: '详情',
};
const label = key => Object.hasOwn(labels, key) ? labels[key] : key;
function recording(row) {
  if (!row.content_enabled) return '本轮未开启记录';
  const { body, script, spoken } = row.content || {};
  if (script || spoken) return body ? '已记录正文和台词' : '已记录台词';
  if (body) return '已记录正文';
  return '记录已开，暂无内容';
}
function milestones({ text, voice }) {
  return [['文字', text], ['语音', voice]].filter(([, at]) => at != null)
    .sort((a, b) => a[1] - b[1]).map(([name, at]) => name + ' ' + duration(at));
}
function describe(row, report) {
  const times = milestones(report.times);
  const lines = [
    '#' + row.id + '  ' + new Date(row.at).toLocaleString() + '  ' + groups[report.group] + '  记录时长 ' + duration(row.ms),
    report.reason,
    ...(times.length ? ['接口返回  ' + times.join('  ')] : []),
    ['Bot ' + row.bot, row.chat, row.persona, row.plan, row.preset_name, row.preset,
      label(row.mode), row.tier, label(row.output)].filter(Boolean).join(' · '),
    '正文与台词  ' + recording(row),
  ];
  for (const s of row.steps) {
    if (s.stage === 'quote' && report.reference) {
      lines.push('+' + s.at + ' ms  ' + report.reference);
      continue;
    }
    const values = Object.entries(s).filter(([k, v]) => fields[k] && v != null && v !== '' &&
      (typeof v !== 'object' || Object.keys(v).length)).map(([k, v]) =>
      fields[k] + ' ' + (k === 'probability' ? v + '%' : k === 'draw' ? v.toFixed(4) :
        typeof v === 'object' ? JSON.stringify(v) : v));
    const status = s.stage === 'clean' && s.status === 'changed' ? '已清洗' : label(s.status);
    const callback = s.stage === 'body' && ['confirmed', 'unconfirmed'].includes(s.status);
    const elapsed = callback
      ? (s.status === 'confirmed' && report.times.callbackGap != null
        ? '距文字接口返回 ' + duration(report.times.callbackGap) : '')
      : s.ms == null ? '' : duration(s.ms);
    lines.push(['+' + s.at + ' ms', stages[s.stage], status, elapsed,
      ...values].filter(Boolean).join('  '));
  }
  for (const [k, title] of [['body', '正文'], ['script', '原台词'], ['spoken', '朗读内容']]) {
    if (row.content?.[k]) lines.push(title + '  ' + row.content[k]);
  }
  if (row.status === 'sent') lines.push('客户端是否收到或播放，需在聊天端核对。');
  return lines.join('\n');
}

function environmentHtml(env) {
  if (!env || typeof env !== 'object') return '';
  const platforms = Array.isArray(env.platforms) ? env.platforms : [];
  const platText = platforms.length
    ? platforms.map((p) => p.label || p.name || p.id).join('、')
    : '未检测到或由宿主托管';
  return `<div class="runtimeValues runtimeEnv">
    <div><small>已启用平台</small><strong>${esc(platText)}</strong></div>
    <div><small>FFmpeg 转码</small><strong>${env.ffmpeg ? '已就绪' : '未检测到'}</strong></div>
    <div><small>SILK 编码（QQ 官方）</small><strong>${env.silk ? '已就绪' : '未安装'}</strong></div>
  </div>`;
}

// Compare measured phases, not nested service calls or the end-to-end
// delivery timer. Parallel phases need not add up to the reported total.
function longestPhase(steps) {
  let longest;
  for (const step of steps) {
    if (step.stage === 'body' && ['confirmed', 'unconfirmed'].includes(step.status)) continue;
    if (['model', 'clean', 'queue', 'synthesis', 'body', 'send'].includes(step.stage)
        && step.ms >= 1000 && (!longest || step.ms > longest.ms)) longest = step;
  }
  return longest ? `${stages[longest.stage]} ${duration(longest.ms)}` : '';
}
const clock = new Intl.DateTimeFormat('zh-CN', { hour12: false, timeStyle: 'medium' });
const chatName = id => (id && targetIndex.sessions.get(id)?.label) || id;
function turnHtml(row, index, report) {
  const { group, reason, hint } = report;
  const time = clock.format(row.at);
  const persona = row.persona === 'default' ? '默认人格' : row.persona;
  const chat = [chatName(row.chat), persona].filter(Boolean).join(' · ') || '未记录会话';
  const selected = [row.plan, row.preset_name || row.preset].filter(Boolean).join(' · ');
  const phase = longestPhase(row.steps);
  const times = milestones(report.times);
  return `<li><details data-index="${index}"><summary>
    <span class="turn-time"><time>${time}</time><small>#${esc(row.id)}</small></span>
    <span class="turn-info">
      <span class="turn-context"><strong class="cut" title="${esc(row.chat || chat)}">${esc(chat)}</strong>
        <span class="cut" title="${esc(selected)}">${esc(selected)}</span>
        <small>${recording(row)}</small></span>
      <span class="turn-result"><b data-group="${group}">${groups[group]}</b>${esc(reason)}${phase
        ? `<small class="turn-phase">最久 · ${phase}</small>` : ''}</span>
      ${report.reference ? `<small class="turn-reference">${esc(report.reference)}</small>` : ''}
      ${hint ? `<small>${esc(hint)}</small>` : ''}
    </span>
    <span class="turn-duration">${times.length ? times.map(t => `<span>${t}</span>`).join('') : '记录 ' + duration(row.ms)}</span>
    <span class="turn-more">详情</span>
    </summary><button class="btn soft" type="button">复制本轮</button></details></li>`;
}
function latencyTable(latency) {
  const rows = [['text', '文字'], ['voice', '语音']].map(([channel, name]) => {
    const { count, median, p95 } = latency[channel];
    return `<tr><th scope="row">${name}</th><td>${count}</td><td>${duration(median)}</td><td>${duration(p95)}</td></tr>`;
  });
  return `<caption>当前列表的接口返回用时</caption>
    <thead><tr><th>接口</th><th>轮数</th><th>中位数</th><th>P95</th></tr></thead>
    <tbody>${rows.join('')}</tbody>`;
}
function panels(data) {
  const warnings = data.environment?.warnings || [];
  return `<details data-panel="stats"><summary>运行统计</summary>
    <table class="turn-latency"></table>
    <small>从本轮开始计时，只统计正常返回。分段文字取最后一段，P95 表示 95% 的记录在该时间内返回。</small>
    <h4>本次加载以来</h4>
    <div class="runtimeValues">
      <div><small>后台处理 / 等候</small><strong>${number(data.active)} / ${number(data.waiting)}</strong></div>
      <div><small>本次加载已运行</small><strong>${Math.floor(number(data.uptime)/60)} 分钟</strong></div>
      <div><small>语音接口正常返回</small><strong>${number(data.counts.sent)} 次</strong></div>
    </div>
    <div class="distributions">${distribution('模型回复前检查', decisions, data.decisions)}
      ${distribution('语音处理', results, data.counts)}
      ${distribution('合成前跳过', { ...decisions, ...skips, blocked: results.blocked }, data.skips)}</div>
    <p>每轮只统计一次回复前检查。收到台词后未抽中的轮次计入「合成前跳过」。上方筛选仅影响最近对话与接口返回用时。</p>
    </details>
    <details data-panel="environment"><summary>环境检查${warnings.length ? `<b>${warnings.length} 项提醒</b>` : ''}</summary>
      ${environmentHtml(data.environment)}
      ${warnings.map(w => `<p class="env-warning">${esc(w)}</p>`).join('')}
    </details>
    <details data-panel="settings"><summary>高级运行设置${data.debug ? '<b>正在记录正文和台词</b>' : ''}</summary>
      <label class="logLimit">每个连接并发上限<input type="number" min="1" max="32" step="1"
        value="${number(state.cfg.tts_concurrency) || 4}" aria-label="每个连接并发上限"></label>
      <small>适用所有连接。每个连接独立排队，最长 30 秒。修改后下次有任务加入或结束时生效。</small>
      <label class="logDebug"><input type="checkbox" ${data.debug ? 'checked' : ''}> 从下一轮起记录正文和台词（仅本次加载）</label>
      <small>每轮开始时确定是否记录，纯文字回复也能记录正文。开启后不补录历史，关闭后已有内容保留到清空或重载。清空对所有会话生效，不重置统计。</small>
      <button class="btn" data-clear>清空全部记录</button>
    </details>`;
}

function saveFile(name, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

async function copyTurn(button, text, current, supersede) {
  // Keep the click activation for the legacy path in sandboxed AstrBot views.
  const item = button.closest('details');
  const policy = document.permissionsPolicy || document.featurePolicy;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText && policy?.allowsFeature?.('clipboard-write') !== false) {
      // A manual copy or cut takes priority while browser permission is pending.
      document.addEventListener('copy', supersede, true);
      document.addEventListener('cut', supersede, true);
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    // A browser can expose the API and still deny access to the iframe.
  } finally {
    // The legacy command below fires its own copy event.
    document.removeEventListener('copy', supersede, true);
    document.removeEventListener('cut', supersede, true);
  }
  // A late rejection must not copy a different, older turn over a newer one.
  if (!current()) return;
  const previous = item.querySelector('.turn-copy');
  if (!copied) {
    const field = previous?.querySelector('textarea') || document.createElement('textarea');
    if (!previous) {
      field.readOnly = true;
      field.value = text;
      field.setAttribute('aria-label', '本轮日志');
      field.className = 'copy-buffer';
      item.append(field);
    }
    copied = copyFieldSelection(field);
    if (copied) {
      button.focus({ preventScroll: true });
      field.remove();
    } else if (!previous) {
      const panel = document.createElement('div');
      panel.className = 'turn-copy';
      panel.innerHTML = `<small role="status">浏览器未允许复制。轻点文本框全选，长按复制，或保存本轮日志。</small>
        <button type="button" class="btn soft" data-save-turn>保存本轮</button>`;
      field.className = '';
      field.onclick = () => field.select();
      field.rows = 4;
      panel.lastElementChild.before(field);
      item.append(panel);
      panel.scrollIntoView({ block: 'nearest' });
    }
  }
  if (copied) previous?.remove();
  return copied;
}

export function mountDiagnostics(parent) {
  const section = document.createElement('section');
  section.className = 'runtime';
  section.innerHTML = `<div class="heading"><h3>运行诊断</h3>
    <small role="status"></small><button type="button" class="btn" aria-label="刷新运行诊断">刷新</button></div>
    <div class="runtimeBody"></div>`;
  parent.replaceChildren(section);
  const root = section.querySelector('.runtimeBody'), refresh = section.querySelector('button');
  const status = section.querySelector('[role=status]');
  const filters = { bot: '全部 Bot', chat: '全部会话', plan: '全部方案', status: '全部结果' };
  const selected = {};
  function render(data) {
    const rows = data.recent;
    const reports = new Map(rows.map(row => [row, turnReport(row)]));
    const open = [...root.querySelectorAll('[data-panel][open]')].map(el => el.dataset.panel);
    const selects = Object.entries(filters).map(([key, title]) => {
      const values = [...new Set(rows.map(r => r[key]).filter(Boolean))];
      const option = (value, text) => `<option value="${esc(value)}" ${selected[key] === value ? 'selected' : ''}>${esc(text)}</option>`;
      const reasons = values.map(v => {
        if (key === 'chat' && chatName(v) !== v) return option(v, chatName(v) + ' · ' + v);
        return option(v, key === 'status' ? label(v) : v);
      }).join('');
      const categories = key === 'status' ? [...new Set(rows.map(r => reports.get(r).group))] : [];
      const choices = categories.length
        ? `<optgroup label="按分类">${categories.map(g => option('group-' + g, groups[g])).join('')}</optgroup>
           <optgroup label="按具体结果">${reasons}</optgroup>` : reasons;
      // A selection may disappear from the rolling 200-turn window during
      // refresh. Dropping it would silently export unrelated conversations.
      const value = selected[key];
      const missing = value && !values.includes(value) && !categories.some(g => value === 'group-' + g);
      const previous = key === 'status' && value?.startsWith('group-') ? groups[value.slice(6)]
        : key === 'status' ? label(value) : value;
      return `<select aria-label="${title}" data-filter="${key}"><option value="">${title}</option>
        ${missing ? option(value, previous + '（无匹配）') : ''}${choices}</select>`;
    });
    root.innerHTML = `<div class="logActions"><h4>最近对话 <small data-count></small></h4>
      <button class="btn soft" data-export>导出全部日志</button></div>
      <small>用时从本轮开始算到接口返回，送达情况请在聊天端核对。保留最近 200 轮，重载清空。导出时自动刷新，分享前请检查隐私。${data.debug ? '正在记录正文和台词。' : ''}</small>
      <div class="logFilters">${selects.join('')}</div>
      <small data-sensitive hidden>当前记录含正文或台词。</small>
      <ol></ol>${panels(data)}`;
    for (const el of root.querySelectorAll('[data-panel]')) el.open = open.includes(el.dataset.panel);
    root.querySelector('input[type=number]').onchange = e => {
      const n = e.target.valueAsNumber;
      if (!Number.isInteger(n) || !e.target.validity.valid) {
        e.target.value = state.cfg.tts_concurrency || 4;
        status.textContent = '请输入 1 到 32 之间的整数。';
        return;
      }
      state.cfg.tts_concurrency = n;
      flushChanges();
    };
    const list = root.querySelector('ol');
    const exportButton = root.querySelector('[data-export]');
    let shown, filtered, latency;
    // Expanded debug records may contain 30,000 characters each. Materialize
    // one at a time. Copy and export always use the complete record.
    function detailFor(item) {
      const existing = item.querySelector('pre');
      if (existing) return existing;
      const pre = document.createElement('pre');
      const row = shown[item.dataset.index];
      pre.textContent = describe(row, reports.get(row));
      return item.insertBefore(pre, item.querySelector('button'));
    }
    list.addEventListener('toggle', e => {
      if (e.target.open) detailFor(e.target);
    }, true);
    function filter() {
      filtered = Object.values(selected).some(Boolean);
      shown = rows.filter(row => Object.entries(selected).every(([k, v]) =>
        !v || row[k] === v || (k === 'status' && v === 'group-' + reports.get(row).group)));
      exportButton.textContent = filtered ? '导出筛选记录' : '导出全部日志';
      root.querySelector('[data-count]').textContent = shown.length + ' 轮';
      const visible = shown.map(row => reports.get(row));
      latency = { text: responseStats(visible, 'text'), voice: responseStats(visible, 'voice') };
      root.querySelector('.turn-latency').innerHTML = latencyTable(latency);
      root.querySelector('[data-sensitive]').hidden = !shown.some(row => row.content && Object.keys(row.content).length);
      list.innerHTML = shown.map((row, i) => turnHtml(row, i, reports.get(row))).join('')
        || `<li>${rows.length ? '暂无匹配记录。' : '还没有对话记录。发送消息后，点刷新查看。'}</li>`;
    }
    filter();
    root.querySelectorAll('select').forEach(el => {
      el.onchange = () => {
        if (root.inert) return;
        selected[el.dataset.filter] = el.value;
        filter();
      };
    });
    let copySequence = 0, lastCopied;
    list.onclick = async e => {
      const button = e.target.closest('button');
      if (!button) return;
      const item = button.closest('details');
      const text = detailFor(item).textContent;
      if (button.hasAttribute('data-save-turn')) {
        saveFile('tts-turn-' + shown[item.dataset.index].id + '.txt', text, 'text/plain;charset=utf-8');
        return;
      }
      const id = ++copySequence;
      const current = () => id === copySequence && item.isConnected && item.open && !item.closest('[inert], [hidden]');
      const supersede = () => { if (id === copySequence) copySequence++; };
      if (lastCopied) lastCopied.textContent = '复制本轮';
      status.textContent = '';
      const copied = await copyTurn(button, text, current, supersede);
      if (!current()) return;
      status.textContent = copied ? '已复制本轮日志' : '未复制，请使用本轮下方的文本框或保存按钮。';
      if (copied) {
        lastCopied = button;
        button.textContent = '已复制';
        setTimeout(() => { if (id === copySequence) button.textContent = '复制本轮'; }, 2000);
      }
    };
    exportButton.onclick = () => update(null, exportButton);
    root.querySelector('[data-clear]').onclick = () => update({ clear: true });
    root.querySelector('[type=checkbox]').onchange = e => update({ debug: e.target.checked });
    if (!filtered) return { ...data, latency };
    return shown.length ? { recent: shown, latency } : null;
  }
  async function update(payload, exportButton) {
    if (refresh.disabled) return;
    refresh.disabled = true;
    root.inert = true;
    status.textContent = exportButton ? '正在获取最新日志…' : '正在更新…';
    try {
      let data;
      try {
        data = await bounded(payload ? bridge.apiPost('diagnostics', payload) : bridge.apiGet('diagnostics'));
      } catch (error) {
        // A lost reply does not tell us whether recording actually stopped.
        if (payload?.debug == null || parent.hidden) throw error;
        data = await bounded(bridge.apiGet('diagnostics'));
      }
      if (!section.isConnected || parent.hidden) return;
      // Leaving this tab removes the original button. A later visit may
      // repaint the same section, but must not resume the old download.
      const download = exportButton?.isConnected;
      const snapshot = render(data);
      if (download) {
        if (!snapshot) {
          status.textContent = '没有匹配的最新记录，未导出。';
          return;
        }
        saveFile('tts-' + Date.now() + '.json', JSON.stringify(snapshot, null, 2), 'application/json');
      }
      status.textContent = payload?.debug != null && payload.debug !== data.debug
        ? '修改未生效，已显示当前记录状态，请重试。'
        : '已更新 ' + clock.format(Date.now());
    } catch {
      if (payload?.debug != null) root.replaceChildren();
      status.textContent = payload?.debug != null
        ? '无法确认是否记录正文和台词，请点击刷新核对。'
        : exportButton ? '无法导出最新日志，请重试。' : '更新失败，请刷新重试。';
    } finally {
      refresh.disabled = root.inert = false;
    }
  }
  refresh.onclick = () => update();
}
