import assert from 'node:assert/strict';
import test from 'node:test';
import { turnReport } from '../views/settings/turn-report.js';

test('skip, attention, failed delivery and in-flight reports are distinct', () => {
  for (const [group, statuses] of Object.entries({
    skipped: ['disabled', 'cooldown', 'text_required', 'probability', 'changed'],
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

test('a plain reply has no inferred score or fault, but explicit delivery failures take priority', () => {
  for (const status of ['no_tool', 'no_tag']) {
    const steps = [{ stage: 'decision', threshold: 3 }, { stage: 'skip', status }];
    const plain = turnReport({ status, steps });
    assert.equal(plain.group, 'text');
    assert.match(plain.reason, /未收到语音台词.*无评分/);
    assert.doesNotMatch(plain.reason, /未达到|低于|失败/);
    assert.equal(plain.hint, '');
    const random = turnReport({ status, steps: [{ stage: 'decision', probability: 100 }] });
    assert.doesNotMatch(random.reason, /评分|抽中/);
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
  assert.match(score(2, 3).reason, /未达到「日常」/);
  assert.equal(score(2, 3).group, 'skipped');
  assert.equal(score(2, null).group, 'attention');
  assert.equal(score(null, 3).group, 'attention');
  assert.match(score(null, 3).reason, /有效评分/);
  assert.doesNotMatch(score(null, 3).reason, /未达到/);
});

test('reasons use the turn evidence even at the 0% boundary and with older records', () => {
  const skipped = probability => turnReport({ status: 'probability', steps: [{ stage: 'decision', probability }] });
  assert.match(skipped(0).reason, /0%.*只发文字/);
  assert.match(skipped(37).reason, /37%.*未抽中/);
  assert.doesNotMatch(skipped(null).reason, /%/);
  assert.doesNotMatch(turnReport({ status: 'long', steps: [] }).reason, /undefined|NaN|\d/);
  const synthesis = turnReport({ status: 'synthesis', steps: [
    { stage: 'request', status: 'failed', http: 503 },
    { stage: 'delivery', status: 'synthesis', detail: '鉴权失败或权限不足，请检查密钥。' },
  ] });
  assert.match(synthesis.hint, /鉴权失败/);
});
