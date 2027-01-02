import {
  VOLCENGINE_1_VOICES,
  VOLCENGINE_2_VOICES,
  VOLCENGINE_V1_VOICES,
} from './presets-volcengine.js';
import { MINIMAX_VOICES } from './presets-minimax.js';
import {
  DASHSCOPE_COSY_V2_VOICES,
  DASHSCOPE_COSY_V3_FLASH_VOICES,
  DASHSCOPE_COSY_V3_PLUS_VOICES,
  qwenVoices,
} from './presets-dashscope.js';
import { STEPFUN_VOICES } from './presets-stepfun.js';
import { CTTS_PRESETS } from './models.js';

const COSYVOICE_MODEL = CTTS_PRESETS.siliconflow.model;
const FISH_SPEECH_SF_MODEL = 'fishaudio/fish-speech-1.5';

// Verified official built-in voices grouped by protocol (and model where voices differ).
// Format: [voiceId, displayName, tag, languageCodes, featured?, searchMeta?, note?]
// Put filter languages in the fourth column, primary first. Use [] for unknown
// languages. 'multi' retains a display label without adding any filter group.

// Representative locales for the six multilingual Edge voices.
// https://speech.microsoft.com/portal/voicegallery
const edgeEnglish = ['en', 'zh', 'zh-HK', 'ja', 'ko', 'fr'];
const edgeKorean = ['ko', 'en', 'zh', 'zh-HK', 'ja', 'fr'];
const EDGE_VOICES = [
  ["zh-CN-XiaoxiaoNeural", "晓晓 · 温暖通用女声（默认）", "新闻播报", ['zh'], 1, "女声 中文(普通话) 通用 新闻播报 配音有声", "默认推荐；官方风格：Warm；类别：News, Novel"],
  ["zh-CN-XiaoyiNeural", "晓伊 · 活泼卡通/有声女声", "配音有声", ['zh'], 1, "女声 中文(普通话) 角色 配音有声", "官方风格：Lively；类别：Cartoon, Novel"],
  ["zh-CN-YunjianNeural", "云健 · 激情体育/有声男声", "配音有声", ['zh'], 1, "男声 中文(普通话) 配音有声 角色", "官方风格：Passion；类别：Sports, Novel"],
  ["zh-CN-YunxiNeural", "云希 · 阳光活泼男声", "配音有声", ['zh'], 1, "男声 中文(普通话) 通用 配音有声", "官方风格：Lively, Sunshine；类别：Novel"],
  ["zh-CN-YunxiaNeural", "云夏 · 可爱少年/卡通男声", "配音有声", ['zh'], 0, "男声 中文(普通话) 角色 配音有声", "官方风格：Cute；类别：Cartoon, Novel"],
  ["zh-CN-YunyangNeural", "云扬 · 专业可靠新闻男声", "新闻播报", ['zh'], 1, "男声 中文(普通话) 新闻播报 通用", "官方风格：Professional, Reliable；类别：News"],
  ["zh-CN-liaoning-XiaobeiNeural", "晓北 · 幽默东北话女声", "方言", ['zh'], 0, "女声 中文(东北官话) 方言 角色", "官方风格：Humorous；Locale `zh-CN-liaoning`"],
  ["zh-CN-shaanxi-XiaoniNeural", "晓妮 · 明亮陕西话女声", "方言", ['zh'], 0, "女声 中文(陕西话) 方言 角色", "官方风格：Bright；Locale `zh-CN-shaanxi`"],
  ["zh-HK-HiuGaaiNeural", "晓佳 · 友善粤语女声", "方言", ['zh', 'yue'], 0, "女声 中文(粤语) 方言 通用", "官方风格：Friendly, Positive"],
  ["zh-HK-HiuMaanNeural", "晓曼 · 友善香港粤语女声", "方言", ['zh', 'yue'], 1, "女声 中文(粤语/香港) 方言 通用", "官方风格：Friendly, Positive"],
  ["zh-HK-WanLungNeural", "云龙 · 友善香港粤语男声", "方言", ['zh', 'yue'], 0, "男声 中文(粤语/香港) 方言 通用", "官方风格：Friendly, Positive"],
  ["zh-TW-HsiaoChenNeural", "晓臻 · 友善台湾女声", "方言", ['zh'], 1, "女声 中文(台湾国语) 方言 通用", "官方风格：Friendly, Positive"],
  ["zh-TW-HsiaoYuNeural", "晓雨 · 友善台湾女声", "方言", ['zh'], 0, "女声 中文(台湾国语) 方言 通用", "官方风格：Friendly, Positive"],
  ["zh-TW-YunJheNeural", "云哲 · 友善台湾男声", "方言", ['zh'], 0, "男声 中文(台湾国语) 方言 通用", "官方风格：Friendly, Positive"],
  ["ja-JP-KeitaNeural", "Keita · 友善积极日语男声", "日语", ['ja'], 1, "男声 日语 通用", "官方风格：Friendly, Positive"],
  ["ja-JP-NanamiNeural", "Nanami · 友善积极日语女声", "日语", ['ja'], 1, "女声 日语 通用", "官方风格：Friendly, Positive"],
  ["ko-KR-HyunsuMultilingualNeural", "Hyunsu · 韩语多语种男声", "韩语", edgeKorean, 1, "男声 韩语/多语种 韩语 多语种 通用", "免费端仅有的 6 个多语种音色之一"],
  ["ko-KR-InJoonNeural", "InJoon · 友善积极韩语男声", "韩语", ['ko'], 0, "男声 韩语 通用", "官方风格：Friendly, Positive"],
  ["ko-KR-SunHiNeural", "SunHi · 友善积极韩语女声", "韩语", ['ko'], 1, "女声 韩语 通用", "官方风格：Friendly, Positive"],
  ["en-US-AnaNeural", "Ana · 可爱童声/卡通女声", "英语", ['en'], 0, "女声 英语(美国) 英语 角色", "官方风格：Cute；Cartoon, Conversation"],
  ["en-US-AndrewMultilingualNeural", "Andrew · 温暖自信多语种男声", "英语", edgeEnglish, 1, "男声 英语(美国)/多语种 英语 多语种 客服教育", "Warm, Confident, Authentic, Honest"],
  ["en-US-AndrewNeural", "Andrew · 温暖自信美式男声", "英语", ['en'], 0, "男声 英语(美国) 英语 客服教育", "Warm, Confident, Authentic, Honest"],
  ["en-US-AriaNeural", "Aria · 积极自信新闻女声", "英语", ['en'], 1, "女声 英语(美国) 英语 新闻播报 配音有声", "Positive, Confident；News, Novel"],
  ["en-US-AvaMultilingualNeural", "Ava · 富有表现力多语种女声", "英语", edgeEnglish, 1, "女声 英语(美国)/多语种 英语 多语种 客服教育", "Expressive, Caring, Pleasant, Friendly"],
  ["en-US-AvaNeural", "Ava · 富有表现力美式女声", "英语", ['en'], 0, "女声 英语(美国) 英语 客服教育", "Expressive, Caring, Pleasant, Friendly"],
  ["en-US-BrianMultilingualNeural", "Brian · 亲切自然多语种男声", "英语", edgeEnglish, 1, "男声 英语(美国)/多语种 英语 多语种 客服教育", "Approachable, Casual, Sincere"],
  ["en-US-BrianNeural", "Brian · 亲切自然美式男声", "英语", ['en'], 0, "男声 英语(美国) 英语 客服教育", "Approachable, Casual, Sincere"],
  ["en-US-ChristopherNeural", "Christopher · 权威可靠男声", "英语", ['en'], 0, "男声 英语(美国) 英语 新闻播报 配音有声", "Reliable, Authority；News, Novel"],
  ["en-US-EmmaMultilingualNeural", "Emma · 明朗对话多语种女声", "英语", edgeEnglish, 1, "女声 英语(美国)/多语种 英语 多语种 客服教育", "Cheerful, Clear, Conversational"],
  ["en-US-EmmaNeural", "Emma · 明朗对话美式女声", "英语", ['en'], 0, "女声 英语(美国) 英语 客服教育", "Cheerful, Clear, Conversational"],
  ["en-US-EricNeural", "Eric · 理性沉稳美式男声", "英语", ['en'], 0, "男声 英语(美国) 英语 新闻播报 配音有声", "Rational；News, Novel"],
  ["en-US-GuyNeural", "Guy · 热情解说美式男声", "英语", ['en'], 1, "男声 英语(美国) 英语 新闻播报 配音有声", "Passion；News, Novel"],
  ["en-US-JennyNeural", "Jenny · 体贴舒适通用女声", "英语", ['en'], 1, "女声 英语(美国) 英语 通用 客服教育", "Friendly, Considerate, Comfort"],
  ["en-US-MichelleNeural", "Michelle · 友善悦耳美式女声", "英语", ['en'], 0, "女声 英语(美国) 英语 新闻播报 配音有声", "Friendly, Pleasant；News, Novel"],
  ["en-US-RogerNeural", "Roger · 活泼生动美式男声", "英语", ['en'], 0, "男声 英语(美国) 英语 新闻播报 配音有声", "Lively；News, Novel"],
  ["en-US-SteffanNeural", "Steffan · 理性播报美式男声", "英语", ['en'], 0, "男声 英语(美国) 英语 新闻播报 配音有声", "Rational；News, Novel"],
  ["en-GB-HollieNeural", "Hollie · 友善积极英式女声", "英语", ['en'], 1, "女声 英语(英国) 英语 通用", "实时列表 `en-GB` 仅此 2 个之一"],
  ["en-GB-OliverNeural", "Oliver · 友善积极英式男声", "英语", ['en'], 1, "男声 英语(英国) 英语 通用", "实时列表 `en-GB` 仅此 2 个之一"],
  ["en-AU-WilliamMultilingualNeural", "William · 澳式英语多语种男声", "英语", edgeEnglish, 0, "男声 英语(澳大利亚)/多语种 英语 多语种 通用", "6 个多语种音色之一"],
];

