import assert from 'node:assert/strict';
import test from 'node:test';
import { responseStats, toolEvidence, turnReport } from '../views/settings/turn-report.js';

test('host tool lists explain omissions without claiming the provider received a tool', () => {
  const row = { mode: 'tool', status: 'no_tool', steps: [
    { stage: 'decision', status: 'eligible', threshold: 3 }, { stage: 'skip', status: 'no_tool' },
  ] };
  assert.equal(toolEvidence(row), '');
  assert.match(turnReport(row).hint, /未记录工具是否可用/);
  row.request_tool = 'disabled';
  assert.match(turnReport(row).hint, /已停用/);
  row.agent_tool = 'listed';
  assert.match(turnReport(row).hint, /无法确认模型是否收到/);
  assert.equal(toolEvidence(row), '准备请求时已停用，启动运行器时在列');
  row.agent_tool = 'missing';
  assert.match(turnReport(row).hint, /工具列表中没有/);
  assert.equal(turnReport(row).reason, '未调用语音工具，无评分');
  assert.equal(toolEvidence({ ...row, mode: 'simple' }), '');
  assert.equal(toolEvidence({ ...row, request_tool: 'constructor', agent_tool: 'unknown' }), '');
});

test('response times come from the last required text and the actual voice interface', () => {
  const part = { stage: 'body', status: 'returned', at: 250, complete: false };
  const steps = [
    part,
    { stage: 'send', status: 'started', at: 700 },
    { stage: 'send', status: 'receipt', at: 900 },
    { stage: 'delivery', status: 'sent', at: 905 },
    { ...part, at: 1450, complete: true },
    { stage: 'body', status: 'confirmed', at: 4000, ms: 3800 },
  ];
  assert.deepEqual(turnReport({ status: 'sent', ms: 4000, steps }).times,
    { text: 1450, voice: 900, callbackGap: 2550 });
  assert.equal(turnReport({ status: 'waiting_body', steps: steps.slice(0, -1) }).times.text, 1450);
  for (const status of ['unconfirmed', 'rejected', 'failed', 'unknown']) {
    const incomplete = [part, { stage: 'body', status, at: 500 }, { stage: 'send', status: 'unknown', at: 600 }];
    assert.deepEqual(turnReport({ status, steps: incomplete }).times,
      { text: undefined, voice: undefined, callbackGap: undefined });
  }
  const missing = [
    { stage: 'body', status: 'returned', at: 900, parts: 1, required: 1 },
    { stage: 'body', status: 'confirmed', at: 960 },
  ];
  assert.deepEqual(turnReport({ steps: missing }).times,
    { text: undefined, voice: undefined, callbackGap: undefined });
});

test('filtered response statistics count actual returns, including zero, once per channel', () => {
  const reports = Array.from({ length: 20 }, (_, i) => turnReport({
    steps: [{ stage: 'body', status: 'returned', complete: true, at: 19 - i }],
  }));
  for (const [i, status] of ['accepted', 'receipt', 'returned'].entries()) {
    reports.push(turnReport({ steps: [{ stage: 'send', status, at: i + 1 }] }));
  }
  assert.deepEqual(responseStats(reports, 'text'), { count: 20, median: 10, p95: 18 });
  assert.deepEqual(responseStats(reports, 'voice'), { count: 3, median: 2, p95: 3 });
  assert.deepEqual(responseStats(reports.slice(0, 20), 'voice'), { count: 0 });
  assert.deepEqual(responseStats([], 'text'), { count: 0 });
});

test('quote evidence is independent of this turn producing voice or text', () => {
  const matched = { stage: 'quote', status: 'matched' };
  for (const status of ['sent', 'no_tool']) {
    const report = step => turnReport({ status, steps: [step] });
    assert.equal(report({ ...matched, source_turn: 6 }).reference, '引用了第 6 轮语音');
    assert.equal(report(matched).reference, '已匹配引用语音');
    assert.equal(report({ ...matched, status: 'unknown' }).reference, '');
    assert.equal(report({ ...matched, source_turn: '<img>' }).reference, '已匹配引用语音');
  }
});

test('skip, attention, failed delivery and in-flight reports are distinct', () => {
  for (const [group, statuses] of Object.entries({
    skipped: ['disabled', 'cooldown', 'probability', 'changed'],
    text: ['no_tool', 'no_tag'],
    attention: ['incomplete', 'unsupported_platform', 'unmatched', 'blocked', 'cancelled', 'unknown',
      'short', 'unfinished', 'unconfirmed', 'no_hook', 'incomplete_turn',
      'streaming_order', 'conflicting_voice', 'future-status', 'constructor'],
    error: ['send', 'synthesis', 'busy', 'expired', 'invalid_rule', 'body_expired'],
    progress: ['pending', 'waiting_body'],
    returned: ['sent'],
  })) {
    for (const status of statuses)
      assert.equal(turnReport({ status, steps: [] }).group, group, status);
  }
  assert.match(turnReport({ status: 'unknown', steps: [] }).hint, /没有重发/);
  const textFailure = turnReport({ status: 'sent', steps: [{ stage: 'body', status: 'rejected' }] });
  assert.equal(textFailure.group, 'attention');
  assert.match(textFailure.reason, /语音接口已返回，文字发送有异常/);
  const pending = turnReport({ status: 'waiting_body', steps: [
    { stage: 'body', status: 'confirmed' }, { stage: 'send', status: 'started' },
  ] });
  assert.match(pending.reason, /等待语音发送接口/);
});

