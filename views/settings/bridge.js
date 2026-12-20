const bridge = window.AstrBotPluginView;
async function bounded(task, ms = 20000) {
  let id;
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        id = setTimeout(() => reject(Error('等待超时，请重试')), ms);
      }),
    ]);
  } finally {
    clearTimeout(id);
  }
}

export { bridge, bounded };
