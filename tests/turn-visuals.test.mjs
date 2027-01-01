import assert from 'node:assert/strict';
import test from 'node:test';
import { phaseSpans, probabilityStats, scoreStats, turnFlow } from '../views/settings/turn-visuals.js';
import { turnReport } from '../views/settings/turn-report.js';

const decision = { stage: 'decision', status: 'eligible', threshold: 3, probability: null };
const mode = (score, status = 'tool') => ({ stage: 'mode', status, score });
const skip = status => ({ stage: 'skip', status });
const turn = (status, ...steps) => ({ status, steps: [decision, ...steps] });
const ready = { stage: 'synthesis', status: 'ready' };
const flow = row => turnFlow(turnReport(row));
const states = row => flow(row).map(node => node.state);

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
    { status: 'sent', tier: '日常', steps: [mode(5)] },
    { status: 'disabled', steps: [{ ...decision, status: 'disabled' }, mode(1)] },
    { status: 'no_tag', steps: [{ ...decision, threshold: null, probability: 0 }, skip('no_tag')] },
  ];
  assert.deepEqual(scoreStats(rows.map(turnReport)), { counts: [1, 1, 1, 1, 2], passed: 4, failed: 2, missing: 2, invalid: 1 });
  assert.deepEqual(scoreStats([]), { counts: [0, 0, 0, 0, 0], passed: 0, failed: 0, missing: 0, invalid: 0 });
  for (const value of [0, 6, 2.5, '3', false, null]) {
    const invalid = turn('score', mode(value), skip('score'));
    const report = turnReport(invalid);
    assert.equal(report.rating, null);
    assert.equal(report.group, 'attention');
    assert.equal(scoreStats([report]).invalid, 1);
    assert.match(turnFlow(report)[2].value, /无有效评分/);
  }
});

test('score totals and drill-down use each turn’s own threshold and last submission', () => {
  const rows = [
    { status: 'score', steps: [{ ...decision, threshold: 4 }, mode(3), skip('score')] },
    turn('synthesis', mode(1, 'unfinished'), mode(3), { stage: 'synthesis', status: 'failed' }),
    { status: 'sent', steps: [{ ...decision, threshold: 1 }, mode(3, 'simple')] },
    turn('blocked', mode(5), { stage: 'delivery', status: 'blocked' }),
  ];
  assert.deepEqual(rows.map(row => turnReport(row).rating), [
    { score: 3, met: false }, { score: 3, met: true }, { score: 3, met: true }, { score: 5, met: true },
  ]);
  assert.deepEqual(scoreStats(rows.map(turnReport)), { counts: [0, 0, 3, 0, 1], passed: 3, failed: 1, missing: 0, invalid: 0 });
  for (const row of [
    ...[0, 6, 2.5, '3', null].map(threshold => ({ status: 'sent', steps: [{ ...decision, threshold }, mode(5)] })),
    { status: 'sent', steps: [{ ...decision, probability: 0 }, mode(5)] },
    turn('blocked', mode(4), skip('blocked')), turn('unsupported_platform', mode(4), skip('unsupported_platform')),
    turn('unfinished', mode(4, 'unfinished')),
  ]) {
    assert.equal(turnReport(row).rating, null);
    assert.deepEqual(scoreStats([turnReport(row)]), scoreStats([]));
  }
  assert.equal(turnReport(turn('no_tool', skip('no_tool'))).rating, null);
});

test('only a later submission resumes an unfinished turn, until a final outcome is recorded', () => {
  const query = mode(null, 'unfinished'), started = { stage: 'synthesis', status: 'started' };
  const steps = [query, mode(4), { stage: 'clean', status: 'unchanged' }, started];
  const resumed = turn('unfinished', ...steps, { stage: 'body', status: 'confirmed' });
  const report = turnReport(resumed);
  assert.equal(report.group, 'progress');
  assert.match(report.reason, /正在合成/);
  assert.equal(flow(resumed)[3].value, '合成中');
  assert.equal(resumed.status, 'unfinished');
  for (const row of [turn('unfinished', query), turn('unfinished', query, query),
    turn('unfinished', skip('unfinished'))]) {
    assert.equal(turnReport(row).group, 'attention');
    assert.equal(flow(row)[1].value, '提交未完成');
  }
  assert.equal(turnReport(turn('score', query, mode(2), skip('score'))).group, 'skipped');
  assert.equal(turnReport(turn('synthesis', ...steps, { stage: 'synthesis', status: 'failed' })).group, 'error');
  assert.equal(turnReport(turn('sent', ...steps, ready, { stage: 'send', status: 'receipt' })).group, 'returned');
});