const AZURE_VOICES = [
  ['zh-CN-XiaoxiaoNeural', '晓晓 · 多情绪女声（默认）', '中文', ['zh'], 1],
  ['zh-CN-YunxiNeural', '云希 · 多情绪男声', '中文', ['zh'], 1],
  ['zh-CN-XiaoyiNeural', '晓伊 · 活泼多风格女声', '中文', ['zh'], 1],
  ['zh-CN-XiaomoNeural', '晓墨 · 角色扮演多风格女声', '中文', ['zh']],
  ['zh-CN-XiaohanNeural', '晓涵 · 温柔多风格女声', '中文', ['zh']],
  ['zh-CN-YunjianNeural', '云健 · 解说旁白男声', '中文', ['zh'], 1],
  ['zh-CN-YunyeNeural', '云野 · 故事多风格男声', '中文', ['zh']],
  ['zh-HK-HiuMaanNeural', '晓曼 · 粤语女声', '粤语', ['zh', 'yue'], 1],
  ['zh-TW-HsiaoChenNeural', '晓臻 · 台湾腔女声', '台湾', ['zh'], 1],
  ['ja-JP-NanamiNeural', 'Nanami · 日语多风格女声', '日语', ['ja'], 1],
  ['ja-JP-KeitaNeural', 'Keita · 日语男声', '日语', ['ja']],
  ['en-US-JennyNeural', 'Jenny · 美式多风格女声', '英语', ['en'], 1],
  ['en-US-AriaNeural', 'Aria · 美式多风格女声', '英语', ['en']],
  ['en-US-GuyNeural', 'Guy · 美式多风格男声', '英语', ['en']],
];

