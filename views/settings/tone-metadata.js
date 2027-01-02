export const commonLanguages = ['中文', '日语', '英语', '韩语'];
// Keep the original dialect label for display and keyword searches.
export const languageGroup = name => name === '粤语' ? '中文' : name;
const languageNames = new Map();
for (const [name, aliases] of [
  ['中文', 'zh zho chi cmn chinese mandarin 中文 汉语 华语 普通话'],
  ['英语', 'en eng english 英语 英文'],
  ['日语', 'ja jpn japanese 日语 日文 日本語'],
  ['韩语', 'ko kor korean 韩语 韩文 한국어'],
  ['粤语', 'yue cantonese 粤语 粵語 广东话 廣東話'],
  ['法语', 'fr french'], ['西班牙语', 'es spanish'], ['德语', 'de german'],
  ['印尼语', 'id indonesian'], ['俄语', 'ru russian'], ['意大利语', 'it italian'],
  ['葡萄牙语', 'pt portuguese'], ['多语种', 'multi multilingual 多语种'],
]) {
  for (const alias of aliases.split(' ')) languageNames.set(alias, name);
}
const genderLabels = new Map([
  ['男', '男声'], ['女', '女声'], ['男声', '男声'], ['女声', '女声'], ['male', '男声'], ['female', '女声'],
]);

// Descriptors are not extra languages. Unknowns still have a place under 其他.
export function matchesMetadata({ languages = [], gender }, filters) {
  const group = gender === '男声' || gender === '女声' ? gender : '其他';
  if (filters.gender && filters.gender !== group) return false;
  if (!filters.language) return true;
  const groups = languages.filter(name => name !== '多语种' && name !== '方言').map(languageGroup);
  if (filters.language !== '其他') return groups.includes(filters.language);
  return !groups.length || groups.some(name => !commonLanguages.includes(name));
}

function addLocale(languages, locale) {
  const [code, ...subtags] = locale.toLowerCase().split(/[-_]/);
  const name = languageNames.get(code);
  if (name) languages.add(name);
  else if (/^[a-z]{2,3}$/.test(code)) languages.add('其他');
  // zh-Hant alone gives a script, not a Cantonese locale.
  if (code === 'zh' && (subtags.includes('hk') || subtags.includes('yue'))) languages.add('粤语');
}

// Only bundled search metadata and trusted catalog fields identify a language.
// Neither user-defined names nor text about a character or scenario is evidence.
function presetLanguages(protocol, preset, languages) {
  if (preset.languageCodes) {
    for (const code of preset.languageCodes) addLocale(languages, code);
    return;
  }
  if (protocol === 'azure' || protocol === 'edge_tts') {
    addLocale(languages, preset.voice);
    if (preset.voice.includes('Multilingual')) languages.add('多语种');
    return;
  }
  const meta = preset.meta || '';
  for (const name of meta.match(/粤语|中文|英语|日语|韩语|多语种|法语|西班牙语|德语|印尼语|俄语|意大利语|葡萄牙语/g) || [])
    languages.add(name);
  if (/中\/?英/.test(meta)) languages.add('中文');
  if (/中英|\/英/.test(meta)) languages.add('英语');
  if (/中英日|\/日/.test(meta)) languages.add('日语');
  if (/\/韩/.test(meta)) languages.add('韩语');
}

export function toneMetadata(protocol, preset, online) {
  if (protocol === 'minimax' && online?.voice_type && online.voice_type !== 'system_voice') preset = null;
  const labels = preset ? [preset.tag, preset.meta, preset.name].join(' ') : '';
  const genders = new Set(labels.match(/[男女]声/g));
  const languages = new Set();
  if (preset) {
    presetLanguages(protocol, preset, languages);
    if (protocol === 'volcengine') {
      const match = preset.voice.match(/^(?:ICL_uranus_)?(?:multi|[a-z]{2})(?:_zh)?_(female|male)_/);
      if (match) genders.add(genderLabels.get(match[1]));
    }
  }
  if (online) {
    for (const locale of (online.language || '').split(/[,，、;；/|\s]+/)) addLocale(languages, locale);
    if (protocol === 'edge_tts' && online.voice.includes('Multilingual')) languages.add('多语种');
    // The two MiniMax sites spell this system ID differently. Hosted services
    // do not publish the endpoint to the panel.
    if (protocol === 'minimax' && online.voice_type === 'system_voice' &&
        ['English_Trustworth_Man', 'English_Trustworthy_Man'].includes(online.voice)) languages.add('英语');
    const gender = genderLabels.get(online.gender?.trim().toLowerCase());
    if (gender && !genders.size) genders.add(gender);
  }
  if (languages.has('粤语')) languages.add('中文');
  if (languages.size > 1 && !(languages.size === 2 && languages.has('中文') && languages.has('粤语')))
    languages.add('多语种');
  return { languages: [...languages], gender: genders.size === 1 ? [...genders][0] : '' };
}
