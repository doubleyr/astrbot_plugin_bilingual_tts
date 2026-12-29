import { icon } from './components.js';
import { submission } from './turn-report.js';
import { probabilityStats, scoreStats } from './turn-visuals.js';

const titles = { smart: '智能评分', probability: '概率发声' };

function heading(active, mixed, metric) {
  const tabs = Object.entries(titles).map(([key, title]) =>
    `<button type="button" data-decision="${key}" aria-pressed="${active === key}">${title}</button>`);
  const title = mixed ? `<div class="decision-tabs" role="group" aria-label="发声判断">${tabs.join('')}</div>`
    : `<h4>${titles[active]}</h4>`;
  return `<div class="chart-heading">${title}${metric}</div>`;
}

function outcome(attribute, value, name, count) {
  return `<button type="button" data-${attribute}="${value}" ${count ? '' : 'disabled'}>
    <i></i>${name}<strong>${count}</strong>轮 ${icon('right')}</button>`;
}

function scorePanel(rows, mixed) {
  const { counts, passed, failed, missing, invalid } = scoreStats(rows);
  const total = passed + failed;
  const peak = Math.max(...counts);
  const average = counts.reduce((n, count, i) => n + count * (i + 1), 0) / (total || 1);
  const metric = total ? `<span>平均 <strong>${average.toFixed(1)}</strong> 分</span>` : '';
  const distribution = total ? counts.map((count, i) =>
    `<button type="button" data-rating="${i + 1}" aria-label="${i + 1} 分，${count} 轮" ${count ? '' : 'disabled'}>
      <span><b>${count}</b><i style="height:${100 * count / peak}%"></i></span>
      <span>${i + 1} 分</span></button>`).join('') : '';
  const chart = total ? `<div class="rating-bars" role="group" aria-label="各分数的轮数">${distribution}</div>`
    : '<p>当前记录中没有有效评分。</p>';
  return heading('smart', mixed, metric) + `
    <small class="score-summary">有效 ${total} 轮 · 漏交台词 ${missing} 轮 · 评分无效 ${invalid} 轮</small>
    ${chart}
    <div class="rating-results" role="group" aria-label="按每轮当时的评分门槛统计">
      ${outcome('met', 'passed', '达标', passed)}${outcome('met', 'failed', '未达标', failed)}
    </div>`;
}

const attempts = group => group.selected + group.missed;
const rate = group => attempts(group) ? Math.round(1000 * group.selected / attempts(group)) / 10 + '%' : '—';

function comparison(group) {
  const { value, selected } = group;
  const actual = rate(group);
  const label = `设定 ${value}%，参与 ${attempts(group)} 轮，抽中 ${selected} 轮，实际抽中率 ${actual}`;
  return `<button type="button" data-probability="${value}" aria-label="${label}">
    <b>${value}%</b><span>${selected} / ${attempts(group)}</span>
    <span class="chance-track" style="--target:${value}%;--actual:${actual}"></span>
    <strong>${actual}</strong>${icon('right')}</button>`;
}

function probabilityChart(groups) {
  const draws = groups.filter(attempts);
  if (!draws.length) return '<p class="chance-empty">还没有参与概率判断的记录</p>';
  if (draws.length === 1) {
    const group = draws[0];
    return `<div class="chance-scale" style="--target:${group.value}%;--actual:${rate(group)}">
      <span class="chance-target">设定 ${group.value}%</span>
      <span class="chance-track"><i></i></span>
      <div aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
    </div>`;
  }
  const extra = draws.length > 3 ? `<details class="chance-more">
    <summary>更多设定（${draws.length - 3}）${icon('down')}</summary>
    ${draws.slice(3).map(comparison).join('')}</details>` : '';
  return `<div class="chance-groups">
    <div class="chance-labels"><span>设定</span><span>抽中 / 参与</span><span>实际抽中率</span></div>
    ${draws.slice(0, 3).map(comparison).join('')}${extra}
  </div>`;
}

function probabilityPanel(stats, mixed) {
  const metric = `<span>实际抽中率 <strong data-rate>${rate(stats)}</strong></span>`;
  const count = (value, name, n) =>
    `<button type="button" data-chance="${value}" ${n ? '' : 'disabled'}>${name} <b>${n}</b> 轮</button>`;
  return heading('probability', mixed, metric) + `
    <div class="chance-summary">
      ${count('participated', '参与判断', attempts(stats))}
      ${count('missing', '漏交台词', stats.missing)}
      ${stats.other ? count('other', '其他未判断', stats.other) : ''}
    </div>
    ${probabilityChart(stats.groups)}
    <div class="rating-results" role="group" aria-label="概率判断结果">
      ${outcome('chance', 'selected', '抽中', stats.selected)}${outcome('chance', 'missed', '未抽中', stats.missed)}
    </div>`;
}

// An automatic single-mode view must not overwrite the user's mixed-mode preference.
export function renderDecision(card, rows, preference) {
  const smart = rows.some(row => submission(row).smart);
  const stats = probabilityStats(rows);
  const mixed = smart && stats.total > 0;
  const probability = mixed ? preference === 'probability' : !smart;
  card.hidden = !smart && !stats.total;
  card.classList.toggle('mixed', mixed);
  if (card.hidden) {
    card.replaceChildren();
    delete card.dataset.panel;
    return;
  }
  card.dataset.panel = probability ? 'probability' : 'scores';
  card.innerHTML = probability ? probabilityPanel(stats, mixed) : scorePanel(rows, mixed);
}
