import assert from 'node:assert/strict';
import test from 'node:test';
import { phaseSpans, scoreStats, turnFlow } from '../views/settings/turn-visuals.js';
import { turnReport } from '../views/settings/turn-report.js';

const decision = { stage: 'decision', status: 'eligible', threshold: 3, probability: null };
const mode = (score, status = 'tool') => ({ stage: 'mode', status, score });
const skip = status => ({ stage: 'skip', status });
const turn = (status, ...steps) => ({ status, steps: [decision, ...steps] });
const ready = { stage: 'synthesis', status: 'ready' };
const states = row => turnFlow(row).map(node => node.state);

test('one score per eligible smart submission, including low scores and later delivery failures', () => {
  const query = { stage: 'mode', status: 'unfinished' };
  const rows = [
    turn('score', mode(1), skip('score')),
    turn('score', query, mode(2), skip('score')),
    turn('synthesis', mode(3, 'simple'), { stage: 'synthesis', status: 'failed' }),
    turn('sent', mode(4)), turn('sent', mode(5)), turn('long', mode(5), skip('long')),
    turn('no_tool', skip('no_tool')), turn('no_tag', skip('no_tag')),
    turn('score', mode(null, 'simple'), skip('score')),
    turn('pending'), turn('unfinished', query), turn('incomplete_turn'),
    turn('short', mode(4), skip('short')),
    { status: 'sent', tier: '日常', steps: [mode(5)] },
    { status: 'disabled', steps: [{ ...decision, status: 'disabled' }, mode(1)] },
    { status: 'no_tag', steps: [{ ...decision, threshold: null, probability: 0 }, skip('no_tag')] },
  ];
  assert.deepEqual(scoreStats(rows), { counts: [1, 1, 1, 1, 2], missing: 2, invalid: 1 });
  assert.deepEqual(scoreStats([]), { counts: [0, 0, 0, 0, 0], missing: 0, invalid: 0 });
  for (const value of [0, 6, 2.5, '3', false, null]) {
    const invalid = turn('score', mode(value), skip('score'));
    assert.equal(turnReport(invalid).group, 'attention');
    assert.equal(scoreStats([invalid]).invalid, 1);
    assert.match(turnFlow(invalid)[2].value, /无有效评分/);
  }
});

test('flow separates an absent submission from a legitimate low score without reading private content', () => {
  const low = turn('score', mode(2, 'simple'), skip('score'));
  Object.defineProperty(low, 'content', { get() { throw Error('private'); } });
  const nodes = turnFlow(low);
  assert.deepEqual(nodes.map(n => n.label), ['方案检查', '模型提交', '发声判断', '语音合成', '语音发送']);
  assert.deepEqual(states(low), ['ok', 'ok', 'skip', 'idle', 'idle']);
  assert.match(nodes[2].value, /2 分.*低于.*3 分/);
  assert.deepEqual(states(turn('waiting_body', mode(3), ready)), ['ok', 'ok', 'ok', 'ok', 'pending']);
  for (const status of ['no_tag', 'no_tool', 'conflicting_voice', 'unfinished']) {
    assert.deepEqual(states(turn(status, skip(status))), ['ok', 'warn', 'idle', 'idle', 'idle']);
  }
  assert.deepEqual(states({ status: 'disabled', steps: [{ ...decision, status: 'disabled' }] }),
    ['skip', 'idle', 'idle', 'idle', 'idle']);
  assert.equal(turnFlow({ status: 'sent', steps: [] })[3].value, '无记录');
  const late = turnFlow(turn('pending', { stage: 'send', status: 'started' }));
  assert.deepEqual(late.slice(1).map(n => n.value), ['无记录', '无记录', '无记录', '发送中']);
  assert.equal(turnFlow(turn('pending'))[1].state, 'pending');
});

test('probability is shown only when the decision ran, even at zero or 100 percent', () => {
  for (const [probability, status, pattern] of [
    [0, 'missed', /0%.*跳过/], [37, 'missed', /37%.*未抽中/],
    [37, 'selected', /37%.*抽中/], [100, 'selected', /100%.*通过/],
  ]) {
    const check = { ...decision, threshold: null, probability };
    const row = { status: 'pending', steps: [check, mode(null)] };
    assert.equal(turnFlow(row)[2].state, 'idle');
    row.steps.push({ stage: 'probability', status });
    assert.match(turnFlow(row)[2].value, pattern);
    const partial = turnFlow({ ...row, steps: [check, row.steps[2]] });
    assert.equal(partial[1].value, '无记录');
    assert.match(partial[2].value, pattern);
    assert.deepEqual(scoreStats([row]), scoreStats([]));
    assert.equal(turnFlow({ status: 'no_tool', steps: [check, skip('no_tool')] })[2].state, 'idle');
  }
});

