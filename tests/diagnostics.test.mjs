import assert from 'node:assert/strict';
import test from 'node:test';
import { turnReport } from '../views/settings/turn-report.js';

test('skip, attention, failed delivery and in-flight reports are distinct', () => {
  for (const [group, statuses] of Object.entries({
    skipped: ['disabled', 'cooldown', 'text_required', 'probability', 'changed'],
    attention: ['incomplete', 'unsupported_platform', 'unmatched', 'blocked', 'cancelled', 'unknown',
      'short', 'no_tool', 'no_tag', 'unfinished', 'unconfirmed', 'no_hook', 'incomplete_turn',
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
