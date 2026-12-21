const COSYVOICE_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';

// Verified official built-in voices grouped by protocol (and model where voices differ).
// Format: [voiceId, displayName, tag]
const EDGE_VOICES = [
  ['zh-CN-XiaoxiaoNeural', '晓晓 · 温暖自然女声（默认）', '中文'],
  ['zh-CN-XiaoyiNeural', '晓伊 · 活泼清亮女声', '中文'],
  ['zh-CN-YunxiNeural', '云希 · 阳光少年男声', '中文'],
  ['zh-CN-YunjianNeural', '云健 · 稳重旁白男声', '中文'],
  ['zh-CN-YunxiaNeural', '云夏 · 可爱少年音', '中文'],
  ['zh-CN-YunyangNeural', '云扬 · 专业新闻男声', '中文'],
  ['zh-CN-liaoning-XiaobeiNeural', '晓北 · 东北话女声', '方言'],
  ['zh-CN-shaanxi-XiaoniNeural', '晓妮 · 陕西话女声', '方言'],
  ['zh-HK-HiuMaanNeural', '晓曼 · 粤语女声', '粤语'],
  ['zh-HK-HiuGaaiNeural', '晓佳 · 粤语亲切女声', '粤语'],
  ['zh-HK-WanLungNeural', '云龙 · 粤语男声', '粤语'],
  ['zh-TW-HsiaoChenNeural', '晓臻 · 台湾腔女声', '台湾'],
  ['zh-TW-HsiaoYuNeural', '晓雨 · 台湾温柔女声', '台湾'],
  ['zh-TW-YunJheNeural', '云哲 · 台湾腔男声', '台湾'],
  ['ja-JP-NanamiNeural', 'Nanami · 日语女声', '日语'],
  ['ja-JP-KeitaNeural', 'Keita · 日语男声', '日语'],
  ['en-US-JennyNeural', 'Jenny · 美式英语女声', '英语'],
  ['en-US-AriaNeural', 'Aria · 美式英语女声', '英语'],
  ['en-US-GuyNeural', 'Guy · 美式英语男声', '英语'],
  ['ko-KR-SunHiNeural', 'SunHi · 韩语女声', '韩语'],
  ['ko-KR-InJoonNeural', 'InJoon · 韩语男声', '韩语'],
];

const AZURE_VOICES = [
  ['zh-CN-XiaoxiaoNeural', '晓晓 · 多情绪女声（默认）', '中文'],
  ['zh-CN-YunxiNeural', '云希 · 多情绪男声', '中文'],
  ['zh-CN-XiaoyiNeural', '晓伊 · 活泼多风格女声', '中文'],
  ['zh-CN-XiaomoNeural', '晓墨 · 角色扮演多风格女声', '中文'],
  ['zh-CN-XiaohanNeural', '晓涵 · 温柔多风格女声', '中文'],
  ['zh-CN-YunjianNeural', '云健 · 解说旁白男声', '中文'],
  ['zh-CN-YunyeNeural', '云野 · 故事多风格男声', '中文'],
  ['zh-HK-HiuMaanNeural', '晓曼 · 粤语女声', '粤语'],
  ['zh-TW-HsiaoChenNeural', '晓臻 · 台湾腔女声', '台湾'],
  ['ja-JP-NanamiNeural', 'Nanami · 日语多风格女声', '日语'],
  ['ja-JP-KeitaNeural', 'Keita · 日语男声', '日语'],
  ['en-US-JennyNeural', 'Jenny · 美式多风格女声', '英语'],
  ['en-US-AriaNeural', 'Aria · 美式多风格女声', '英语'],
  ['en-US-GuyNeural', 'Guy · 美式多风格男声', '英语'],
];

const OPENAI_TTS1_VOICES = [
  ['alloy', 'Alloy · 中性清晰', '通用'],
  ['nova', 'Nova · 明亮女声', '通用'],
  ['shimmer', 'Shimmer · 柔和女声', '通用'],
  ['echo', 'Echo · 温和男声', '通用'],
  ['fable', 'Fable · 英式叙事', '通用'],
  ['onyx', 'Onyx · 低沉男声', '通用'],
];