test('queue, synthesis, callback and sending are separate, even after a preliminary query', () => {
  for (const [status, pattern] of [['busy', /已满/], ['expired', /排队超时/]]) {
    assert.match(turnFlow(turn(status, mode(4), { stage: 'queue', status }))[3].value, pattern);
  }
  const started = { stage: 'synthesis', status: 'started' };
  const clean = { stage: 'clean', status: 'unchanged' };
  assert.equal(turnFlow(turn('pending', mode(4), clean))[3].value, '等待合成');
  assert.equal(turnFlow(turn('pending', mode(4), clean, ready))[4].value, '等待发送');
  assert.equal(turnFlow(turn('short', mode(4), clean, skip('short')))[3].value, '无可读内容');
  assert.equal(turnFlow(turn('unfinished', mode(null, 'unfinished'), mode(4), started))[3].state, 'pending');
  assert.equal(turnFlow(turn('incomplete_turn', mode(4), started))[3].state, 'warn');
  assert.equal(turnFlow(turn('synthesis', mode(4), { stage: 'synthesis', status: 'failed' }))[3].state, 'error');
  assert.deepEqual(states(turn('blocked', mode(4), skip('blocked'))), ['ok', 'ok', 'warn', 'idle', 'idle']);
  assert.deepEqual(states(turn('blocked', mode(4), ready, { stage: 'delivery', status: 'blocked' })),
    ['ok', 'ok', 'ok', 'ok', 'warn']);
  assert.deepEqual(states(turn('blocked', mode(4), { stage: 'delivery', status: 'blocked' })),
    ['ok', 'ok', 'ok', 'warn', 'idle']);
  const lost = turn('synthesis', mode(4), ready,
    { stage: 'delivery', status: 'synthesis', detail: '临时音频已失效' });
  assert.deepEqual(turnFlow(lost).slice(-2).map(n => n.value), ['已合成', '临时音频已失效']);
  assert.match(turnFlow(turn('no_hook', mode(4), ready))[4].value, /未见正文回调/);
  for (const [status, result, expected] of [
    ['started', 'pending', '发送中'], ['unknown', 'unknown', '发送结果未知'], ['send', 'send', '发送异常'],
    ['receipt', 'sent', '已取得消息编号'], ['accepted', 'sent', '接口已受理'], ['returned', 'sent', '接口已返回'],
  ]) {
    assert.equal(turnFlow(turn(result, mode(4), ready, { stage: 'send', status }))[4].value, expected);
  }
});

test('measured phases retain overlaps, repeated calls and zero durations on the shared clock', () => {
  const row = { status: 'sent', steps: [
    { ...decision, at: 0, ms: 0 },
    { stage: 'model', status: 'returned', at: 100, ms: 90 },
    { stage: 'model', status: 'returned', at: 200, ms: 40 },
    { stage: 'clean', status: 'unchanged', at: 202, ms: 1 },
    { stage: 'queue', status: 'ready', at: 210, ms: 8 },
    { stage: 'body', status: 'returned', at: 250, ms: 40, complete: false },
    { stage: 'body', status: 'returned', at: 400, ms: 50, complete: true },
    { stage: 'request', status: 'returned', at: 780, ms: 500 },
    { ...ready, at: 800, ms: 580 },
    { stage: 'send', status: 'accepted', at: 860, ms: 60 },
    { stage: 'delivery', status: 'sent', at: 860, ms: 658 },
    { stage: 'body', status: 'confirmed', at: 900, ms: 690 },
  ] };
  assert.deepEqual(phaseSpans(row), [
    ['decision', '方案检查', 0, 0], ['model', '等待模型', 10, 100], ['model', '等待模型', 160, 200],
    ['clean', '处理台词', 201, 202], ['queue', '语音排队', 202, 210], ['body', '文字发送', 210, 250],
    ['synthesis', '语音合成', 220, 800], ['body', '文字发送', 350, 400],
    ['callback', '正文回调间隔', 400, 900], ['send', '语音发送', 800, 860],
  ].map(([stage, label, start, end]) => ({ stage, label, start, end, ms: end - start })));
});

test('incomplete or unmeasured events do not produce durations or callback gaps', () => {
  const body = { stage: 'body', status: 'returned', at: 50 };
  const callback = { stage: 'body', status: 'confirmed', at: 50, ms: 45 };
  assert.deepEqual(phaseSpans(turn('pending', body, callback,
    { stage: 'model', ms: 30 }, { stage: 'send', at: 10, ms: -1 },
    { stage: 'synthesis', status: 'started', at: 100 })), []);
  assert.deepEqual(phaseSpans(turn('pending', { ...body, complete: true }, callback)),
    [{ stage: 'callback', label: '正文回调间隔', start: 50, end: 50, ms: 0 }]);
  assert.deepEqual(phaseSpans(turn('pending', { ...decision, at: 1, ms: 2 }), {}),
    [{ stage: 'decision', label: '方案检查', start: 0, end: 1, ms: 2 }]);
});
