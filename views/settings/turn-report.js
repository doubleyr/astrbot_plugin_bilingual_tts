// The summary and its filter both use the recorded turn. Editing a plan later
// must never change the explanation of an earlier decision.
export const groups = {
  returned: '接口已返回',
  text: '仅文字',
  skipped: '正常跳过',
  attention: '需要关注',
  error: '发生错误',
  progress: '处理中',
};

const validRating = n => Number.isInteger(n) && n >= 1 && n <= 5;

// These are host-side observations. Providers can still omit tools later.
const toolStates = { listed: '在列', missing: '未在列', disabled: '已停用' };
export function toolEvidence(row) {
  if (row.mode !== 'tool') return '';
  const checkpoints = [['准备请求', row.request_tool], ['启动运行器', row.agent_tool]];
  return checkpoints.filter(([, state]) => Object.hasOwn(toolStates, state))
    .map(([name, state]) => name + '时' + toolStates[state]).join('，');
}

function missingToolHint(row) {
  switch (row.agent_tool ?? row.request_tool) {
    case 'disabled':
      return '语音工具已停用。检查 AstrBot 工具开关和当前人格的工具权限。';
    case 'missing':
      return '工具列表中没有语音工具。检查 AstrBot 插件开关和当前人格的工具权限。';
    case 'listed':
      return '宿主列出了语音工具，无法确认模型是否收到。请检查模型的工具调用能力及 AstrBot 的 full 模式。';
    default:
      return '本轮要求提交台词，未记录工具是否可用。请检查当前人格的工具权限和模型的工具调用能力。';
  }
}

// Read the final submission even when a snapshot still carries the outcome of
// an earlier tool call. An explicit skip or delivery result takes precedence.
function submission({ steps, status }) {
  const decision = steps.find(s => s.stage === 'decision');
  const mode = steps.findLast(s => s.stage === 'mode');
  const skipped = steps.find(s => s.stage === 'skip');
  const clean = steps.find(s => s.stage === 'clean');
  const eligible = decision?.status === 'eligible';
  const smart = eligible && validRating(decision.threshold) && decision.probability == null;
  const attempted = mode?.status === 'tool' || mode?.status === 'simple';
  if (status === 'unfinished' && attempted && !skipped) status = 'pending';
  // delivery.blocked can follow a successful decision or synthesis.
  const skip = skipped?.status ?? (status === 'blocked' ? null : status);
  // prepare_line rejects an empty script before scoring. clean_line can also
  // produce 'short', but only after the model submitted a nonempty script.
  const empty = attempted && skip === 'short' && !clean;
  const missing = empty || skip === 'no_tool' || skip === 'no_tag';
  const submitted = attempted && !missing;
  // A rejection before scoring differs from a later synthesis or delivery failure.
  const blocked = skip === 'blocked' || skip === 'unsupported_platform';
  const rating = smart && submitted && !blocked && validRating(mode.score)
    ? { score: mode.score, met: mode.score >= decision.threshold } : null;
  const draw = steps.find(s => s.stage === 'probability' && (s.status === 'selected' || s.status === 'missed'))?.status;
  const value = decision?.probability;
  const chance = eligible && Number.isInteger(value) && value >= 0 && value <= 100
    ? { value, outcome: missing ? 'missing' : blocked ? 'other' : draw ?? 'other' } : null;
  return { status, decision, mode, skip, clean, eligible, smart, missing, empty, submitted, blocked, rating, draw, chance };
}

const progress = {
  'decision.eligible': '正在等待模型回复',
  'queue.submitted': '语音已进入队列',
  'synthesis.started': '正在合成语音',
  'parameters.resolved': '已确定声音参数，等待合成结果',
  'request.synthesize': '正在请求合成',
  'request.download': '正在下载语音',
  'send.started': '正在等待语音发送接口返回',
};

const outcomes = {
  disabled: ['skipped', '全局语音已关闭'],
  cooldown: ['skipped', '本群还没到下次语音合成时间'],
  unmatched: ['attention', '没有匹配到启用的方案', '检查人格、会话和发言人是否同时满足所选目标。'],
  incomplete: ['attention', '命中的方案配置不完整', '检查该方案的声音、服务、音色和规则。'],
  unsupported_platform: ['attention', '当前平台或会话不支持语音', '用 /btts status 查看当前环境提示。'],
  changed: ['skipped', '设置已变更，本轮停止发声'],
  blocked: ['attention', '本轮已停止发声', '检查方案、服务或会话权限是否变更。'],
  cancelled: ['attention', '语音任务已取消'],
  short: ['attention', '台词没有可朗读内容'],
  unfinished: ['attention', '正文尚不完整或仍有其他工具任务'],
  conflicting_voice: ['attention', '语音参数冲突，已保留文字', '检查模型是否重复提交了不同的台词。'],
  streaming_order: ['attention', '流式输出无法保证所选顺序', '检查聊天模型的流式输出设置。'],
  unconfirmed: ['attention', '未确认全部正文发送，语音未发出', '检查文字发送结果和平台回调。'],
  no_hook: ['attention', '超过一分钟未收到正文回调', '核对聊天中的文字，稍后刷新查看进展。'],
  incomplete_turn: ['attention', '超过一分钟没有后续记录', '核对聊天和 AstrBot 日志，稍后刷新查看进展。'],
  unknown: ['attention', '语音发送结果未知', '为避免重复发送，本轮没有重发。请在聊天端核对。'],
  body_expired: ['error', '等待正文回调超时，语音任务已过期', '检查文字发送结果和平台回调。'],
  invalid_rule: ['error', '文本处理失败', '检查语音规则中的替换内容和正则表达式。'],
  busy: ['error', '语音排队失败', '查看运行统计中的等候数量，稍后再试。'],
  expired: ['error', '语音排队超时', '查看运行统计中的等候数量和服务响应速度。'],
};

