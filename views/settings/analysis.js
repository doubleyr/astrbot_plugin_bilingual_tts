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
  if (longest / sampleRate >= 1.5 || quiet > length * 0.45) tips.push('静音较多，建议剪掉长停顿');
  if (protocol === 'minimax' && (duration < 10 || duration > 300))
    tips.push('MiniMax 需要 10 秒至 5 分钟录音');
  if (protocol === 'openai' && duration > 60) tips.push('OpenAI 录音需在 60 秒内');
  if (protocol === 'fish_audio' && (duration < 10 || duration > 30)) tips.push('Fish 建议 10 至 30 秒');
  return (
    duration.toFixed(1) +
    ' 秒 · ' +
    numberOfChannels +
    ' 声道 · 低音量片段约 ' +
    Math.round((100 * quiet) / length) +
    '%。' +
    (tips.length ? tips.join('。') + '。' : '未发现明显音量或停顿问题。') +
    '仅在浏览器分析，请试听确认人声。'
  );
}

export { describeClip };
