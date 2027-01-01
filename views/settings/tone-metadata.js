const languagesByCode = new Map([
  ['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'], ['yue', '粤语'], ['multi', '多语种'],
  ['fr', '法语'], ['es', '西班牙语'], ['de', '德语'], ['id', '印尼语'],
  ['ru', '俄语'], ['it', '意大利语'], ['pt', '葡萄牙语'],
]);
const genderLabels = new Map([
  ['男', '男声'], ['女', '女声'], ['男声', '男声'], ['女声', '女声'], ['male', '男声'], ['female', '女声'],
]);
export const commonLanguages = ['中文', '日语', '英语', '韩语', '粤语'];

// A bilingual entry gets the synthetic label 多语种. It only belongs to
// 其他 when an actual language is outside the list or no language is known.
export function matchesMetadata({ languages = [], gender }, filters) {
  const group = gender === '男声' || gender === '女声' ? gender : '其他';
  if (filters.gender && filters.gender !== group) return false;
  if (!filters.language) return true;
  if (filters.language !== '其他') return languages.includes(filters.language);
  return !languages.some(name => commonLanguages.includes(name)) ||
    languages.some(name => name !== '多语种' && !commonLanguages.includes(name));
}

// Only the bundled catalog has trusted names and provider-specific ID formats.
// A saved alias, a manual ID or a community description never supplies filter labels.
export function toneMetadata(protocol, preset, online) {
  const labels = preset ? [preset.tag, preset.meta, preset.name].join(' ') : '';
  const languages = new Set(labels.match(/粤语|中文|英语|日语|韩语|多语种|法语|西班牙语|德语|印尼语|俄语|意大利语|葡萄牙语/g));
  const genders = new Set(labels.match(/[男女]声/g));
  function addLocale(locale) {
    const code = locale.toLowerCase().split(/[-_]/)[0];
    const language = languagesByCode.get(code);
    if (language) languages.add(language);
    else if (commonLanguages.includes(code)) languages.add(code);
    else if (/^[a-z]{2,3}$/.test(code)) languages.add('其他');
    if (/^zh[-_]hk(?:[-_]|$)/i.test(locale)) languages.add('粤语');
  }

  if (preset && protocol === 'volcengine') {
    const parts = preset.voice.match(/^(?:ICL_uranus_)?(multi|[a-z]{2})(?:_zh)?_(female|male)_/);
    if (parts) {
      addLocale(parts[1]);
      genders.add(genderLabels.get(parts[2]));
    }
  }
  if (preset && protocol === 'azure') addLocale(preset.voice);

  // The bundled lists also use 中/英, 粤语/英, 中英双语 and 中/英/日/韩.
  if (/中\/?英/.test(labels)) languages.add('中文');
  if (/中英|\/英/.test(labels)) languages.add('英语');
  if (/中英日|\/日/.test(labels)) languages.add('日语');
  if (/\/韩/.test(labels)) languages.add('韩语');
  if (labels.includes('双语')) languages.add('多语种');
  if (protocol === 'dashscope' && preset?.meta.includes('10语种')) {
    // Qwen3 lists Chinese, English, Japanese and Korean among the ten.
    for (const language of ['中文', '英语', '日语', '韩语', '多语种']) languages.add(language);
  }

  // Discovery returns language codes separately from the free-form tags and description.
  if (online) {
    for (const locale of (online.language || '').split(/[,，\s]+/)) addLocale(locale);
    if (protocol === 'edge_tts' && online.voice.includes('Multilingual')) languages.add('多语种');
    const gender = genderLabels.get(online.gender?.trim().toLowerCase());
    if (gender && !genders.size) genders.add(gender);
  }
  // A single Hong Kong locale can carry both 中文 and 粤语.
  if (languages.size > 1 && !(languages.size === 2 && languages.has('中文') && languages.has('粤语')))
    languages.add('多语种');
  if (/方言|闽南话|东北话|陕西话/.test(labels)) languages.add('方言');
  return { languages: [...languages], gender: genders.size === 1 ? [...genders][0] : '' };
}
