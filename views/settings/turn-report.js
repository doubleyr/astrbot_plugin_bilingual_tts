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

const progress = {
  'decision.eligible': '正在等待模型回复',
  'queue.submitted': '语音已进入队列',
  'synthesis.started': '正在合成语音',
  'parameters.resolved': '已确定声音参数，等待合成结果',
  'request.synthesize': '正在请求合成',
  'request.download': '正在下载语音',
  'request.retry': '正在等待重试',
  'send.started': '正在等待语音发送接口返回',
};

const outcomes = {
  disabled: ['skipped', '全局语音已关闭'],
  cooldown: ['skipped', '本群正在处理语音或还没到下次发声时间'],
  text_required: ['skipped', '台词可能遗漏信息，已保留完整文字'],
  unmatched: ['attention', '没有匹配到启用的方案', '检查人格、会话和发言人是否同时满足所选目标。'],
  incomplete: ['attention', '命中的方案配置不完整', '检查该方案的声音、服务、音色和规则。'],
  unsupported_platform: ['attention', '当前平台或会话不支持语音', '用 /btts status 查看当前环境提示。'],
  changed: ['skipped', '设置已变更，本轮停止发声'],
  blocked: ['attention', '本轮已停止发声', '检查方案、服务或会话权限是否变更。'],
  cancelled: ['attention', '语音任务已取消'],
  short: ['attention', '台词为空或清洗后没有可朗读内容', '检查语音规则中的清洗和跳过条件。'],
  unfinished: ['attention', '正文尚不完整或仍有其他工具任务'],
  conflicting_voice: ['attention', '语音参数冲突，已保留文字', '检查模型是否重复提交了不同的台词。'],
  streaming_order: ['attention', '流式输出无法保证所选顺序', '检查聊天模型的流式输出设置。'],
  unconfirmed: ['attention', '未确认全部正文发送，语音未发出', '检查文字发送结果和平台回调。'],
  no_hook: ['attention', '超过一分钟未收到正文回调', '核对聊天中的文字，稍后刷新查看进展。'],
  incomplete_turn: ['attention', '超过一分钟没有后续记录', '核对聊天和 AstrBot 日志，稍后刷新查看进展。'],
  unknown: ['attention', '语音发送结果未知', '为避免重复发送，本轮没有重发。请在聊天端核对。'],
  body_expired: ['error', '等待正文回调超时，语音任务已过期', '检查文字发送结果和平台回调。'],
  invalid_rule: ['error', '台词清洗失败', '检查语音规则中的替换内容和正则表达式。'],
  busy: ['error', '语音任务已满', '查看运行统计中的等候数量，稍后再试。'],
  expired: ['error', '语音排队超时', '查看运行统计中的等候数量和服务响应速度。'],
};

// All positions are relative to the same turn. An adapter returning, the
// host invoking its after-send hook and the user receiving a message differ.
function responseTimes(steps) {
  const valid = s => Number.isSafeInteger(s.at) && s.at >= 0;
  const body = steps.filter(s => s.stage === 'body' && valid(s));
  const callback = body.find(s => s.status === 'confirmed');
  let text = body.find(s => s.status === 'returned' && s.complete === true);
  // Older hosts lack a completion marker. Only use an unambiguous single
  // return followed by a matching confirmation, never the callback time.
  if (!text && callback) {
    const calls = body.filter(s => s.status !== 'waiting_body' && s !== callback);
    const [s] = calls;
    if (calls.length === 1 && s.status === 'returned' && s.complete == null &&
        s.parts > 0 && s.parts === s.required && s.at <= callback.at) text = s;
  }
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
  const step = stage => row.steps.find(s => s.stage === stage);
  let result = Object.hasOwn(outcomes, row.status)
    ? outcomes[row.status] : ['attention', '暂无明确结果', '展开查看本轮记录。'];
  switch (row.status) {
    case 'pending':
    case 'waiting_body': {
      // A body callback can arrive in the middle of a speech request.
      const last = row.steps.findLast(s => s.stage !== 'body');
      const fallback = row.status === 'waiting_body' ? '正在等正文发送确认' : '本轮尚未结束';
      result = ['progress', progress[last?.stage + '.' + last?.status] || fallback];
      break;
    }
    case 'no_tool':
    case 'no_tag': {
      // Both prompts allow a plain reply. There is no submitted score
      // from which to infer that the model fell below the threshold.
      const smart = Number.isFinite(step('decision')?.threshold) || row.tier;
      result = ['text', smart ? '未收到语音台词，无评分' : '未收到语音台词'];
      break;
    }
    case 'probability': {
      const chance = step('decision')?.probability;
      const reason = chance === 0 ? '发声概率为 0%，只发文字'
        : Number.isFinite(chance) ? `发声概率为 ${chance}%，本轮未抽中` : '本轮未抽中';
      result = ['skipped', reason];
      break;
    }
    case 'score': {
      const score = step('mode')?.score, threshold = step('decision')?.threshold;
      if (!Number.isFinite(score)) {
        result = ['attention', '模型没有提供有效评分', '检查聊天模型是否按语音规则提交评分。'];
      } else if (Number.isFinite(threshold) && score < threshold) {
        const tier = row.tier ? `「${row.tier}」` : '智能判断';
        result = ['skipped', `本轮评分未达到${tier}的发声要求`];
      } else {
        result = ['attention', '无法确认本轮评分要求', '展开查看评分记录。'];
      }
      break;
    }
    case 'long': {
      const clean = step('clean');
      const reason = Number.isFinite(clean?.after) && Number.isFinite(clean.max_length)
        ? `清洗后台词 ${clean.after} 字，超过本轮 ${clean.max_length} 字的上限` : '台词超过本轮字数上限';
      result = ['attention', reason, '请缩短台词或调整方案高级设置中的字数上限。'];
      break;
    }
    case 'synthesis':
    case 'send': {
      const detail = row.steps.find(s => s.stage === 'delivery' && s.status === row.status)?.detail;
      const synthesis = row.status === 'synthesis';
      result = ['error', synthesis ? '合成失败' : '语音发送异常',
        detail || (synthesis ? '在声音库试听同一声音，检查语音服务。' : '检查平台权限和发送记录。')];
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
  return { group, reason, hint, reference, times: responseTimes(row.steps) };
}