test('a missing submission has no inferred score and only eligible turns expect a script', () => {
  for (const status of ['no_tool', 'no_tag']) {
    const steps = [{ stage: 'decision', threshold: 3 }, { stage: 'skip', status }];
    const plain = turnReport({ status, steps });
    assert.equal(plain.group, 'text');
    assert.equal(plain.reason, status === 'no_tool' ? '未调用语音工具，无评分' : '未提供有效语音标签，无评分');
    assert.doesNotMatch(plain.reason, /未达到|低于|失败/);
    assert.equal(plain.hint, '');
    const missing = turnReport({ status, steps: [{ ...steps[0], status: 'eligible' }, steps[1]] });
    assert.equal(missing.group, 'text');
    assert.match(missing.hint, /要求提交台词/);
    for (const probability of [0, 37, 100]) {
      const random = turnReport({ status, steps: [{ stage: 'decision', status: 'eligible', probability }, steps[1]] });
      assert.doesNotMatch(random.reason, /评分|抽中|收到台词/);
      assert.match(random.hint, /要求提交台词/);
    }
    for (const result of ['failed', 'unknown', 'rejected', 'unconfirmed']) {
      const broken = turnReport({ status, steps: [...steps, { stage: 'body', status: result }] });
      assert.equal(broken.group, 'attention');
      assert.match(broken.reason, /文字发送有异常/);
    }
  }
});

test('parallel text events do not obscure synthesis progress and missing receipt details', () => {
  const steps = [{ stage: 'synthesis', status: 'started' }, { stage: 'body', status: 'confirmed' }];
  assert.match(turnReport({ status: 'pending', steps }).reason, /正在合成/);
  steps.push({ stage: 'synthesis', status: 'ready' });
  assert.match(turnReport({ status: 'waiting_body', steps: steps.filter(s => s.stage !== 'body') }).reason, /正文/);
  steps.push({ stage: 'send', status: 'returned', detail: '接口未提供编号' });
  const delivered = turnReport({ status: 'sent', steps });
  assert.equal(delivered.group, 'returned');
  assert.match(delivered.reason, /未取得/);
  assert.equal(delivered.hint, '接口未提供编号');
});

test('do not confuse missing model evidence with an ordinary skip', () => {
  const score = (score, threshold) => turnReport({
    status: 'score', tier: '日常',
    steps: [{ stage: 'decision', threshold }, { stage: 'mode', score }],
  });
  assert.match(score(2, 3).reason, /2 分.*未达到「日常」.*3 分.*未请求合成/);
  assert.equal(score(2, 3).group, 'skipped');
  assert.equal(score(2, null).group, 'attention');
  assert.equal(score(null, 3).group, 'attention');
  assert.match(score(null, 3).reason, /有效评分/);
  assert.doesNotMatch(score(null, 3).reason, /未达到/);
  const afterQuery = turnReport({ status: 'score', steps: [
    { stage: 'decision', threshold: 3 }, { stage: 'mode', status: 'unfinished' },
    { stage: 'mode', status: 'tool', score: 2 },
  ] });
  assert.equal(afterQuery.group, 'skipped');
  assert.match(afterQuery.reason, /2 分.*3 分/);
});

test('probability misses follow a script submission even at 0%', () => {
  const skipped = (probability, draw) => turnReport({ status: 'probability', steps: [
    { stage: 'decision', status: 'eligible', probability },
    { stage: 'mode', status: 'tool' },
    { stage: 'probability', status: 'missed', draw },
    { stage: 'skip', status: 'probability' },
  ] });
  assert.match(skipped(0, null).reason, /已收到台词.*0%.*只发文字/);
  assert.match(skipped(37, 0.7).reason, /已收到台词.*37%.*未抽中/);
  assert.equal(skipped(37, 0.7).group, 'skipped');
});

test('reasons use the turn evidence where a measurement is unavailable', () => {
  assert.doesNotMatch(turnReport({ status: 'probability', steps: [] }).reason, /收到台词|%/);
  assert.doesNotMatch(turnReport({ status: 'long', steps: [] }).reason, /undefined|NaN|\d/);
  const synthesis = turnReport({ status: 'synthesis', steps: [
    { stage: 'request', status: 'failed', http: 503 },
    { stage: 'delivery', status: 'synthesis', detail: '鉴权失败或权限不足，请检查密钥。' },
  ] });
  assert.match(synthesis.hint, /鉴权失败/);
});
