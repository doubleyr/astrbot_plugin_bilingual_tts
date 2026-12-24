// Keys are the same emotion IDs used by the voice editor and chat tool.
const lines = {
  中文: {
    calm: '今天很安静，我们慢慢走吧。', happy: '好开心啊！', sad: '我还是有点想你。',
    angry: '你怎么又骗我！', surprised: '咦？你怎么来了？', fearful: '刚才是什么声音？我有点害怕。',
    disgusted: '这味道也太难闻了。', excited: '太棒了！我们赢了！', worried: '这么晚了，你到家了吗？', disappointed: '唉，还是没赶上。'
  },
  日语: {
    calm: '今日は静かだね。ゆっくり歩こう。', happy: 'すごく嬉しい！', sad: 'やっぱり、ちょっと寂しいな。',
    angry: 'また嘘をついたの！', surprised: 'えっ、どうしてここにいるの？', fearful: '今の音、何？ちょっと怖いよ。',
    disgusted: 'うわ、ひどいにおい。', excited: 'やった！私たちの勝ちだ！', worried: 'もう遅いけど、無事に帰れた？', disappointed: 'ああ、間に合わなかった。'
  },
  英语: {
    calm: 'It’s quiet today. Let’s take our time.', happy: 'I’m so happy!', sad: 'I still miss you.',
    angry: 'You lied to me again!', surprised: 'Oh! What are you doing here?', fearful: 'What was that noise? I’m scared.',
    disgusted: 'Ugh, that smells awful.', excited: 'We did it! We won!', worried: 'It’s late. Did you get home safely?', disappointed: 'Oh, we just missed it.'
  },
  韩语: {
    calm: '오늘은 조용하네. 천천히 걷자.', happy: '정말 기뻐!', sad: '아직도 네가 보고 싶어.',
    angry: '또 거짓말한 거야!', surprised: '어? 네가 여긴 웬일이야?', fearful: '방금 무슨 소리야? 좀 무서워.',
    disgusted: '으, 냄새가 너무 심해.', excited: '와! 우리가 이겼어!', worried: '시간이 늦었는데 집에 잘 도착했어?', disappointed: '아, 결국 늦었네.'
  },
  粤语: {
    calm: '今日好靜，我哋慢慢行啦。', happy: '我好開心呀！', sad: '我仲係好掛住你。',
    angry: '你又呃我！', surprised: '咦？你點解喺度嘅？', fearful: '頭先咩聲嚟㗎？我有啲驚。',
    disgusted: '嘩，陣味真係好難頂。', excited: '太好啦！我哋贏咗呀！', worried: '咁夜喇，你返到屋企未呀？', disappointed: '唉，始終都趕唔切。'
  },
};

export function exampleLine(samples, language, emotion) {
  return (lines[language] || lines.中文)[emotion] || samples[language] || samples.中文;
}
