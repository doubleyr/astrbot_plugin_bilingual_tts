import { bounded, bridge } from './bridge.js';
import { $ } from './components.js';
import { impactedPlans } from './models.js';
import { refresh } from './plans.js';
import { state, syncState, textDrafts, viewState } from './store.js';
import { flushChanges, setBaseline, showConflict, snapshot } from './sync.js';
import { directoryConflict } from './voice-directory.js';

export const libraryBusy = () => viewState.libraryBusy;
let sequence = 0;

function adoptItems(items) {
  state.library = items;
  $('#libraryWarning').hidden = true;
  for (const key of textDrafts.keys()) {
    if (!items.some(item => item.mime && item.id === key)) textDrafts.delete(key);
  }
}

// A list started before an upload or deletion must never replace its receipt.
export async function reloadLibrary() {
  if (libraryBusy()) throw Error('正在更新声音库，请稍候。');
  const request = ++sequence;
  try {
    const result = await bounded(bridge.apiPost('library', { action: 'list' }));
    if (request !== sequence) return false;
    if (!Array.isArray(result?.items)) throw Error(result?.error || '未能读取声音库。');
    adoptItems(result.items);
    return true;
  } catch (error) {
    if (request !== sequence) return false;
    $('#libraryWarning').hidden = false;
    throw error;
  }
}

// The server unbinds voices before deleting the file. Adopt that revision even
// when the second step failed, without writing a second configuration change.
function detachRecording(id) {
  const users = state.voices.filter(v => v.sample_id === id);
  if (!users.length) return;
  const detach = voice => {
    delete voice.sample_id;
    delete voice.sample_text;
    voice.tone_missing = true;
    voice.voice_id = '';
  };
  users.forEach(detach);
  const baseline = JSON.parse(syncState.baseline);
  baseline.voice_presets.filter(v => v.sample_id === id).forEach(detach);
  setBaseline(baseline);
  impactedPlans(users).forEach(refresh);
}

function conflict() {
  return Object.assign(Error(directoryConflict), { conflict: true });
}

export async function libraryWrite(body, { prepare, valid, onSubmit } = {}) {
  if (libraryBusy()) throw Error('正在更新声音库，请稍候。');
  const deleting = body.action === 'delete';
  const remote = body.action === 'clone' || body.action === 'add_shared';
  const exclusive = remote || deleting;
  const revision = syncState.revision;
  const check = () => {
    if (valid && !valid()) throw conflict();
    if (!exclusive) return;
    if (syncState.revision !== revision || syncState.conflict) throw conflict();
    if (syncState.failed || syncState.saving || snapshot() !== syncState.baseline)
      throw Error('请先完成顶部的配置保存，再继续操作。');
  };
  check();
  if (exclusive) body.revision = revision;
  if (deleting) syncState.deleting = true;
  viewState.libraryBusy = true;
  sequence++;
  try {
    if (prepare) {
      await prepare();
      check();
    }
    onSubmit?.();
    const result = await bounded(bridge.apiPost('library', body), body.action === 'clone' ? 105000 : 35000);
    if (result?.conflict) {
      showConflict();
      throw conflict();
    }
    if (!result || result.error) throw Error(result?.error || '未收到操作结果。');
    if (result.revision) syncState.revision = result.revision;
    if (Array.isArray(result.items)) adoptItems(result.items);
    if (deleting && (result.detached || (!result.delete_failed && Array.isArray(result.items) &&
        !result.items.some(item => item.id === body.id)))) detachRecording(body.id);
    if (valid && !valid()) return { ...result, changed: true };
    return result;
  } finally {
    viewState.libraryBusy = false;
    if (deleting) {
      syncState.deleting = false;
      flushChanges();
    }
  }
}

export async function saveTranscript(id, text) {
  const value = text.trim();
  if (value.length > 2000) throw Error('录音原文最多 2,000 字。');
  if (!state.library.some(item => item.id === id && item.mime)) throw Error('录音不存在，请重新选择。');
  const result = await libraryWrite({ action: 'transcript', id, text: value });
  if (!result.items?.some(item => item.id === id && item.mime)) throw Error('未能确认录音原文，请刷新后核对。');
  textDrafts.delete(id);
  return result;
}
