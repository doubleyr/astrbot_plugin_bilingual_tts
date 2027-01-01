export function scoreStats(reports) {
  const stats = { counts: [0, 0, 0, 0, 0], passed: 0, failed: 0, missing: 0, invalid: 0 };
  for (const info of reports) {
    if (!info.smart) continue;
    if (info.rating) {
      stats.counts[info.rating.score - 1]++;
      stats[info.rating.met ? 'passed' : 'failed']++;
    } else if (info.missing) stats.missing++;
    else if (info.submitted && info.skip === 'score') stats.invalid++;
  }
  return stats;
}

export function probabilityStats(reports) {
  const counts = () => ({ total: 0, selected: 0, missed: 0, missing: 0, other: 0 });
  const stats = counts(), groups = new Map();
  for (const { chance } of reports) {
    if (!chance) continue;
    const { value, outcome } = chance;
    if (!groups.has(value)) groups.set(value, { value, ...counts() });
    for (const bucket of [stats, groups.get(value)]) {
      bucket.total++;
      bucket[outcome]++;
    }
  }
  return { ...stats, groups: [...groups.values()].sort((a, b) => a.value - b.value) };
}

const checks = {
  eligible: ['已通过', 'ok'],
  disabled: ['语音已关闭', 'skip'],
  cooldown: ['群聊间隔内', 'skip'],
  changed: ['设置已变更', 'skip'],
  unmatched: ['未匹配方案', 'warn'],
  incomplete: ['配置不完整', 'warn'],
  unsupported_platform: ['平台不支持', 'warn'],
};
const unknown = ['无记录', 'idle'];
const idle = ['未触发', 'idle'];

function modelNode({ decision, mode, skip, eligible, missing, empty, submitted }, pending) {
  if (!eligible && Object.hasOwn(checks, decision?.status)) return ['未要求', 'idle'];
  if (empty) return ['台词为空', 'warn'];
  if (missing) return [skip === 'no_tool' ? '未调用语音工具' : '缺少有效语音标签', 'warn'];
  if (submitted) return [mode.status === 'tool' ? '已调用语音工具' : '已提交语音标签', 'ok'];
  if (skip === 'conflicting_voice') return ['语音参数冲突', 'warn'];
  if (mode?.status === 'unfinished' || skip === 'unfinished') return ['提交未完成', 'warn'];
  if (skip === 'streaming_order') return ['流式输出受限', 'warn'];
  return eligible && pending ? ['等待提交', 'pending'] : unknown;
}

function judgmentNode(info) {
  const { decision, skip, eligible, smart, missing, submitted, rating, chance } = info;
  if (!Object.hasOwn(checks, decision?.status)) return unknown;
  if (missing || !eligible) return idle;
  if (info.blocked) return ['检查未通过', 'warn'];
  if (smart) {
    if (!submitted) return idle;
    if (!rating) return skip === 'score' ? ['无有效评分', 'warn'] : unknown;
    return [`${rating.score} 分${rating.met ? '达到' : '低于'}门槛 ${decision.threshold} 分`, rating.met ? 'ok' : 'skip'];
  }
  if (!chance) return unknown;
  const { value, outcome } = chance;
  if (outcome === 'missed') return [value === 0 ? '0% · 跳过' : value + '% · 未抽中', 'skip'];
  if (outcome === 'selected') return [value === 100 ? '100% · 通过' : value + '% · 抽中', 'ok'];
  return submitted ? unknown : idle;
}