test('a blank script is missing even with a score, while a cleaned-away script keeps its score', () => {
  const blank = turn('short', mode(4), skip('short'));
  const cleaned = turn('short', mode(4), { stage: 'clean', status: 'changed', after: 0 }, skip('short'));
  const random = { ...decision, threshold: null, probability: 50 };
  assert.equal(flow(blank)[1].value, '台词为空');
  assert.equal(flow(cleaned)[3].value, '无可读内容');
  assert.equal(turnReport(blank).group, 'text');
  assert.equal(turnReport(cleaned).group, 'attention');
  assert.match(turnReport(cleaned).hint, /文本处理/);
  const unchanged = turn('short', mode(4), { stage: 'clean', status: 'unchanged' }, skip('short'));
  assert.equal(turnReport(unchanged).hint, '');
  const rows = [blank, turn('short', mode(null), skip('short')), cleaned,
    { ...blank, steps: [random, mode(null), skip('short')] }];
  assert.equal(turnReport(blank).rating, null);
  assert.deepEqual(turnReport(cleaned).rating, { score: 4, met: true });
  assert.deepEqual(scoreStats(rows.map(turnReport)), { counts: [0, 0, 0, 1, 0], passed: 1, failed: 0, missing: 2, invalid: 0 });
});

test('flow separates an absent submission from a legitimate low score without reading private content', () => {
  const low = turn('score', mode(2, 'simple'), skip('score'));
  Object.defineProperty(low, 'content', { get() { throw Error('private'); } });
  const nodes = flow(low);
  assert.deepEqual(nodes.map(n => n.label), ['方案检查', '模型提交', '发声判断', '语音合成', '语音发送']);
  assert.deepEqual(states(low), ['ok', 'ok', 'skip', 'idle', 'idle']);
  assert.match(nodes[2].value, /2 分.*低于.*3 分/);
  assert.deepEqual(states(turn('waiting_body', mode(3), ready)), ['ok', 'ok', 'ok', 'ok', 'pending']);
  for (const status of ['no_tag', 'no_tool', 'conflicting_voice', 'unfinished']) {
    assert.deepEqual(states(turn(status, skip(status))), ['ok', 'warn', 'idle', 'idle', 'idle']);
  }
  assert.deepEqual(states({ status: 'disabled', steps: [{ ...decision, status: 'disabled' }] }),
    ['skip', 'idle', 'idle', 'idle', 'idle']);
  assert.equal(flow({ status: 'sent', steps: [] })[3].value, '无记录');
  const late = flow(turn('pending', { stage: 'send', status: 'started' }));
  assert.deepEqual(late.slice(1).map(n => n.value), ['无记录', '无记录', '无记录', '发送中']);
  assert.equal(flow(turn('pending'))[1].state, 'pending');
});

test('probability is shown only when the decision ran, even at zero or 100 percent', () => {
  for (const [probability, status, pattern] of [
    [0, 'missed', /0%.*跳过/], [37, 'missed', /37%.*未抽中/],
    [37, 'selected', /37%.*抽中/], [100, 'selected', /100%.*通过/],
  ]) {
    const check = { ...decision, threshold: null, probability };
    const row = { status: 'pending', steps: [check, mode(null)] };
    assert.equal(flow(row)[2].state, 'idle');
    row.steps.push({ stage: 'probability', status });
    assert.match(flow(row)[2].value, pattern);
    const partial = flow({ ...row, steps: [check, row.steps[2]] });
    assert.equal(partial[1].value, '无记录');
    assert.match(partial[2].value, pattern);
    assert.deepEqual(scoreStats([turnReport(row)]), scoreStats([]));
    assert.equal(flow({ status: 'no_tool', steps: [check, skip('no_tool')] })[2].state, 'idle');
  }
});