// https://developers.openai.com/api/docs/guides/voice-prompting
const realtimeLanguages = ['en', 'zh', 'ja', 'ko', 'fr'];
const OPENAI_REALTIME_VOICES = [
  ['marin', 'Marin · 官方推荐', '通用', realtimeLanguages, 1],
  ['cedar', 'Cedar · 官方推荐', '通用', realtimeLanguages, 1],
  ['coral', 'Coral', '通用', realtimeLanguages, 1],
  ['alloy', 'Alloy · 直连默认', '通用', realtimeLanguages, 1],
  ['ash', 'Ash', '通用', realtimeLanguages],
  ['ballad', 'Ballad', '通用', realtimeLanguages],
  ['echo', 'Echo', '通用', realtimeLanguages],
  ['sage', 'Sage', '客服教育', realtimeLanguages],
  ['shimmer', 'Shimmer', '通用', realtimeLanguages],
  ['verse', 'Verse', '通用', realtimeLanguages],
].map(([id, name, tag, codes, featured]) => [id, name, tag, codes, featured, '多语种（英语优化）']);

const cosyLanguages = ['zh', 'en', 'ja', 'ko', 'yue'];
const SILICONFLOW_COSY_VOICES = [
  ["FunAudioLLM/CosyVoice2-0.5B:alex", "Alex · 沉稳男声（默认）", "男声", cosyLanguages, 1, "男声 多语种（中/英/日/韩/方言） 通用 多语种", "官方文档示例默认音色（Steady Male Voice）"],
  ["FunAudioLLM/CosyVoice2-0.5B:benjamin", "Benjamin · 低沉男声", "男声", cosyLanguages, 0, "男声 多语种（中/英/日/韩/方言） 通用 多语种", "Deep Male Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:charles", "Charles · 磁性男声", "男声", cosyLanguages, 0, "男声 多语种（中/英/日/韩/方言） 通用 配音有声 多语种", "Magnetic Male Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:david", "David · 欢快男声", "男声", cosyLanguages, 0, "男声 多语种（中/英/日/韩/方言） 通用 多语种", "Cheerful Male Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:anna", "Anna · 沉稳女声", "女声", cosyLanguages, 1, "女声 多语种（中/英/日/韩/方言） 通用 多语种", "Steady Female Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:bella", "Bella · 热情女声", "女声", cosyLanguages, 0, "女声 多语种（中/英/日/韩/方言） 通用 多语种", "Passionate Female Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:claire", "Claire · 温柔女声", "女声", cosyLanguages, 1, "女声 多语种（中/英/日/韩/方言） 通用 多语种", "Gentle Female Voice"],
  ["FunAudioLLM/CosyVoice2-0.5B:diana", "Diana · 欢快女声", "女声", cosyLanguages, 0, "女声 多语种（中/英/日/韩/方言） 通用 多语种", "Cheerful Female Voice"],
];

