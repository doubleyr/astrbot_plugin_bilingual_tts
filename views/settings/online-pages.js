// The UI shows ten rows per page. Preload a few pages, with progressively
// smaller increases as more services share the same result list.
const batchSizes = [0, 30, 40, 48, 54, 58, 60];
const concurrency = 4;
const maxReads = 3; // Bound the cost of sparse matches and client-side filters.

export function createPages(services, { fetchPage, accept = () => true, onChange = () => {} }) {
  const batch = batchSizes[Math.min(services.length, batchSizes.length - 1)];
  // A page-number API uses this width to compute offsets. Never change it
  // when a service runs out or when a filter leaves a partially filled page.
  const size = Math.ceil(batch / (services.length || 1));
  const sources = services.map(service => ({
    service, items: [], offset: 0, ids: new Set(), cursors: new Set(), cursor: {},
  }));
  const errors = new Map();
  let rows = [], pending, interrupted = false, stopped = false;

  // Reserve a turn for a slow service, but publish other results immediately.
  // Exhausted/failed services give their unused turns to the remaining ones.
  function plan() {
    const needed = new Set(), selected = [];
    let slots = 0;
    for (let i = 0; slots < batch; i++) {
      const before = slots;
      for (const source of sources) {
        const item = source.items[source.offset + i];
        if (item) selected.push({ service: source.service, item });
        else if (source.cursor && source.reads < maxReads && !errors.has(source.service.key)) needed.add(source);
        else continue;
        if (++slots === batch) break;
      }
      if (slots === before) break;
    }
    return { selected, needed };
  }

  async function read(source, signal) {
    const { service, cursor } = source;
    try {
      const data = await fetchPage(service, cursor, size, signal);
      if (signal.aborted) return;
      if (!Array.isArray(data?.items) || data.error) throw Error(data?.error || '在线查询失败');
      for (const item of data.items) {
        if (!item?.voice || source.ids.has(item.voice) || !accept(service, item)) continue;
        source.ids.add(item.voice);
        source.items.push(item);
      }
      // Edge and MiniMax return their whole list. Other providers use either
      // a token or a page number, and may repeat a cursor at the end.
      const next = data.next_page_token || data.next_page;
      source.cursor = null;
      if (data.has_more && next != null && !source.cursors.has(next)) {
        source.cursor = data.next_page_token ? { page_token: next } : { page: next };
        source.cursors.add(next);
      }
      source.reads++;
    } catch (e) {
      if (!signal.aborted) errors.set(service.key, e.message || '在线查询失败');
    }
  }

  async function more() {
    if (pending || !hasMore()) return;
    const previous = rows;
    interrupted = false;
    pending = { start: previous.length, controller: new AbortController() };
    const { signal } = pending.controller;
    errors.clear();
    for (const source of sources) source.reads = 0;
    const update = () => {
      const { selected, needed } = plan();
      rows = previous.concat(selected);
      onChange();
      return [...needed];
    };
    let queue = update();
    async function worker() {
      while (!signal.aborted && queue.length) {
        await read(queue.shift(), signal);
        if (!signal.aborted) update();
      }
    }
    while (!signal.aborted && queue.length) {
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
      if (!signal.aborted) queue = [...plan().needed];
    }
    if (signal.aborted) return;
    finish();
    onChange();
    return true;
  }

  // Keep everything already displayed, even when leaving mid-batch. A
  // manual continuation starts at the first unread cursor of each source.
  function finish() {
    const { start } = pending;
    pending = null;
    for (let i = start; i < rows.length; i++)
      sources.find(s => s.service === rows[i].service).offset++;
    if (rows.length > start) {
      const last = sources.findIndex(s => s.service === rows[rows.length - 1].service);
      sources.push(...sources.splice(0, last + 1));
    }
  }

  function pause() {
    if (!pending) return;
    interrupted = true;
    pending.controller.abort();
    finish();
  }

  const hasMore = () => !stopped && sources.some(s => s.cursor || s.offset < s.items.length);
  return {
    more, pause,
    stop() { stopped = true; pause(); },
    get rows() { return rows; },
    get stopped() { return stopped; },
    get interrupted() { return interrupted; },
    get loading() { return !!pending; },
    get hasMore() { return hasMore(); },
    get errors() { return errors; },
  };
}