const draw = status => ({ stage: 'probability', status });
const chance = (probability, status, ...steps) => ({
  status, steps: [{ ...decision, threshold: null, probability }, ...steps],
});

test('probability groups count actual decisions separately from missing and undecided turns', () => {
  const rows = [
    chance(100, 'send', mode(null), draw('selected'), { stage: 'send', status: 'send' }),
    chance(0, 'probability', mode(null), draw('missed'), skip('probability')),
    chance(37, 'synthesis', mode(null), draw('selected'), { stage: 'synthesis', status: 'failed' }),
    chance(37, 'short', mode(null), draw('selected'), { stage: 'clean', status: 'changed' }, skip('short')),
    chance(37, 'probability', mode(null, 'simple'), draw('missed'), skip('probability')),
    chance(37, 'short', mode(null), skip('short')),
    chance(37, 'blocked', mode(null), skip('blocked')),
    chance(9, 'no_tag', skip('no_tag')), chance(9, 'no_tool', skip('no_tool')),
    chance(50, 'pending'), chance(50, 'unfinished', mode(null, 'unfinished')),
  ];
  Object.defineProperty(rows[0], 'content', { get() { throw Error('private'); } });
  assert.deepEqual(rows.map(row => turnReport(row).chance.outcome), [
    'selected', 'missed', 'selected', 'selected', 'missed', 'missing', 'other',
    'missing', 'missing', 'other', 'other',
  ]);
  assert.deepEqual(scoreStats(rows.map(turnReport)), scoreStats([]));
  assert.deepEqual(probabilityStats([...rows, turn('sent', mode(4)), turn('no_tool', skip('no_tool'))].map(turnReport)), {
    total: 11, selected: 3, missed: 2, missing: 3, other: 3,
    groups: [
      { value: 0, total: 1, selected: 0, missed: 1, missing: 0, other: 0 },
      { value: 9, total: 2, selected: 0, missed: 0, missing: 2, other: 0 },
      { value: 37, total: 5, selected: 2, missed: 1, missing: 1, other: 1 },
      { value: 50, total: 2, selected: 0, missed: 0, missing: 0, other: 2 },
      { value: 100, total: 1, selected: 1, missed: 0, missing: 0, other: 0 },
    ],
  });
});

test('probability needs an eligible recorded percentage and a single explicit draw to count participation', () => {
  const empty = { total: 0, selected: 0, missed: 0, missing: 0, other: 0, groups: [] };
  assert.deepEqual(probabilityStats([]), empty);
  for (const row of [
    ...[-1, 101, 2.5, '30', null, false, NaN, Infinity, undefined].map(value => chance(value, 'sent', draw('selected'))),
    { status: 'disabled', steps: [{ ...decision, status: 'disabled', probability: 50 }, draw('selected')] },
    { status: 'sent', steps: [mode(null), draw('selected')] },
  ]) {
    assert.equal(turnReport(row).chance, null);
    assert.deepEqual(probabilityStats([turnReport(row)]), empty);
  }
  assert.deepEqual(turnReport(chance(0, 'probability', skip('probability'))).chance, { value: 0, outcome: 'other' });
  assert.deepEqual(turnReport(chance(100, 'sent', mode(null))).chance, { value: 100, outcome: 'other' });
  assert.deepEqual(turnReport(chance(50, 'pending', draw('unknown'))).chance, { value: 50, outcome: 'other' });
  const duplicate = chance(50, 'pending', draw('unknown'), draw('selected'), draw('selected'), draw('missed'));
  assert.deepEqual(turnReport(duplicate).chance, { value: 50, outcome: 'selected' });
  assert.equal(probabilityStats([turnReport(duplicate)]).total, 1);
  assert.match(flow(duplicate)[2].value, /50%.*抽中/);
});