const deepseekLanguages = ['zh', 'yue', 'en', 'ja', 'ko', 'ms', 'ar', 'id', 'th', 'vi'];
const DEEPSEEK_VOICES = [
  ["stella", "海星 · 默认多语种女声", "多语种", deepseekLanguages, 1, "女声 多语种（自动识别 10 语种） 通用 多语种 方言 英语 日语 韩语", "官方默认音色；支持 HTTP 与 WebSocket 流式；不支持调语速"],
  ["tide", "暗潮 · 多语种男声", "多语种", deepseekLanguages, 1, "男声 多语种（自动识别 10 语种） 通用 多语种 方言 英语 日语 韩语", "支持 HTTP 与 WebSocket 流式；不支持调语速"],
];

// https://ai.google.dev/gemini-api/docs/speech-generation#languages
const geminiLanguages = ['zh', 'en', 'ja', 'ko', 'fr'];
const GEMINI_VOICES = [
  ["Kore", "Kore · 坚定女声（默认）", "通用", geminiLanguages, 1, "女声 多语种（自动检测） 通用 多语种", "风格：Firm；官方示例默认音色"],
  ["Zephyr", "Zephyr · 明亮女声", "通用", geminiLanguages, 1, "女声 多语种（自动检测） 通用 多语种", "风格：Bright"],
  ["Puck", "Puck · 轻快男声", "角色", geminiLanguages, 1, "男声 多语种（自动检测） 通用 角色 多语种", "风格：Upbeat"],
  ["Charon", "Charon · 资讯播报男声", "新闻播报", geminiLanguages, 1, "男声 多语种（自动检测） 新闻播报 客服教育 多语种", "风格：Informative"],
  ["Fenrir", "Fenrir · 兴奋活力男声", "配音有声", geminiLanguages, 1, "男声 多语种（自动检测） 角色 配音有声 多语种", "风格：Excitable"],
  ["Leda", "Leda · 年轻活力女声", "角色", geminiLanguages, 1, "女声 多语种（自动检测） 角色 多语种", "风格：Youthful"],
  ["Aoede", "Aoede · 清爽自然女声", "通用", geminiLanguages, 1, "女声 多语种（自动检测） 通用 多语种", "风格：Breezy"],
  ["Sulafat", "Sulafat · 温暖女声", "客服教育", geminiLanguages, 1, "女声 多语种（自动检测） 通用 客服教育 多语种", "风格：Warm"],
  ["Orus", "Orus · 坚定沉稳男声", "新闻播报", geminiLanguages, 0, "男声 多语种（自动检测） 通用 新闻播报 多语种", "风格：Firm"],
  ["Callirrhoe", "Callirrhoe · 随和自然女声", "客服教育", geminiLanguages, 0, "女声 多语种（自动检测） 通用 客服教育 多语种", "风格：Easy-going"],
  ["Autonoe", "Autonoe · 明亮女声", "通用", geminiLanguages, 0, "女声 多语种（自动检测） 通用 多语种", "风格：Bright"],
  ["Enceladus", "Enceladus · 气声柔和男声", "配音有声", geminiLanguages, 0, "男声 多语种（自动检测） 角色 配音有声 多语种", "风格：Breathy"],
  ["Iapetus", "Iapetus · 清晰男声", "客服教育", geminiLanguages, 0, "男声 多语种（自动检测） 通用 客服教育 多语种", "风格：Clear"],
  ["Umbriel", "Umbriel · 随和男声", "通用", geminiLanguages, 0, "男声 多语种（自动检测） 通用 多语种", "风格：Easy-going"],
  ["Algieba", "Algieba · 顺滑男声", "配音有声", geminiLanguages, 0, "男声 多语种（自动检测） 配音有声 多语种", "风格：Smooth"],
  ["Despina", "Despina · 顺滑柔美女声", "配音有声", geminiLanguages, 0, "女声 多语种（自动检测） 配音有声 多语种", "风格：Smooth"],
  ["Erinome", "Erinome · 清晰女声", "客服教育", geminiLanguages, 0, "女声 多语种（自动检测） 通用 客服教育 多语种", "风格：Clear"],
  ["Algenib", "Algenib · 沙哑质感男声", "配音有声", geminiLanguages, 0, "男声 多语种（自动检测） 角色 配音有声 多语种", "风格：Gravelly"],
  ["Rasalgethi", "Rasalgethi · 资讯解说男声", "新闻播报", geminiLanguages, 0, "男声 多语种（自动检测） 新闻播报 客服教育 多语种", "风格：Informative"],
  ["Laomedeia", "Laomedeia · 轻快积极女声", "角色", geminiLanguages, 0, "女声 多语种（自动检测） 通用 角色 多语种", "风格：Upbeat"],
  ["Achernar", "Achernar · 轻柔女声", "配音有声", geminiLanguages, 0, "女声 多语种（自动检测） 配音有声 多语种", "风格：Soft"],
  ["Alnilam", "Alnilam · 坚定男声", "新闻播报", geminiLanguages, 0, "男声 多语种（自动检测） 通用 新闻播报 多语种", "风格：Firm"],
  ["Schedar", "Schedar · 平稳均衡男声", "新闻播报", geminiLanguages, 0, "男声 多语种（自动检测） 新闻播报 通用 多语种", "风格：Even"],
  ["Gacrux", "Gacrux · 成熟女声", "新闻播报", geminiLanguages, 0, "女声 多语种（自动检测） 新闻播报 配音有声 多语种", "风格：Mature"],
  ["Pulcherrima", "Pulcherrima · 直率积极女声", "客服教育", geminiLanguages, 0, "女声 多语种（自动检测） 客服教育 角色 多语种", "风格：Forward（以 Cloud TTS 官方表 Female 为准）"],
  ["Achird", "Achird · 友好亲切男声", "客服教育", geminiLanguages, 0, "男声 多语种（自动检测） 通用 客服教育 多语种", "风格：Friendly"],
  ["Zubenelgenubi", "Zubenelgenubi · 休闲轻松男声", "角色", geminiLanguages, 0, "男声 多语种（自动检测） 通用 角色 多语种", "风格：Casual"],
  ["Vindemiatrix", "Vindemiatrix · 温柔细腻女声", "配音有声", geminiLanguages, 0, "女声 多语种（自动检测） 配音有声 多语种", "风格：Gentle"],
  ["Sadachbia", "Sadachbia · 生动活泼男声", "配音有声", geminiLanguages, 0, "男声 多语种（自动检测） 角色 配音有声 多语种", "风格：Lively"],
  ["Sadaltager", "Sadaltager · 博学沉稳男声", "新闻播报", geminiLanguages, 0, "男声 多语种（自动检测） 客服教育 新闻播报 多语种", "风格：Knowledgeable"],
];