function synthesisNode({ status, row: { steps }, skip, clean }, pending) {
  const synthesis = steps.findLast(s => s.stage === 'synthesis')?.status;
  const queue = steps.findLast(s => s.stage === 'queue')?.status;
  if (synthesis === 'ready') return ['已合成', 'ok'];
  if (status === 'cancelled') return ['已取消', 'warn'];
  if (status === 'blocked' && skip !== 'blocked') return ['已拦截', 'warn'];
  if (synthesis === 'failed' || status === 'synthesis') return ['合成失败', 'error'];
  if (synthesis === 'started') return pending ? ['合成中', 'pending'] : ['合成结果未知', 'warn'];
  if (status === 'busy' || queue === 'busy') return ['队列已满', 'error'];
  if (status === 'expired' || queue === 'expired') return ['排队超时', 'error'];
  if (queue && status === 'cooldown') return ['群聊间隔内', 'skip'];
  if (queue === 'submitted' && pending) return ['排队中', 'pending'];
  if (queue === 'ready' && pending) return ['准备合成', 'pending'];
  if (skip === 'invalid_rule') return ['文本处理失败', 'error'];
  if (skip === 'long') return ['台词过长', 'warn'];
  if (skip === 'short' && clean) return ['无可读内容', 'warn'];
  if (pending && clean) return ['等待合成', 'pending'];
  if (queue && status === 'incomplete_turn') return ['未见后续记录', 'warn'];
  return idle;
}

function sendNode({ steps, status }, pending, ready) {
  const sent = steps.findLast(s => s.stage === 'send')?.status;
  if (sent === 'receipt') return ['已取得消息编号', 'ok'];
  if (sent === 'accepted') return ['接口已受理', 'ok'];
  if (sent === 'returned' || status === 'sent') return ['接口已返回', 'ok'];
  if (sent === 'unknown' || status === 'unknown') return ['发送结果未知', 'warn'];
  if (sent === 'send' || status === 'send') return ['发送异常', 'error'];
  if (sent === 'blocked' || (ready && status === 'blocked')) return ['发送已拦截', 'warn'];
  if (ready && status === 'synthesis') return ['临时音频已失效', 'error'];
  if (ready && status === 'cancelled') return ['已取消', 'warn'];
  if (sent === 'started') return pending ? ['发送中', 'pending'] : ['发送结果未知', 'warn'];
  if (status === 'waiting_body') return ['等待正文回调', 'pending'];
  if (status === 'body_expired') return ['正文回调超时', 'error'];
  if (status === 'no_hook') return ['未见正文回调', 'warn'];
  if (status === 'unconfirmed') return ['正文未确认', 'warn'];
  if (ready && pending) return ['等待发送', 'pending'];
  return idle;
}

export function turnFlow(info) {
  const pending = info.status === 'pending' || info.status === 'waiting_body';
  const check = info.decision?.status;
  const synthesis = synthesisNode(info, pending);
  const sending = sendNode(info.row, pending, synthesis[1] === 'ok');
  const progressed = synthesis !== idle || sending !== idle || info.draw != null;
  const labels = ['方案检查', '模型提交', '发声判断', '语音合成', '语音发送'];
  const nodes = [
    Object.hasOwn(checks, check) ? checks[check] : unknown,
    modelNode(info, pending && !progressed),
    judgmentNode(info),
    synthesis,
    sending,
  ];
  // Missing evidence before an observed phase is not evidence of a skip.
  const last = nodes.findLastIndex(n => n !== idle && n !== unknown);
  return nodes.map((node, i) => {
    const [value, state] = node === idle && i < last ? unknown : node;
    return { label: labels[i], value, state };
  });
}

const phases = {
  decision: '方案检查', model: '等待模型', clean: '处理台词', queue: '语音排队',
  synthesis: '语音合成', body: '文字发送', send: '语音发送',
};

export function phaseSpans({ row, times }) {
  const spans = [];
  for (const { stage, status, at, ms } of row.steps) {
    // Request durations are nested in synthesis. Delivery and the host callback
    // measure several phases together. Each body interface call has its own ms.
    if (!Object.hasOwn(phases, stage)) continue;
    if (stage === 'body' && (status === 'confirmed' || status === 'unconfirmed')) continue;
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(ms) || ms < 0) continue;
    spans.push({ stage, label: phases[stage], start: Math.max(0, at - ms), end: at, ms });
  }
  const { text, callbackGap } = times;
  if (callbackGap != null) {
    spans.push({ stage: 'callback', label: '正文回调间隔', start: text, end: text + callbackGap, ms: callbackGap });
  }
  return spans.sort((a, b) => a.start - b.start);
}
