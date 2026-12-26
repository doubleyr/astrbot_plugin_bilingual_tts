import { esc } from './components.js';
import { state } from './store.js';
import { bridge, bounded } from './bridge.js';

const decisions = {
  eligible: '交给模型判断', disabled: '总开关关闭', unmatched: '未匹配方案',
  incomplete: '方案缺少配置', muted_plan: '仅发文字', changed: '方案已更改',
  unsupported_platform: '当前平台或场景不支持',
  cooldown: '群聊冷却', invite: '仅应邀', probability: '未抽中',
};
const skips = {
  streaming_order: '流式输出无法保留指定顺序',
  no_tool: '未调用语音工具', no_tag: '未给语音标记', score: '评分未通过',
  cooldown: '群聊冷却', rule: '命中跳过规则', short: '有效字符不足', long: '超过字数上限',
};
const results = {
  sent: '接口正常返回', synthesis: '合成失败', send: '发送异常', cooldown: '冷却',
  busy: '繁忙', expired: '排队过期', blocked: '状态变化', cancelled: '取消',
};
const number = (v) => Number.isSafeInteger(v) && v > 0 ? v : 0;
const duration = (v) => v == null ? '—' : v >= 1000 ? (number(v) / 1000).toFixed(2) + ' 秒' : number(v) + ' ms';
function distribution(title, labels, counts = {}) {
  const rows = Object.entries(labels).map(([key, label]) => [label, number(counts[key])]);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);
  return `<div class="dist"><h4>${title}<small>${total} 次</small></h4>
    ${total ? rows.filter(([, n]) => n).map(([label, n]) =>
      `<div class="distRow"><span>${label}</span><span aria-hidden="true"><i style="width:${100 * n / total}%"></i></span><b>${n}</b></div>`
    ).join('') : '<small>暂无记录</small>'}</div>`;
}
const stages = {
  body: ['正文', { pending: '等待发送回调', unconfirmed: '正文未全部确认' }],
  direct: ['直接处理', { ...results, handoff: '已交给宿主' }],
  decision: ['判断', decisions], skip: ['跳过', skips], delivery: ['后置语音', results],
};
const advice = {
  pending: '等待正文发送回调以发出语音。如果一直没有后续记录，请检查流式响应或正文拦截。',
  unconfirmed: '部分正文缺少发送成功记录，已取消后置语音。请检查分段发送错误或正文是否被转换为图片。',
  handoff: '合成成功，语音已交给 AstrBot 随回复发送，插件无法确认平台端到达情况。',
  disabled: '语音总开关已关闭。',
  unmatched: '没有启用的方案匹配本次消息。',
  incomplete: '当前方案缺少声音、语音服务、音色或规则，不会改用其他方案。',
  muted_plan: '匹配到的方案设置为仅发文字。',
  changed: '本轮配置已变化，原语音已取消。',
  unsupported_platform: '当前平台或会话类型不支持发送语音（如 QQ 官方频道、企业微信智能机器人、微信公众号被动回复或个人微信），已自动仅发文字。',
  streaming_order: '当前运行器启用了流式输出，正文已先发出，为避免打乱指定顺序已跳过本轮语音。请检查运行器是否支持按轮次关闭流式回复，或在宿主关闭流式回复。',
  cooldown: '同群的语音仍在冷却或等待发送。',
  invite: '当前只响应明确的语音请求。',
  probability: '本轮未按概率触发语音。',
  no_tool: '工具模式需要模型调用语音工具，本轮未调用。',
  no_tag: '简单模式需要模型生成语音标签，本轮未生成。',
  score: '模型评分缺失、无效或低于本轮门槛。',
  rule: '台词命中了代码、链接或额外跳过条件。',
  short: '清洗后的台词太短。',
  long: '台词超过方案字数上限。',
  synthesis: '请用同一声音在声音库试听，核对服务地址、密钥和音色权限。',
  send: '语音已合成，发送接口异常。请检查 AstrBot 与对应平台适配器的连接与日志。',
  busy: '合成或后台队列已满。本轮语音未入队。',
  expired: '排队超过 2 秒。请检查合成耗时，或减少同群连续请求。',
  blocked: '发送前状态已变化。原语音已取消。',
  cancelled: '任务已取消。请检查是否发生重载或请求中止。',
  sent: '发送接口正常返回。若聊天端未收到，请检查对应平台适配器日志（如 NapCat、QQ 官方机器人、Telegram 等）。',
  eligible: '已交给模型判断。模型可能仅回复文字。正文先发时还需宿主触发发送后回调。',
};
const timestamp = t => new Date(t).toLocaleTimeString('zh-CN', {hour12: false});
function history(root, rows, filter) {
  const filtered = rows.filter(r => filter === 'all' ||
    (filter === 'issues' ? !['eligible','sent','pending','handoff'].includes(r.status) : filter === r.stage));
  root.innerHTML = filtered.map(r => {
    const [stage, labels] = stages[r.stage];
    const times = [['queue_ms','排队'],['synth_ms','合成'],['send_ms','发送']]
      .filter(([k]) => r[k] != null).map(([k, name]) => name + ' ' + duration(r[k]));
    const ok = ['eligible','sent','pending','handoff'].includes(r.status);
    return `<li><details><summary><time>${timestamp(r.at)}</time>
      <span>${stage} · ${labels[r.status]}</span><b class="${ok ? 'good' : ''}">${r.ms == null ? '' : duration(r.ms)}</b></summary>
      ${times.length ? `<p>${times.join('　')}</p>` : ''}<p>${esc(r.detail || advice[r.status])}</p></details></li>`;
  }).join('') || '<p>当前筛选下暂无记录。</p>';
}
function environmentHtml(env) {
  if (!env || typeof env !== 'object') return '';
  const platforms = Array.isArray(env.platforms) ? env.platforms : [];
  const warnings = Array.isArray(env.warnings) ? env.warnings : [];
  const platText = platforms.length
    ? platforms.map((p) => p.label || p.name || p.id).join('、')
    : '未检测到或由宿主托管';
  const warnHtml = warnings.length
    ? `<div class="notice"><div><b>平台转码环境提醒</b>${warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div></div>`
    : '';
  return `<div class="runtimeValues runtimeEnv">
    <div><small>已启用平台</small><strong>${esc(platText)}</strong></div>
    <div><small>FFmpeg 转码</small><strong>${env.ffmpeg ? '已就绪' : '未检测到'}</strong></div>
    <div><small>SILK 编码（QQ 官方）</small><strong>${env.silk ? '已就绪' : '未安装'}</strong></div>
  </div>${warnHtml}`;
}
function renderStats(root) {
  const data = state.diagnostics, cache = data.cache || {};
  const hits = number(cache.hits), total = hits + number(cache.misses);
  const recent = (data.recent || []).filter(r => Object.hasOwn(stages, r.stage) &&
    Object.hasOwn(stages[r.stage][1], r.status) && Number.isFinite(r.at));
  const values = [
    ['后台处理 / 排队', number(data.active) + ' / ' + number(data.waiting)],
    ['后置耗时中位数', duration(data.median)],
    ['后置耗时 P95', duration(data.p95)],
    ['音频缓存命中', total ? Math.round(hits / total * 100) + '%' : '—'],
  ];
  const last = recent[0], selected = root.querySelector('select')?.value || 'all';
  const minutes = Math.floor(number(data.uptime) / 60);
  root.innerHTML = `<small>本次加载已运行 ${Math.floor(minutes/60)} 小时 ${minutes%60} 分钟 · 全部会话 · 重载后清零</small>
    <div class="notice"><div><b>${last ? stages[last.stage][0] + ' · ' + stages[last.stage][1][last.status] : '等待第一条对话'}</b>
    <p>${last ? esc(last.detail || advice[last.status]) : '在聊天平台中向 Bot 发送“用语音说你好”，再点刷新。声音库试听只计入缓存统计。'}</p></div></div>
    ${environmentHtml(data.environment)}
    <div class="runtimeValues">${values.map(([k, v]) =>
    `<div><small>${k}</small><strong>${v}</strong></div>`).join('')}</div>
    <div class="distributions">${distribution('发声判断', decisions, data.decisions)}
    ${distribution('正文后的语音', results, data.counts)}</div>
    ${Object.values(data.skips || {}).some(number) ?
      distribution('合成前跳过', skips, data.skips) : ''}
    <div class="historyTitle"><h4>最近动态</h4><select aria-label="筛选处理记录">
      <option value="all">全部阶段</option><option value="issues">未发声原因</option>
      <option value="decision">发声判断</option><option value="skip">合成前跳过</option>
      <option value="direct">直接处理</option><option value="body">正文回调</option><option value="delivery">后置语音</option></select></div>
    <small>点击记录查看原因和建议。保留最近 60 个步骤，同一轮可有多条记录。</small>
    <ol></ol><details><summary>统计范围与缓存</summary>
    <p>每轮只记录首次发声判断和首次明确跳过。后置语音只统计正文发出后进入回调的任务，不含语音在前和仅发语音。接口返回不代表聊天端已送达。</p>
    <p>耗时含排队、合成和发送。最近 ${number(data.sample_count)} 次正常返回中，约 95% 在 P95 耗时内完成，最多统计 100 次。</p>
    <p>缓存命中 ${hits} / ${total} 次，含试听。当前 ${number(cache.items)} 条，占用 ${(number(cache.bytes) / 1048576).toFixed(2)} MiB。复用正在合成的请求 ${number(data.merged)} 次。</p>
    </details>`;
  const select = root.querySelector('select');
  select.value = selected;
  select.onchange = () => history(root.querySelector('ol'), recent, select.value);
  select.onchange();
}
export function mountDiagnostics(parent) {
  if (!state.diagnostics?.counts) state.diagnostics = { counts: {} };
  const section = document.createElement('section');
  section.className = 'runtime';
  section.innerHTML = `<div class="heading"><h3>运行诊断</h3>
    <button type="button" class="btn" aria-label="刷新运行诊断">刷新</button></div>
    <div class="runtimeBody"></div><small role="status"></small>`;
  parent.append(section);
  const root = section.querySelector('.runtimeBody'), button = section.querySelector('button');
  const status = section.querySelector('[role=status]');
  renderStats(root);
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = '正在更新…';
    try {
      const next = await bounded(bridge.apiGet('config'));
      if (!section.isConnected) return;
      if (!next?.diagnostics?.counts) throw Error();
      // Do not apply the fetched configuration or revision over local drafts.
      state.diagnostics = next.diagnostics;
      renderStats(root);
      status.textContent = '已更新 · ' + new Date().toLocaleTimeString();
    } catch {
      status.textContent = '刷新失败，已保留上次数据，请重试。';
    } finally {
      button.disabled = false;
    }
  };
}