const gemini38Languages = [...geminiLanguages, 'yue'];
const GEMINI_38_VOICES = GEMINI_VOICES.map(([id, name, tag, , ...details]) =>
  [id, name, tag, gemini38Languages, ...details]);

const MIMO_VOICES = [
  ["mimo_default", "MiMo-默认（集群自适应）", "多语种", ['multi'], 1, "女声 多语种（按集群） 通用 多语种", "国内集群默认 `冰糖`，海外集群默认 `Mia`"],
  ["冰糖", "冰糖 · 中文女声（国内默认）", "通用", ['zh'], 1, "女声 中文 通用 角色", "ID 直接为中文字符；支持方言/唱歌标签"],
  ["茉莉", "茉莉 · 中文女声", "通用", ['zh'], 1, "女声 中文 通用 角色", "ID 直接为中文字符；支持导演模式与音频标签"],
  ["苏打", "苏打 · 中文男声", "通用", ['zh'], 1, "男声 中文 通用 角色", "ID 直接为中文字符；支持导演模式与音频标签"],
  ["白桦", "白桦 · 中文男声", "通用", ['zh'], 1, "男声 中文 通用 角色", "ID 直接为中文字符；支持导演模式与音频标签"],
  ["Mia", "Mia · 英文女声（海外默认）", "英语", ['en'], 1, "女声 英语 通用", "非中国集群默认音色；区分大小写"],
  ["Chloe", "Chloe · 英文女声", "英语", ['en'], 0, "女声 英语 通用", "官方示例音色；区分大小写"],
  ["Milo", "Milo · 英文男声", "英语", ['en'], 0, "男声 英语 通用", "区分大小写"],
  ["Dean", "Dean · 英文男声", "英语", ['en'], 0, "男声 英语 通用", "区分大小写"],
];

