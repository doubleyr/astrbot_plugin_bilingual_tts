const languagesByCode = new Map([
  ['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'], ['yue', '粤语'],
  ['fr', '法语'], ['es', '西班牙语'], ['de', '德语'], ['id', '印尼语'],
  ['ru', '俄语'], ['it', '意大利语'], ['pt', '葡萄牙语'],
  ['vi', '越南语'], ['ms', '马来语'], ['th', '泰语'], ['tl', '菲律宾语'], ['ar', '阿拉伯语'],
]);
const genderLabels = new Map([
  ['男', '男声'], ['女', '女声'], ['男声', '男声'], ['女声', '女声'], ['male', '男声'], ['female', '女声'],
]);
export const commonLanguages = ['中文', '日语', '英语', '韩语', '粤语'];
const commonGenders = [...new Set(genderLabels.values())];

// Microsoft voice IDs start with the same locale used by directory results.
export function localeLanguages(locale) {
  const [code, region, variant] = locale.toLowerCase().split(/[-_]/);
  if (code === 'zh') {
    if (region === 'hk') return ['中文', '粤语'];
    if (variant === 'liaoning') return ['中文', '东北话'];
    if (variant === 'shaanxi') return ['中文', '陕西话'];
  }
  if (!code || code === 'multi' || code === '多语种' || code === '方言') return [];
  return [languagesByCode.get(code) || code];
}

// A tone can match a named option and 其他 at the same time.
function matchesChoice(selected, values, choices, count = 0) {
  if (!selected) return true;
  if (selected !== '其他') return values.includes(selected);
  return !values.length || count > choices.length || values.some(value => !choices.includes(value));
}

export function matchesMetadata({ languages = [], languageCount, gender, genders = [gender] }, filters) {
  return matchesChoice(filters.language, languages, commonLanguages, languageCount) &&
    matchesChoice(filters.gender, genders, commonGenders);
}

export function toneMetadata(protocol, preset, online) {
  const languages = new Set(preset?.languages);
  const labels = preset ? [preset.tag, preset.meta, preset.name].join(' ') : '';
  const genders = new Set(labels.match(/[男女]声|中性/g));
  if (preset?.gender) genders.add(genderLabels.get(preset.gender));

  // Discovery returns language codes separately from free-form tags and descriptions.
  if (online) {
    for (const locale of (online.language || '').split(/[,，、/\s]+/)) {
      for (const language of localeLanguages(locale)) languages.add(language);
    }
    const gender = online.gender?.trim().toLowerCase();
    if (gender) genders.add(genderLabels.get(gender) || '其他');
  }

  const languageTags = [];
  const singleLocale = languages.size === 2 && languages.has('中文') &&
    [...languages].some(name => name === '粤语' || name.endsWith('话'));
  const multilingual = languages.size > 1 && !singleLocale;
  if (multilingual || /多语种|双语/.test(labels) || (protocol === 'edge_tts' && online?.voice?.includes('Multilingual')))
    languageTags.push('多语种');
  if (labels.includes('方言')) languageTags.push('方言');
  const values = [...genders];
  return {
    languages: [...languages], languageTags, languageCount: preset?.languageCount || 0,
    genders: values, gender: values.find(name => commonGenders.includes(name)) || '',
  };
}
