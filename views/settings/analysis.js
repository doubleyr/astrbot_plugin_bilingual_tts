// 20 ms windows, all channels. This is a signal check, not voice recognition.
function describeClip(buffer, protocol) {
  const { duration, sampleRate, length, numberOfChannels } = buffer;
  const frames = Math.max(1, Math.round(sampleRate * 0.02));
  const channels = Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i));
  let clipped = 0,
    quiet = 0,
    longest = 0,
    run = 0,
    peak = 0;
  for (let start = 0; start < length; start += frames) {
    const end = Math.min(length, start + frames);
    let power = 0;
    for (const data of channels)
      for (let i = start; i < end; i++) {
        const amp = Math.abs(data[i]);
        peak = Math.max(peak, amp);
        if (amp >= 0.998) clipped++;
        power += amp * amp;
      }
    if (power < 0.0001 * (end - start) * numberOfChannels) {
      quiet += end - start;
      run += end - start;
      longest = Math.max(longest, run);
    } else run = 0;
  }
  const tips = [];
  if (peak < 0.04) tips.push('整体音量很低，请靠近麦克风重录');
  if (clipped > length * numberOfChannels * 0.001) tips.push('可能有爆音，请降低录音音量');
  if (longest / sampleRate >= 1.5 || quiet > length * 0.45) tips.push('无声片段较多，建议剪掉长停顿');
  if (protocol === 'minimax' && (duration < 10 || duration > 300))
    tips.push('MiniMax 需要 10 秒至 5 分钟录音');
  if (protocol === 'openai' && duration > 60) tips.push('OpenAI 录音需在 60 秒内');
  if (protocol === 'fish_audio' && (duration < 10 || duration > 30)) tips.push('Fish 建议 10 至 30 秒');
  if (protocol === 'elevenlabs' && (duration < 10 || duration > 180))
    tips.push('ElevenLabs 建议 10 秒至 3 分钟（超过 3 分钟可能降质）');
  if (protocol === 'dashscope' && (duration < 5 || duration > 60 || sampleRate < 16000))
    tips.push('阿里云百炼建议 10–20 秒（5–60 秒内）且采样率 ≥16 kHz');
  if (protocol === 'stepfun' && (duration < 3 || duration > 10))
    tips.push('阶跃星辰建议 5–10 秒清晰单人录音（2.5 最短 3 秒）');
  if ((protocol === 'gpt_sovits' || protocol === 'cosy') && (duration < 3 || duration > 10))
    tips.push('建议 3–10 秒清晰单人干声');
  return (
    duration.toFixed(1) +
    ' 秒 · ' +
    numberOfChannels +
    ' 声道 · 低音量片段约 ' +
    Math.round((100 * quiet) / length) +
    '%。' +
    (tips.length ? tips.join('。') + '。' : '未发现明显音量或停顿问题。') +
    '仅作音量和停顿检测，人声清晰度请试听确认。'
  );
}

export { describeClip };