function stepfunScope(lowModel) {
  if (lowModel.startsWith('stepaudio-2.5')) return '2.5';
  if (lowModel.startsWith('step-tts-mini')) return 'mini';
  if (lowModel.startsWith('step-tts-vivid')) return 'vivid';
  if (lowModel.startsWith('step-tts-2')) return '2';
  return '3';
}

function minimaxRows(lowUrl) {
  if (!lowUrl.includes('minimax.io')) return MINIMAX_VOICES;
  // International endpoint uses English_Trustworth_Man (without 'y').
  return MINIMAX_VOICES.map(row => row[0] === 'English_Trustworthy_Man'
    ? ['English_Trustworth_Man', ...row.slice(1, -1), '国际站拼写（国内站为 English_Trustworthy_Man）']
    : row);
}

function builtinRows(proto, model, baseUrl) {
  const lowModel = String(model || '').trim().toLowerCase();
  const lowUrl = String(baseUrl || '').trim().toLowerCase().replace(/\/+$/, '');
  let rows = [];
  if (proto === 'edge_tts') rows = EDGE_VOICES;
  else if (proto === 'azure') rows = AZURE_VOICES;
  else if (proto === 'deepseek') rows = DEEPSEEK_VOICES;
  else if (proto === 'gemini') rows = lowModel.startsWith('gemini-3.8-') ? GEMINI_38_VOICES : GEMINI_VOICES;
  else if (proto === 'minimax') rows = minimaxRows(lowUrl);
  else if (proto === 'stepfun') {
    const scope = stepfunScope(lowModel);
    rows = STEPFUN_VOICES.filter(row => row.at(-1).split(',').includes(scope));
  } else if (proto === 'mimo') {
    rows =
      lowModel === 'mimo-v2.5-tts-voicedesign' || lowModel === 'mimo-v2.5-tts-voiceclone'
        ? []
        : MIMO_VOICES;
  } else if (proto === 'openai') {
    if (lowModel === COSYVOICE_MODEL.toLowerCase()) rows = SILICONFLOW_COSY_VOICES;
    else if (model === FISH_SPEECH_SF_MODEL) {
      // SiliconFlow retired Fish Speech on its mainland API in March 2025.
      if (/^https?:\/\/api\.siliconflow\.cn(?:[:/]|$)/.test(lowUrl)) return [];
      const fishLanguages = ['zh', 'en', 'ja', 'de', 'fr', 'es', 'ko', 'ar', 'ru', 'nl', 'it', 'pl', 'pt'];
      rows = SILICONFLOW_COSY_VOICES.map(([id, name, tag, , featured, meta, note]) => [
        id.replace(COSYVOICE_MODEL + ':', FISH_SPEECH_SF_MODEL + ':'),
        name, tag, fishLanguages, featured, meta.replace('中/英/日/韩/方言', '中/英/日/韩等'), note,
      ]);
    } else if (!lowModel || /^gpt-realtime(?:-|$)/.test(lowModel)) rows = OPENAI_REALTIME_VOICES;
  } else if (proto === 'dashscope') {
    if (lowModel.startsWith('qwen')) rows = qwenVoices(lowModel);
    else if (lowModel.startsWith('cosyvoice-v3.5')) rows = [];
    else if (lowModel === 'cosyvoice-v3-plus') rows = DASHSCOPE_COSY_V3_PLUS_VOICES;
    else if (lowModel.startsWith('cosyvoice-v2')) rows = DASHSCOPE_COSY_V2_VOICES;
    else rows = DASHSCOPE_COSY_V3_FLASH_VOICES;
  } else if (proto === 'volcengine') {
    if (lowUrl.endsWith('/api/v1/tts')) rows = VOLCENGINE_V1_VOICES;
    else if (lowModel.startsWith('seed-icl') || lowModel.startsWith('volc.seedicl')) rows = [];
    else if (lowModel.startsWith('seed-tts-1.0')) rows = VOLCENGINE_1_VOICES;
    else rows = VOLCENGINE_2_VOICES;
  }
  return rows;
}

function builtinVoicesFor(protocol, model = '', baseUrl = '') {
  return builtinRows(protocol, model, baseUrl).map(([voice, name, tag, languageCodes, featured, meta = '', note = '']) => ({
    voice, name, tag, languageCodes, featured: !!featured, meta, note,
  }));
}

// Each service snapshot owns one index for both local lists and online filters.
export function builtinIndex(service) {
  return service.presets ??= new Map(builtinVoicesFor(service.protocol, service.model, service.base)
    .map(item => [item.voice, item]));
}

function builtinVoiceName(protocol, model, voiceId, baseUrl = '') {
  const id = String(voiceId || '').trim();
  if (!id) return '';
  const hit = builtinRows(protocol, model, baseUrl).find(([voice]) => voice === id);
  return hit?.[1] || '';
}

export { builtinVoicesFor, builtinVoiceName };