const OPENAI_4O_VOICES = [
  ['marin', 'Marin · 官方推荐自然声', '推荐'],
  ['cedar', 'Cedar · 官方推荐稳重声', '推荐'],
  ...OPENAI_TTS1_VOICES,
  ['coral', 'Coral · 自然亲切女声', '4o'],
  ['ash', 'Ash · 沉稳男声', '4o'],
  ['ballad', 'Ballad · 抒情柔和', '4o'],
  ['sage', 'Sage · 从容知性', '4o'],
  ['verse', 'Verse · 富有表现力', '4o'],
];

const SILICONFLOW_COSY_VOICES = [
  ['FunAudioLLM/CosyVoice2-0.5B:anna', 'Anna · 沉稳女声', '女声'],
  ['FunAudioLLM/CosyVoice2-0.5B:bella', 'Bella · 激情女声', '女声'],
  ['FunAudioLLM/CosyVoice2-0.5B:claire', 'Claire · 温柔女声', '女声'],
  ['FunAudioLLM/CosyVoice2-0.5B:diana', 'Diana · 欢快女声', '女声'],
  ['FunAudioLLM/CosyVoice2-0.5B:alex', 'Alex · 沉稳男声', '男声'],
  ['FunAudioLLM/CosyVoice2-0.5B:benjamin', 'Benjamin · 低沉男声', '男声'],
  ['FunAudioLLM/CosyVoice2-0.5B:charles', 'Charles · 磁性男声', '男声'],
  ['FunAudioLLM/CosyVoice2-0.5B:david', 'David · 欢快男声', '男声'],
];

const DEEPSEEK_VOICES = [
  ['stella', '海星 · 官方女声（默认）', '官方'],
  ['tide', '暗潮 · 官方男声', '官方'],
];

const GEMINI_VOICES = [
  ['Kore', 'Kore · 坚定女声（推荐）', '女声'],
  ['Puck', 'Puck · 活力男声（推荐）', '男声'],
  ['Aoede', 'Aoede · 轻快自然女声', '女声'],
  ['Zephyr', 'Zephyr · 明朗女声', '女声'],
  ['Leda', 'Leda · 青春女声', '女声'],
  ['Charon', 'Charon · 沉稳男声', '男声'],
  ['Fenrir', 'Fenrir · 热烈男声', '男声'],
  ['Orus', 'Orus · 坚定男声', '男声'],
  ['Callirrhoe', 'Callirrhoe · 随和女声', '女声'],
  ['Autonoe', 'Autonoe · 明亮女声', '女声'],
  ['Enceladus', 'Enceladus · 轻柔男声', '男声'],
  ['Sulafat', 'Sulafat · 温暖女声', '女声'],
];

const MIMO_VOICES = [
  ['mimo_default', '默认音色', '默认'],
  ['冰糖', '冰糖 · 甜美风格', '中文'],
  ['茉莉', '茉莉 · 温柔风格', '中文'],
  ['苏打', '苏打 · 清爽风格', '中文'],
  ['白桦', '白桦 · 沉稳风格', '中文'],
];

const MINIMAX_VOICES = [
  ['female-shaonv', '少女音色（默认）', '女声'],
  ['female-yujie', '御姐音色', '女声'],
  ['female-tianmei', '甜美女性', '女声'],
  ['female-chengshu', '成熟女性', '女声'],
  ['male-qn-qingse', '青涩青年', '男声'],
  ['male-qn-jingying', '精英青年', '男声'],
  ['male-qn-badao', '霸道青年', '男声'],
  ['male-qn-daxuesheng', '青年大学生', '男声'],
  ['presenter_female', '女性主持人', '播音'],
  ['presenter_male', '男性主持人', '播音'],
  ['audiobook_female_1', '女性有声书', '叙事'],
  ['audiobook_male_1', '男性有声书', '叙事'],
];

const DASHSCOPE_QWEN3_VOICES = [
  ['Cherry', '芊悦 · 阳光女声（默认）', '中文'],
  ['Serena', '苏瑶 · 温柔女声', '中文'],
  ['Ethan', '晨煦 · 阳光男声', '中文'],
  ['Chelsie', '千雪 · 二次元女声', '中文'],
  ['Dylan', '晓东 · 北京话男声', '方言'],
  ['Rocky', '阿强 · 粤语男声', '粤语'],
];

