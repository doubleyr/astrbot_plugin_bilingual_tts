import { groups, responseStats, toolEvidence, turnReport } from './turn-report.js';
import { phaseSpans, scoreStats, turnFlow } from './turn-visuals.js';
import { outputs, tendencies } from './models.js';
import { copyFieldSelection, esc, icon, mobile } from './components.js';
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
const pageSize = 12;
const transcripts = [['body', '正文'], ['script', '原台词'], ['spoken', '朗读内容']];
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
  const evidence = toolEvidence(row);
  const lines = [
    '#' + row.id + '  ' + new Date(row.at).toLocaleString() + '  ' + groups[report.group] + '  记录时长 ' + duration(row.ms),
    report.reason,
    ...(times.length ? ['接口返回  ' + times.join('  ')] : []),
    ['Bot ' + row.bot, row.chat, row.persona, row.plan, row.preset_name, row.preset,
      label(row.mode), row.tier, label(row.output)].filter(Boolean).join(' · '),
    ...(evidence ? ['语音工具  ' + evidence] : []),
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
  for (const [k, title] of transcripts) {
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
function longestPhase(spans) {
  let longest;
  for (const span of spans) {
    if (span.stage !== 'callback' && span.ms >= 1000 && (!longest || span.ms > longest.ms)) longest = span;
  }
  return longest ? `${longest.label} ${duration(longest.ms)}` : '';
}
const clock = new Intl.DateTimeFormat('zh-CN', { hour12: false, timeStyle: 'medium' });
const markers = {
  returned: '✓', skipped: '–', text: 'T', progress: '…', attention: '!', error: '×', unknown: '?',
};
const outcomeColors = {
  returned: 'var(--chat)', text: 'var(--brand)', skipped: 'var(--dim)',
  attention: 'var(--warn)', error: 'var(--danger)', progress: 'var(--sky)',
};

// Keep the whole breakdown visible when selecting a slice. The same Bot,
// conversation and plan scope applies to the chart and its result filters.
function overview(rows, reports, status) {
  const counts = new Map();
  for (const row of rows) {
    const { group } = reports.get(row);
    counts.set(group, (counts.get(group) || 0) + 1);
  }
  let end = 0;
  const stops = [], keys = [];
  for (const [group, color] of Object.entries(outcomeColors)) {
    const count = counts.get(group);
    if (!count) continue;
    const value = 'group-' + group;
    const start = end;
    end += count;
    const from = 100 * start / rows.length, to = 100 * end / rows.length;
    const gap = counts.size > 1 ? Math.min(0.6, (to - from) / 4) : 0;
    stops.push(`${color} ${from}% ${to - gap}%`);
    if (gap) stops.push(`var(--paper) ${to - gap}% ${to}%`);
    keys.push(`<button type="button" data-outcome="${value}" aria-pressed="${status === value}" style="--tone:${color}">
      <i></i><span>${groups[group]}</span><strong>${count}</strong>
      <small>${Math.round(1000 * count / rows.length) / 10}%</small>${icon('right')}</button>`);
  }
  return `<div class="outcome-ring" style="--slices:${stops.join(',') || 'var(--line) 0% 100%'}">
    <div><strong>${rows.length}</strong><small>对话轮次</small></div></div>
    <div class="outcome-keys">${keys.join('') || '<small>暂无对话记录</small>'}</div>`;
}

function recentStrip(rows, reports) {
  const recent = rows.slice(0, pageSize);
  if (!recent.length) return '';
  const counts = new Map();
  const buttons = recent.map((row, index) => {
    const report = reports.get(row);
    const kind = row.status === 'unknown' ? 'unknown' : report.group;
    const hint = '#' + row.id + ' · ' + clock.format(row.at) + ' · ' + report.reason;
    counts.set(kind, (counts.get(kind) || 0) + 1);
    return `<button type="button" data-turn-id="${esc(row.id)}" data-index="${index}" data-group="${kind}"
      aria-expanded="false" aria-label="${esc(hint)}" title="${esc(hint)}">
      <b aria-hidden="true">${markers[kind]}</b><span>#${esc(row.id)}</span></button>`;
  });
  const legend = [...counts].map(([kind, count]) =>
    `<span data-group="${kind}"><b aria-hidden="true">${markers[kind]}</b>${groups[kind] || results[kind]} ${count}</span>`);
  return `<div class="turn-keys"><strong>最近 ${recent.length} 轮</strong>${legend.join('')}</div>
    <div class="turn-strip" style="--turns:${recent.length}" role="group" aria-label="从旧到新，选择轮次查看详情">${buttons.reverse().join('')}</div>`;
}

function scorePanel(rows, expanded) {
  const { counts, missing, invalid } = scoreStats(rows);
  const total = counts.reduce((n, count) => n + count, 0);
  if (!total && !missing && !invalid) return '';
  const peak = Math.max(...counts);
  const average = counts.reduce((n, count, i) => n + count * (i + 1), 0) / (total || 1);
  const summary = `<div class="chart-heading"><h4>智能评分</h4>
      ${total ? `<span>平均 <strong>${average.toFixed(1)}</strong> 分</span>` : ''}</div>
    <small class="score-summary">有效 ${total} 轮 · 漏交台词 ${missing} 轮 · 评分无效 ${invalid} 轮</small>`;
  if (!total) return summary + '<p>当前记录中没有有效评分。</p>';
  const distribution = counts.map((count, i) =>
    `<div data-rating="${i + 1}" aria-label="${i + 1} 分，${count} 轮">
      <div><b>${count}</b><i style="height:${100 * count / peak}%"></i></div>
      <span>${i + 1} 分</span></div>`).join('');
  let passed = 0;
  const bars = tendencies.map(([name], i) => {
    const score = 5 - i, count = counts[score - 1];
    passed += count;
    return `<tr class="score-row" data-score="${score}">
      <th scope="row">${score} 分</th>
      <td><div><span aria-hidden="true"><i style="width:${100 * count / total}%"></i></span>
        <span class="score-count">${count}</span></div></td>
      <td>${name}</td><td class="score-pass">${passed}</td></tr>`;
  });
  return summary + `<div class="rating-bars" role="group" aria-label="各分数的轮数">${distribution}</div>
    <details class="rating-tiers" ${expanded ? 'open' : ''}><summary>各档位预计达标轮数 ${icon('down')}</summary>
    <table class="score-table"><thead><tr><th>评分</th><th>轮数</th><th>档位</th><th>达标轮数</th></tr></thead>
    <tbody>${bars.join('')}</tbody></table>
    <small>按当前列表中达到或超过该分数的轮次估算，实际发声还受其他条件影响。</small></details>`;
}

const symbols = { ok: '✓', warn: '?', error: '!', skip: '–', pending: '…', idle: '·' };
function turnVisuals(row, report) {
  const evidence = toolEvidence(row);
  const nodes = turnFlow(row).map(({ label, value, state }) =>
    `<div data-state="${state}"><span aria-hidden="true">${symbols[state]}</span>
      <strong>${esc(label)}</strong><small>${esc(value)}</small></div>`);
  const flow = (evidence ? `<div class="tool-evidence"><strong>语音工具</strong> ${esc(evidence)}</div>` : '')
    + `<div class="turn-flow">${nodes.join('')}</div>`;
  const { spans } = report;
  if (!spans.length) return flow;
  const end = row.steps.reduce((max, step) => Math.max(max, number(step.at)), number(row.ms));
  const percent = ms => 100 * ms / (end || 1) + '%';
  const bars = spans.map(span =>
    `<div data-span="${esc(span.stage)}"><span>${esc(span.label)}</span>
      <span class="span-track" title="${span.start} – ${span.end} ms"><i style="left:${percent(span.start)};width:${percent(span.end - span.start)}"></i></span>
      <span>${duration(span.ms)}</span></div>`);
  const output = outputs[row.output]?.label;
  return flow + `<div class="turn-spans"><h4>阶段耗时 <small>${output ? esc(output) + ' · ' : ''}从本轮开始计时</small></h4>${bars.join('')}
    <div class="span-axis"><div><span>0 ms</span><span>${duration(end)}</span></div></div></div>`;
}

function recordedText(row) {
  if (!row.content_enabled || !row.content) return '';
  const parts = transcripts.filter(([key]) => row.content[key]);
  if (!parts.length) return '';
  const lines = parts.map(([key, name]) => {
    const text = key === 'spoken' && row.content.spoken === row.content.script ? '同原台词' : row.content[key];
    return `<dt>${name}</dt><dd>${esc(text)}</dd>`;
  });
  return `<details class="turn-text"><summary>${recording(row)}</summary><dl>${lines.join('')}</dl></details>`;
}

const chatName = id => (id && targetIndex.sessions.get(id)?.label) || id;
function turnHtml(row, index, report) {
  const { group, reason, hint } = report;
  const time = clock.format(row.at);
  const persona = row.persona === 'default' ? '默认人格' : row.persona;
  const chat = [chatName(row.chat), persona].filter(Boolean).join(' · ') || '未记录会话';
  const selected = [row.plan, row.preset_name || row.preset].filter(Boolean).join(' · ');
  const phase = longestPhase(report.spans);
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
      ${hint ? `<small class="turn-hint">${esc(hint)}</small>` : ''}
    </span>
    <span class="turn-duration">${times.length ? times.map(t => `<span>${t}</span>`).join('') : '记录 ' + duration(row.ms)}</span>
    <span class="turn-more"><span>详情</span></span>
    </summary><button class="btn soft" type="button" data-copy-turn>复制本轮</button>
    <button class="btn" type="button" data-collapse>收起本轮 ${icon('up')}</button></details></li>`;
}
function latencyTable(latency) {
  const max = Math.max(latency.text.p95 || 0, latency.voice.p95 || 0, 1);
  const rows = [['text', '文字'], ['voice', '语音']].map(([channel, name]) => {
    const { count, median, p95 } = latency[channel];
    return `<tr data-channel="${channel}"><th scope="row">${name}</th><td>${count}</td><td>${duration(median)}</td><td>${duration(p95)}</td></tr>
      <tr data-channel="${channel}" aria-hidden="true"><th colspan="4"><div class="latency-track"><i style="width:${100 * (p95 || 0) / max}%"></i>
        <i style="width:${100 * (median || 0) / max}%"></i></div></th></tr>`;
  });
  return `<caption>接口返回用时</caption>
    <thead><tr><th>接口</th><th>轮数</th><th>中位数</th><th>P95</th></tr></thead>
    <tbody>${rows.join('')}</tbody>`;
}
function panels(data) {
  const warnings = data.environment?.warnings || [];
  return `<details data-panel="stats"><summary>${icon('wave')}运行统计${icon('down')}</summary>
    <h4>本次加载以来</h4>
    <div class="runtimeValues">
      <div><small>后台处理 / 等候</small><strong>${number(data.active)} / ${number(data.waiting)}</strong></div>
      <div><small>本次加载已运行</small><strong>${Math.floor(number(data.uptime)/60)} 分钟</strong></div>
      <div><small>语音接口正常返回</small><strong>${number(data.counts.sent)} 次</strong></div>
    </div>
    <div class="distributions">${distribution('模型回复前检查', decisions, data.decisions)}
      ${distribution('语音处理', results, data.counts)}
      ${distribution('合成前跳过', { ...decisions, ...skips, blocked: results.blocked }, data.skips)}</div>
    <p>本次加载以来的累计数据不受筛选影响。仅保留最近 200 轮，重载清空。导出前自动刷新。</p>
    </details>
    <details data-panel="environment"><summary>${icon('server')}环境检查${warnings.length ? `<b>${warnings.length} 项提醒</b>` : ''}${icon('down')}</summary>
      ${environmentHtml(data.environment)}
      ${warnings.map(w => `<p class="env-warning">${esc(w)}</p>`).join('')}
    </details>
    <details data-panel="settings"><summary>${icon('sliders')}高级运行设置${data.debug ? '<b>正在记录正文和台词</b>' : ''}${icon('down')}</summary>
      <label class="logLimit">每个连接并发上限<input type="number" min="1" max="32" step="1"
        value="${number(state.cfg.tts_concurrency) || 4}" aria-label="每个连接并发上限"></label>
      <small>每连接独立排队，最长 30 秒。</small>
      <label class="logDebug"><input type="checkbox" ${data.debug ? 'checked' : ''}> 记录正文和台词（仅本次运行有效）</label>
      <small>从下一轮生效，不补录历史；关闭后已有记录保留到清空或重载。</small>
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
  section.innerHTML = `<button type="button" class="diag-action" data-refresh aria-label="刷新运行诊断" title="刷新运行诊断">${icon('reset')}</button>
    <small role="status"></small>
    <div class="runtimeBody"></div>`;
  parent.replaceChildren(section);
  const root = section.querySelector('.runtimeBody'), refresh = section.querySelector('button');
  const status = section.querySelector('[role=status]');
  const filters = { bot: '全部 Bot', chat: '全部会话', plan: '全部方案', status: '全部结果' };
  const selected = {};
  let filtersOpen = false;
  let mapOpen = false;
  let view = 'dashboard';
  function render(data) {
    if (!root.firstElementChild) view = 'dashboard';
    const rows = data.recent;
    const reports = new Map(rows.map(row => {
      const report = turnReport(row);
      return [row, { ...report, spans: phaseSpans(row, report.times) }];
    }));
    const filterValue = (row, key) => key === 'status' ? reports.get(row).status : row[key];
    const open = [...root.querySelectorAll('[data-panel][open]')].map(el => el.dataset.panel);
    const tiersOpen = root.querySelector('.rating-tiers')?.open;
    const selects = Object.entries(filters).map(([key, title]) => {
      const values = [...new Set(rows.map(r => filterValue(r, key)).filter(Boolean))];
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
      return `<label><span>${title.slice(2).trim()}</span><select aria-label="${title}" data-filter="${key}"><option value="">${title}</option>
        ${missing ? option(value, previous + '（无匹配）') : ''}${choices}</select>${icon('down')}</label>`;
    });
    const updated = clock.format(Date.now());
    root.innerHTML = `<div class="diag-bar">
        <div class="diag-switch" role="group" aria-label="诊断视图">
          <button type="button" data-view="dashboard" aria-controls="turn-dashboard">仪表盘</button>
          <button type="button" data-view="records" aria-controls="turn-records">回复记录</button>
        </div>
        <button type="button" class="diag-action" data-filter-toggle aria-label="筛选" title="筛选" aria-controls="turn-filters" aria-expanded="${filtersOpen}">${icon('sliders')}<span>筛选</span></button>
        <button type="button" class="diag-action" data-export>${icon('download')}<span></span></button>
      </div>
      <div class="logFilters diag-card" id="turn-filters" ${filtersOpen ? '' : 'hidden'}>${selects.join('')}
        <div><button type="button" data-reset>重置筛选</button><button type="button" class="btn primary" data-done>完成</button></div>
      </div>
      <div class="filter-summary"></div>
      <section id="turn-dashboard" aria-label="仪表盘">
        <div class="run-overview diag-card">
          <div class="chart-heading"><h4>回复概况</h4><small data-scope></small></div>
          <div class="outcome-chart"></div>
          <div class="overview-foot"></div>
        </div>
        <section class="diag-card" data-panel="scores"></section>
        <section class="timing-card diag-card">
          <table class="turn-latency"></table>
          <small>从本轮开始计时，深色为中位数，浅色为 P95。送达以聊天端为准。</small>
        </section>
        <section class="diag-card run-panels" aria-label="运行详情">${panels(data)}</section>
      </section>
      <section id="turn-records" aria-label="回复记录">
        <div class="record-heading"><h4>最近对话 <small data-count></small></h4>
          <button type="button" data-map-toggle aria-controls="turn-map" aria-expanded="${mapOpen}">${icon('layers')}轮次${icon('down')}</button>
        </div>
        <div class="recent-turns diag-card" id="turn-map"></div>
        <div class="record-notice"></div>
        <ol></ol><button class="btn" data-more hidden></button>
      </section>
      <div class="log-notices"><button type="button" data-no-tool></button><small data-sensitive hidden></small></div>`;
    for (const el of root.querySelectorAll('details[data-panel]')) el.open = open.includes(el.dataset.panel);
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
    const recent = root.querySelector('.recent-turns');
    const scores = root.querySelector('[data-panel=scores]');
    const exportButton = root.querySelector('[data-export]');
    const filterToggle = root.querySelector('[data-filter-toggle]');
    const mapToggle = root.querySelector('[data-map-toggle]');
    const chart = root.querySelector('.outcome-chart');
    const summary = root.querySelector('.filter-summary');
    const more = root.querySelector('[data-more]');
    const notices = root.querySelector('.log-notices');
    const missingButton = notices.querySelector('[data-no-tool]');
    function showView(next) {
      view = next;
      for (const tab of root.querySelectorAll('[data-view]')) {
        const active = tab.dataset.view === view;
        tab.setAttribute('aria-pressed', String(active));
        root.querySelector('#' + tab.getAttribute('aria-controls')).hidden = !active;
      }
      root.querySelector(view === 'dashboard' ? '.overview-foot' : '.record-notice').append(notices);
    }
    for (const tab of root.querySelectorAll('[data-view]')) tab.onclick = () => showView(tab.dataset.view);
    showView(view);
    function toggleFilters(next) {
      filtersOpen = next;
      filterToggle.setAttribute('aria-expanded', String(filtersOpen));
      root.querySelector('.logFilters').hidden = !filtersOpen;
    }
    filterToggle.onclick = () => toggleFilters(!filtersOpen);
    root.querySelector('[data-done]').onclick = () => {
      toggleFilters(false);
      filterToggle.focus();
    };
    root.querySelector('[data-reset]').onclick = () => {
      for (const select of root.querySelectorAll('[data-filter]')) selected[select.dataset.filter] = select.value = '';
      filter();
    };
    mapToggle.onclick = () => {
      mapOpen = !mapOpen;
      mapToggle.setAttribute('aria-expanded', String(mapOpen));
      recent.hidden = !mapOpen || !shown.length;
    };
    let shown, filtered, latency;
    // Expanded debug records may contain 30,000 characters each. Materialize
    // one at a time. Copy and export always use the complete record.
    function detailFor(item) {
      const existing = item.querySelector('pre');
      if (existing) return existing;
      const row = shown[item.dataset.index];
      const detail = document.createElement('div');
      detail.className = 'turn-detail';
      const index = Number(item.dataset.index);
      detail.innerHTML = `<div class="turn-nav">
        <button type="button" data-newer ${index === 0 ? 'disabled' : ''}>${icon('left')}上一条</button>
        <span>${index + 1} / ${shown.length}</span>
        <button type="button" data-older ${index + 1 === shown.length ? 'disabled' : ''}>下一条${icon('right')}</button>
      </div>` + recordedText(row) + turnVisuals(row, reports.get(row))
        + '<details class="turn-log"><summary>本轮日志</summary><pre></pre></details>';
      const pre = detail.querySelector('pre');
      pre.textContent = describe(row, reports.get(row));
      item.querySelector('[data-copy-turn]').before(detail);
      return pre;
    }
    list.addEventListener('toggle', e => {
      const item = e.target;
      if (!item.matches('details[data-index]')) return;
      if (item.open) {
        detailFor(item);
        if (mobile.matches) item.querySelector('summary').scrollIntoView({ block: 'start' });
      } else {
        for (const inner of item.querySelectorAll('details[open]')) inner.open = false;
      }
      recent.querySelector(`[data-index="${item.dataset.index}"]`)?.setAttribute('aria-expanded', String(item.open));
    }, true);
    function openTurn(index) {
      if (!list.children[index]) showMore();
      const item = list.children[index].firstElementChild;
      const wasOpen = item.open;
      item.open = true;
      const target = item.querySelector('summary');
      target.focus({ preventScroll: true });
      if (mobile.matches) {
        if (wasOpen) target.scrollIntoView({ block: 'start' });
      } else {
        detailFor(item);
        list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollIntoView({ block: 'nearest' });
      }
    }
    recent.onclick = e => {
      const button = e.target.closest('button[data-index]');
      if (button) openTurn(Number(button.dataset.index));
    };
    // Only the visible list is paged. Export, scores and timings always use
    // the entire selection, including turns the user hasn't scrolled to yet.
    function showMore() {
      const start = list.children.length;
      const batch = start || mobile.matches ? pageSize : shown.length;
      list.insertAdjacentHTML('beforeend', shown.slice(start, start + batch).map((row, i) =>
        turnHtml(row, start + i, reports.get(row))).join(''));
      const left = shown.length - list.children.length;
      more.hidden = !left;
      more.textContent = `再显示 ${Math.min(pageSize, left)} 轮（剩余 ${left} 轮）`;
    }
    more.onclick = () => {
      const start = list.children.length;
      showMore();
      list.children[start].querySelector('summary').focus({ preventScroll: true });
    };
    chart.onclick = missingButton.onclick = summary.onclick = e => {
      const button = e.target.closest('button');
      if (!button) return;
      const key = button.dataset.remove || 'status';
      const outcome = button.dataset.outcome;
      selected[key] = button.hasAttribute('data-remove') || (outcome && selected.status === outcome)
        ? '' : outcome || 'no_tool';
      root.querySelector(`[data-filter="${key}"]`).value = selected[key];
      filter();
      if (outcome || button === missingButton) {
        toggleFilters(false);
        showView('records');
        root.querySelector('[data-view=records]').focus({ preventScroll: true });
        section.scrollIntoView({ block: 'start' });
      }
    };
    function filter() {
      const active = Object.keys(selected).filter(k => selected[k]);
      filtered = active.length > 0;
      const scope = rows.filter(row => active.every(k => k === 'status' || row[k] === selected[k]));
      root.querySelector('[data-scope]').textContent = selected.status ? '含全部结果' : updated + ' 更新';
      chart.innerHTML = overview(scope, reports, selected.status);
      shown = scope.filter(row => !selected.status || filterValue(row, 'status') === selected.status ||
        selected.status === 'group-' + reports.get(row).group);
      const missing = scope.filter(row => filterValue(row, 'status') === 'no_tool').length;
      const chips = active.map(k => {
        const name = root.querySelector(`[data-filter="${k}"]`).selectedOptions[0].textContent;
        return `<button type="button" data-remove="${k}" aria-label="取消筛选 ${esc(name)}"><span class="cut">${esc(name)}</span>${icon('x')}</button>`;
      });
      missingButton.hidden = !missing || !!selected.status;
      missingButton.innerHTML = `未调用语音工具 ${missing} 轮 ${icon('right')}`;
      summary.innerHTML = chips.join('');
      filterToggle.classList.toggle('active', filtered);
      exportButton.title = filtered ? '导出筛选记录' : '导出全部日志';
      exportButton.setAttribute('aria-label', exportButton.title);
      exportButton.querySelector('span').textContent = exportButton.title;
      root.querySelector('[data-count]').textContent = shown.length + ' 轮';
      const visible = shown.map(row => reports.get(row));
      recent.innerHTML = recentStrip(shown, reports);
      recent.hidden = !mapOpen || !shown.length;
      mapToggle.disabled = !shown.length;
      scores.innerHTML = scorePanel(shown, scores.querySelector('.rating-tiers')?.open ?? tiersOpen);
      scores.hidden = !scores.firstElementChild;
      latency = { text: responseStats(visible, 'text'), voice: responseStats(visible, 'voice') };
      root.querySelector('.turn-latency').innerHTML = latencyTable(latency);
      const sensitive = root.querySelector('[data-sensitive]');
      const hasContent = shown.some(row => row.content && Object.keys(row.content).length);
      sensitive.hidden = !hasContent && !data.debug;
      sensitive.textContent = data.debug ? '正在记录正文和台词。' : '当前记录含正文或台词。';
      notices.hidden = sensitive.hidden && missingButton.hidden;
      list.replaceChildren();
      showMore();
      if (!shown.length) list.innerHTML = `<li>${rows.length ? '暂无匹配记录。' : '还没有对话记录。发送消息后，点刷新查看。'}</li>`;
      list.scrollTop = 0;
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
      if (button.matches('[data-newer], [data-older]')) {
        const next = Number(item.dataset.index) + (button.hasAttribute('data-newer') ? -1 : 1);
        if (!shown[next]) return;
        item.open = false;
        openTurn(next);
        return;
      }
      if (button.hasAttribute('data-collapse')) {
        item.open = false;
        const target = item.querySelector('summary');
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'start' });
        return;
      }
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
        ? '修改未生效，已显示当前记录状态，请重试。' : '';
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
