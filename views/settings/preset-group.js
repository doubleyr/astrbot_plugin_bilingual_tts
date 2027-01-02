// Keep language support independent of display names and search keywords.
export function presetGroup(defaultLanguages, rows, languageCount = 0) {
  return rows.map(([voice, name, tag, featured, meta = '', note = '', scopes = '', languages]) => ({
    voice, name, tag, featured: !!featured, meta, note, scopes, languageCount,
    languages: languages ?? (typeof defaultLanguages === 'function' ? defaultLanguages(voice) : defaultLanguages),
  }));
}