test('queue, synthesis, callback and sending are separate, even after a preliminary query', () => {
  for (const [status, pattern] of [['busy', /已满/], ['expired', /排队超时/]]) {
    assert.match(flow(turn(status, mode(4), { stage: 'queue', status }))[3].value, pattern);
  }
  const started = { stage: 'synthesis', status: 'started' };
  const clean = { stage: 'clean', status: 'unchanged' };
  assert.equal(flow(turn('pending', mode(4), clean))[3].value, '等待合成');
  assert.equal(flow(turn('pending', mode(4), clean, ready))[4].value, '等待发送');
  assert.equal(flow(turn('short', mode(4), clean, skip('short')))[3].value, '无可读内容');
  assert.equal(flow(turn('unfinished', mode(null, 'unfinished'), mode(4), started))[3].state, 'pending');
  assert.equal(flow(turn('incomplete_turn', mode(4), started))[3].state, 'warn');
  assert.equal(flow(turn('synthesis', mode(4), { stage: 'synthesis', status: 'failed' }))[3].state, 'error');
  assert.deepEqual(states(turn('blocked', mode(4), skip('blocked'))), ['ok', 'ok', 'warn', 'idle', 'idle']);
  assert.deepEqual(states(turn('blocked', mode(4), ready, { stage: 'delivery', status: 'blocked' })),
    ['ok', 'ok', 'ok', 'ok', 'warn']);
  assert.deepEqual(states(turn('blocked', mode(4), { stage: 'delivery', status: 'blocked' })),
    ['ok', 'ok', 'ok', 'warn', 'idle']);
  const lost = turn('synthesis', mode(4), ready,
    { stage: 'delivery', status: 'synthesis', detail: '临时音频已失效' });
  assert.deepEqual(flow(lost).slice(-2).map(n => n.value), ['已合成', '临时音频已失效']);
  assert.match(flow(turn('no_hook', mode(4), ready))[4].value, /未见正文回调/);
  for (const [status, result, expected] of [
    ['started', 'pending', '发送中'], ['unknown', 'unknown', '发送结果未知'], ['send', 'send', '发送异常'],
    ['receipt', 'sent', '已取得消息编号'], ['accepted', 'sent', '接口已受理'], ['returned', 'sent', '接口已返回'],
  ]) {
    assert.equal(flow(turn(result, mode(4), ready, { stage: 'send', status }))[4].value, expected);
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
  assert.deepEqual(phaseSpans(turnReport(row)), [
    ['decision', '方案检查', 0, 0], ['model', '等待模型', 10, 100], ['model', '等待模型', 160, 200],
    ['clean', '处理台词', 201, 202], ['queue', '语音排队', 202, 210], ['body', '文字发送', 210, 250],
    ['synthesis', '语音合成', 220, 800], ['body', '文字发送', 350, 400],
    ['callback', '正文回调间隔', 400, 900], ['send', '语音发送', 800, 860],
  ].map(([stage, label, start, end]) => ({ stage, label, start, end, ms: end - start })));
});

test('incomplete or unmeasured events do not produce durations or callback gaps', () => {
  const body = { stage: 'body', status: 'returned', at: 50 };
  const callback = { stage: 'body', status: 'confirmed', at: 50, ms: 45 };
  assert.deepEqual(phaseSpans(turnReport(turn('pending', body, callback,
    { stage: 'model', ms: 30 }, { stage: 'send', at: 10, ms: -1 },
    { stage: 'synthesis', status: 'started', at: 100 }))), []);
  assert.deepEqual(phaseSpans(turnReport(turn('pending', { ...body, complete: true }, callback))),
    [{ stage: 'callback', label: '正文回调间隔', start: 50, end: 50, ms: 0 }]);
  assert.deepEqual(phaseSpans(turnReport(turn('pending', { ...decision, at: 1, ms: 2 }))),
    [{ stage: 'decision', label: '方案检查', start: 0, end: 1, ms: 2 }]);
});