// All positions are relative to the same turn. An adapter returning, the
// host invoking its after-send hook and the user receiving a message differ.
function responseTimes(steps) {
  const valid = s => Number.isSafeInteger(s.at) && s.at >= 0;
  const body = steps.filter(s => s.stage === 'body' && valid(s));
  const callback = body.find(s => s.status === 'confirmed');
  const text = body.find(s => s.status === 'returned' && s.complete === true);
  const voice = steps.find(s => s.stage === 'send' && valid(s) &&
    ['receipt', 'accepted', 'returned'].includes(s.status));
  return {
    text: text?.at,
    voice: voice?.at,
    callbackGap: callback && text && callback.at >= text.at ? callback.at - text.at : undefined,
  };
}

export function responseStats(reports, channel) {
  const times = reports.map(r => r.times[channel]).filter(t => t != null).sort((a, b) => a - b);
  const count = times.length;
  if (!count) return { count };
  const mid = Math.floor(count / 2);
  return {
    count,
    median: count % 2 ? times[mid] : Math.round((times[mid - 1] + times[mid]) / 2),
    p95: times[Math.ceil(count * 0.95) - 1],
  };
}

export function turnReport(row) {
  const info = submission(row);
  const { status, decision, mode, clean, empty } = info;
  let result = Object.hasOwn(outcomes, status)
    ? outcomes[status] : ['attention', '暂无明确结果', '展开查看本轮记录。'];
  switch (status) {
    case 'pending':
    case 'waiting_body': {
      // A body callback can arrive in the middle of a speech request.
      const last = row.steps.findLast(s => s.stage !== 'body');
      const fallback = status === 'waiting_body' ? '正在等正文发送确认' : '本轮尚未结束';
      result = ['progress', progress[last?.stage + '.' + last?.status] || fallback];
      break;
    }
    case 'short':
      if (empty) result = ['text', '模型提交的台词为空'];
      else if (clean?.status === 'changed')
        result = ['attention', '处理后没有可朗读内容', '检查语音规则中的「文本处理」。'];
      break;
    case 'no_tool':
    case 'no_tag': {
      // A missing submission has no score. Only an eligible turn requested a script.
      const smart = Number.isFinite(decision?.threshold) || row.tier;
      const reason = row.status === 'no_tool' ? '未调用语音工具' : '未提供有效语音标签';
      const hint = decision?.status !== 'eligible' ? '' : status === 'no_tool'
        ? missingToolHint(row) : '本轮要求提交台词，请检查模型是否按指定模式输出。';
      result = ['text', smart ? reason + '，无评分' : reason, hint];
      break;
    }
    case 'probability': {
      const chance = decision?.probability;
      const reason = chance === 0 ? '发声概率为 0%，只发文字'
        : Number.isFinite(chance) ? `发声概率为 ${chance}%，本轮未抽中` : '本轮未抽中';
      result = ['skipped', info.draw === 'missed' ? '已收到台词，' + reason : reason];
      break;
    }
    case 'score': {
      const score = mode?.score;
      const threshold = decision?.threshold;
      if (!validRating(score)) {
        result = ['attention', '模型没有提供有效评分', '检查聊天模型是否按语音规则提交评分。'];
      } else if (validRating(threshold) && score < threshold) {
        const tier = row.tier ? `「${row.tier}」` : '智能判断';
        result = ['skipped', `本轮 ${score} 分，未达到${tier}的 ${threshold} 分，未请求合成`];
      } else {
        result = ['attention', '无法确认本轮评分要求', '展开查看评分记录。'];
      }
      break;
    }
    case 'long': {
      const reason = Number.isFinite(clean?.after) && Number.isFinite(clean.max_length)
        ? `台词 ${clean.after} 字，超过本轮 ${clean.max_length} 字的上限` : '台词超过本轮字数上限';
      result = ['attention', reason, '请缩短台词或调整方案高级设置中的字数上限。'];
      break;
    }
    case 'synthesis':
    case 'send': {
      const detail = row.steps.find(s => s.stage === 'delivery' && s.status === row.status)?.detail;
      const synthesis = row.status === 'synthesis';
      result = ['error', synthesis ? '合成失败' : '语音发送异常',
        detail || (synthesis ? '在「我的声音」试听同一声音，检查语音服务。' : '检查平台权限和发送记录。')];
      break;
    }
    case 'sent': {
      const send = row.steps.findLast(s => s.stage === 'send');
      result = send?.status === 'receipt'
        ? ['returned', '已取得语音消息编号']
        : ['returned', '未取得语音消息编号', send?.detail || '请在聊天端核对是否收到。'];
      break;
    }
  }
  if (['returned', 'text', 'skipped'].includes(result[0]) &&
      row.steps.some(s => s.stage === 'body' && ['failed', 'rejected', 'unknown', 'unconfirmed'].includes(s.status))) {
    const voice = row.status === 'sent' ? '语音接口已返回' : '本轮未发语音';
    result = ['attention', voice + '，文字发送有异常', '请在聊天端核对正文。'];
  }
  const [group, reason, hint = ''] = result;
  const quote = row.steps.find(s => s.stage === 'quote' && s.status === 'matched');
  const reference = !quote ? '' : Number.isSafeInteger(quote.source_turn) && quote.source_turn > 0
    ? '引用了第 ' + quote.source_turn + ' 轮语音' : '已匹配引用语音';
  return { row, ...info, group, reason, hint, reference, times: responseTimes(row.steps) };
}
