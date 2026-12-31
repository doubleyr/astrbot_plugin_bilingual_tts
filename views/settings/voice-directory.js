import { bounded, bridge } from './bridge.js';
import { message } from './components.js';
import { connectionChecks, state, syncState, viewState } from './store.js';

export const discoveryOptions = {
  fish_audio: {
    btnLabel: '搜索',
    placeholder: '关键词或 32 位 ID',
    hint: '搜索社区、官方和我的音色，也可输入 32 位 ID 反查。',
    scopes: [
      ['public', '公开社区'],
      ['licensed', '官方授权'],
      ['self', '我的音色'],
      ['lookup', '按 ID 反查'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['yue', '粤语 (yue)'],
    ],
    sorts: [
      ['score', '综合热度'],
      ['task_count', '调用最多'],
      ['created_at', '最新创建'],
    ],
  },
  elevenlabs: {
    btnLabel: '搜索',
    placeholder: '音色名称或风格词',
    hint: '搜公共库并加入账号，或在「我的账号库」查看已有音色。',
    scopes: [
      ['shared', '公共语音库'],
      ['featured', '官方精选'],
      ['account', '我的账号库'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
    ],
    sorts: [
      ['trending', '热门趋势'],
      ['usage_character_count_1y', '年调用量'],
      ['created_date', '最新上线'],
      ['cloned_by_count', '收藏最多'],
    ],
  },
  gemini: {
    btnLabel: '搜索',
    placeholder: '英文名称或风格词',
    hint: '搜索扩展音色，选用后可合成试听。',
    scopes: [
      ['prebuilt', '扩展预置库'],
      ['all', '含自定义音色'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh-CN', '中文 (zh-CN)'],
      ['ja-JP', '日语 (ja-JP)'],
      ['en-US', '美式 (en-US)'],
      ['en-GB', '英式 (en-GB)'],
      ['ko-KR', '韩语 (ko-KR)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
      ['neutral', '中性'],
    ],
  },
  minimax: {
    btnLabel: '拉取列表',
    placeholder: '输入关键词筛选',
    hint: '拉取后可在本页筛选系统、克隆及设计音色。',
    clientFilter: true,
    scopes: [
      ['all', '全部音色'],
      ['system', '仅系统音色'],
      ['cloning', '克隆及设计音色'],
    ],
  },
  edge_tts: {
    btnLabel: '拉取全量',
    placeholder: '关键词或语言码（如 fr / de / zh）',
    hint: '拉取后可按名称或语言码筛选。',
    clientFilter: true,
    localLangFilter: [
      ['', '全部语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['multi', '多语种'],
    ],
  },
};

export const supportsDiscovery = protocol => Object.hasOwn(discoveryOptions, protocol);

// The revision follows the connection, not the last set of results. Drafts can
// retain an online choice across searches, but not across a connection change.
const versions = new Map();
export const directoryVersion = source => versions.get(source) || 0;

export function invalidateDirectory(source) {
  const hadEntries = directories.delete(source);
  versions.set(source, directoryVersion(source) + 1);
  for (const check of connectionChecks) check();
  if (hadEntries) viewState.refreshTones?.(source);
}

// Keep search results, the first-page query and the current online choice in this tab only.
export const directories = new Map();
export const directoryConflict = '设置已变更，请刷新页面后重新选择语音服务。';

export function discover(query) {
  // Use the latest confirmed revision even when replaying a cached query after a key change.
  const body = query.source.startsWith('m:') ? { ...query, config_revision: syncState.revision.body } : query;
  return bounded(bridge.apiPost('library', body), 28000);
}

export function resetDirectory(source, protocol, reuseQuery = false) {
  const previous = directories.get(source)?.query;
  // Never replay a private library search or ID lookup automatically.
  const isPublic = ['public', 'licensed', 'shared', 'featured', 'prebuilt', 'system'].includes(previous?.scope);
  // Fish also treats a bare reference ID in the public search box as an exact lookup.
  const byId = protocol === 'fish_audio' && /^[0-9a-f]{32}$/i.test(previous?.query);
  const query = (reuseQuery && isPublic && !byId && previous) ||
    { action: 'discover', source, ...(protocol === 'minimax' ? { scope: 'system' } : {}) };
  invalidateDirectory(source);
  directories.set(source, { query, items: [] });
}

export async function refreshDirectory(source) {
  const entry = directories.get(source);
  if (!entry?.query) return;
  try {
    const result = await discover(entry.query);
    // A new edit, deletion or manual search supersedes the request.
    if (directories.get(source) !== entry) return;
    if (result?.conflict) {
      invalidateDirectory(source);
      return message(directoryConflict);
    }
    if (result?.error || !Array.isArray(result?.items)) throw Error();
    entry.items = result.items;
  } catch {
    if (directories.get(source) === entry) message('在线音色刷新失败，可在「在线搜索」重新查询。');
    return;
  }
  viewState.refreshTones?.(source);
}

export function updateProviders(providers) {
  if (!Array.isArray(providers)) return;
  const previous = state.providers || [];
  state.providers = providers;
  for (const old of previous) {
    const source = 'p:' + old.id;
    const live = providers.find(p => p.id === old.id);
    if (!live || live.protocol !== old.protocol || !live.revision) invalidateDirectory(source);
    else if (live.revision !== old.revision) {
      if (!directories.get(source)?.query) {
        invalidateDirectory(source);
        continue;
      }
      // A host revision can also mean a new endpoint. Never forward old search text to it.
      resetDirectory(source, live.protocol);
      directories.get(source).query.host_revision = live.revision;
      refreshDirectory(source);
    }
  }
  for (const check of connectionChecks) check();
}
