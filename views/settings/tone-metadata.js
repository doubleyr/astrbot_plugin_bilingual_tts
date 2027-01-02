const languagesByCode = new Map([
  ['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'], ['yue', '粤语'], ['multi', '多语种'],
  ['fr', '法语'], ['es', '西班牙语'], ['de', '德语'], ['id', '印尼语'],
  ['ru', '俄语'], ['it', '意大利语'], ['pt', '葡萄牙语'],
]);
const genderLabels = new Map([
  ['男', '男声'], ['女', '女声'], ['男声', '男声'], ['女声', '女声'], ['male', '男声'], ['female', '女声'],
]);
export const commonLanguages = ['中文', '日语', '英语', '韩语', '粤语'];
const languageTags = new Set(['多语种', '方言']);
const commonGenders = [...new Set(genderLabels.values())];

// A tone can match a named option and 其他 at the same time.
function matchesChoice(selected, values, choices) {
  if (!selected) return true;
  if (selected !== '其他') return values.includes(selected);
  return !values.length || values.some(value => !choices.includes(value));
}

export function matchesMetadata({ languages = [], languageCount = 0, gender, genders = [gender] }, filters) {
  if (!matchesChoice(filters.gender, genders, commonGenders)) return false;
  if (filters.language === '其他') {
    // Some presets give the total without listing every supported language.
    if (languageCount > commonLanguages.length) return true;
    languages = languages.filter(name => !languageTags.has(name));
  }
  return matchesChoice(filters.language, languages, commonLanguages);
}

// Only the bundled catalog has trusted names and provider-specific ID formats.
// A saved alias, a manual ID or a community description never supplies filter labels.
export function toneMetadata(protocol, preset, online) {
  const labels = preset ? [preset.tag, preset.meta, preset.name].join(' ') : '';
  const languageCount = Number(preset?.meta?.match(/(\d+)\s*语种/)?.[1] || 0);
  const languages = new Set(labels.match(/粤语|中文|英语|日语|韩语|多语种|法语|西班牙语|德语|印尼语|俄语|意大利语|葡萄牙语/g));
  const genders = new Set(labels.match(/[男女]声|中性/g));
  function addLocale(locale) {
    const code = locale.toLowerCase().split(/[-_]/)[0];
    const language = languagesByCode.get(code);
    if (language) languages.add(language);
    else if (commonLanguages.includes(code)) languages.add(code);
    else if (/^[a-z]{2,3}$/.test(code) || code.endsWith('语')) languages.add('其他');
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
  if (labels.includes('西语')) languages.add('西班牙语');
  if (labels.includes('双语')) languages.add('多语种');
  if (protocol === 'dashscope' && languageCount === 10) {
    for (const code of ['zh', 'en', 'ja', 'ko', 'fr', 'de', 'ru', 'it', 'es', 'pt']) addLocale(code);
  }

  // Discovery returns language codes separately from the free-form tags and description.
  if (online) {
    for (const locale of (online.language || '').split(/[,，、/\s]+/)) addLocale(locale);
    if (protocol === 'edge_tts' && online.voice.includes('Multilingual')) languages.add('多语种');
    const gender = online.gender?.trim().toLowerCase();
    if (gender) genders.add(genderLabels.get(gender) || '其他');
  }
  // A single Hong Kong locale can carry both 中文 and 粤语.
  if (languages.size > 1 && !(languages.size === 2 && languages.has('中文') && languages.has('粤语')))
    languages.add('多语种');
  if (/方言|闽南话|东北话|陕西话/.test(labels)) languages.add('方言');
  const values = [...genders];
  return {
    languages: [...languages], languageCount,
    genders: values, gender: values.find(name => commonGenders.includes(name)) || '',
  };
}