const DASHSCOPE_COSY_VOICES = [
  ['longanyang', '龙安洋 · 阳光男声（v3 默认）', 'v3'],
  ['longanhuan', '龙安欢 · 欢快女声', 'v3'],
  ['longxiaochun_v2', '龙小淳 · 知性女声', 'v2'],
  ['longxiaoxia_v2', '龙小夏 · 温暖女声', 'v2'],
  ['longshu_v2', '龙书 · 沉稳男声', 'v2'],
  ['longlaotie_v2', '龙老铁 · 东北男声', 'v2'],
];

const DASHSCOPE_QWEN_AUDIO_VOICES = [
  ['longanhuan_v3.1', '龙安欢 v3.1 · 官方音色', '3.1'],
];

const STEPFUN_VOICES = [
  ['cixingnansheng', '磁性男声（默认）', '男声'],
  ['huolinvsheng', '活力女声', '女声'],
  ['wenrounvsheng', '温柔女声', '女声'],
  ['tianmeinvsheng', '甜美女声', '女声'],
  ['linjiajiejie', '邻家姐姐', '女声'],
  ['ruanmengnvsheng', '软萌女声', '女声'],
  ['yuanqinansheng', '元气男声', '男声'],
  ['zhengpaiqingnian', '正派青年', '男声'],
];

const VOLCENGINE_V3_VOICES = [
  ['zh_female_vv_uranus_bigtts', 'Vivi 2.0 · 中英双语女声（默认）', 'v3'],
];

const VOLCENGINE_V1_VOICES = [
  ['BV001_streaming', '通用女声（旧版 v1）', 'v1'],
  ['BV002_streaming', '通用男声（旧版 v1）', 'v1'],
];

function builtinVoicesFor(protocol, model = '', baseUrl = '') {
  const proto = protocol === 'nimo' ? 'mimo' : protocol;
  const lowModel = String(model || '').trim().toLowerCase();
  const lowUrl = String(baseUrl || '').trim().toLowerCase();
  let rows = [];
  if (proto === 'edge_tts') rows = EDGE_VOICES;
  else if (proto === 'azure') rows = AZURE_VOICES;
  else if (proto === 'deepseek') rows = DEEPSEEK_VOICES;
  else if (proto === 'gemini') rows = GEMINI_VOICES;
  else if (proto === 'minimax') rows = MINIMAX_VOICES;
  else if (proto === 'stepfun') rows = STEPFUN_VOICES;
  else if (proto === 'mimo') rows = lowModel === 'mimo-v2.5-tts-voicedesign' ? [] : MIMO_VOICES;
  else if (proto === 'openai') {
    if (model === COSYVOICE_MODEL) rows = SILICONFLOW_COSY_VOICES;
    else if (lowModel.startsWith('tts-1')) rows = OPENAI_TTS1_VOICES;
    else rows = OPENAI_4O_VOICES;
  } else if (proto === 'dashscope') {
    if (lowModel.startsWith('qwen-audio')) rows = DASHSCOPE_QWEN_AUDIO_VOICES;
    else if (lowModel.startsWith('qwen')) rows = DASHSCOPE_QWEN3_VOICES;
    else if (lowModel.startsWith('cosyvoice-v3.5')) rows = [];
    else rows = DASHSCOPE_COSY_VOICES;
  } else if (proto === 'volcengine') {
    rows = lowUrl.endsWith('/api/v1/tts') ? VOLCENGINE_V1_VOICES : VOLCENGINE_V3_VOICES;
  }
  return rows.map(([voice, name, tag]) => ({ voice, name, tag, builtin: true }));
}

function builtinVoiceName(protocol, model, voiceId, baseUrl = '') {
  const id = String(voiceId || '').trim();
  if (!id) return '';
  const hit = builtinVoicesFor(protocol, model, baseUrl).find((item) => item.voice === id);
  return hit ? hit.name : '';
}

export { builtinVoicesFor, builtinVoiceName };
