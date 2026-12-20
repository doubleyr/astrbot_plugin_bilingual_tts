// If a host upgrade leaves one asset unavailable, offer a way out of the loading screen.
import('./app.js').catch(() => {
  const status = document.getElementById('loading');
  status.hidden = false;
  status.textContent = '设置页面未能完整加载。请刷新重试，若仍失败请检查安装包是否完整。 ';
  const button = document.createElement('button');
  button.className = 'btn';
  button.textContent = '刷新';
  button.onclick = () => location.reload();
  status.append(button);
});
