// Keep chapter jumps local. The URL hash belongs to the four main pages.
const guide = document.querySelector('#about');
const header = document.querySelector('header');
const toc = guide.querySelector('.guide-toc');
const menu = guide.querySelector('#chapters');
const chapters = [...guide.querySelectorAll('.chapter')];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function centerPill(item) {
  if (!item || menu.scrollWidth <= menu.clientWidth + 4) return;
  const targetLeft = Math.max(0, item.offsetLeft - (menu.clientWidth - item.offsetWidth) / 2);
  menu.scrollTo({ left: targetLeft, behavior: reduced.matches ? 'instant' : 'smooth' });
}

let flashTimer = 0;
let scrollLockUntil = 0;
function jumpToChapter(chapter, { flash = false, instant = false } = {}) {
  if (!chapter) return;
  const heading = chapter.querySelector('h2');
  heading?.focus({ preventScroll: true });
  const useInstant = instant || reduced.matches;
  scrollLockUntil = useInstant ? performance.now() + 120 : performance.now() + 700;
  chapter.scrollIntoView({ behavior: useInstant ? 'instant' : 'smooth', block: 'start' });
  const idx = chapters.indexOf(chapter);
  if (idx >= 0) setActive(idx);
  if (flash) {
    chapters.forEach((c) => c.classList.remove('chapter-flash'));
    chapter.classList.add('chapter-flash');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => chapter.classList.remove('chapter-flash'), 1800);
  }
}

const items = chapters.map((chapter) => {
  const heading = chapter.querySelector('h2');
  const item = document.createElement('button');
  item.type = 'button';
  item.textContent = heading.textContent;
  if (chapter.id === 'about-no-api') item.classList.add('is-accent');
  item.onclick = () => jumpToChapter(chapter, { flash: false, instant: false });
  menu.append(item);
  return item;
});

let current = -1;
function setActive(index) {
  if (index < 0 || index >= items.length || current === index) return;
  items[current]?.removeAttribute('aria-current');
  current = index;
  items[index].setAttribute('aria-current', 'location');
  centerPill(items[index]);
}

function highlight() {
  if (guide.hidden || performance.now() < scrollLockUntil) return;
  const edge = header.offsetHeight + (toc?.offsetHeight || 0) + 36;
  const bottom = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const index = bottom
    ? items.length - 1
    : Math.max(0, chapters.findLastIndex((section) => section.getBoundingClientRect().top <= edge));
  setActive(index);
}

const releaseLock = () => {
  scrollLockUntil = 0;
};
window.addEventListener('wheel', releaseLock, { passive: true });
window.addEventListener('touchstart', releaseLock, { passive: true });

const resize = new ResizeObserver(() => {
  guide.style.setProperty('--guide-top', header.offsetHeight + 'px');
  highlight();
});
resize.observe(header);
resize.observe(guide);
window.addEventListener('scroll', highlight, { passive: true });
window.addEventListener('btts:about-jump', (e) => {
  const id = typeof e.detail === 'string' ? e.detail : 'about-no-api';
  const target = chapters.find((c) => c.id === id) || chapters[chapters.length - 1];
  guide.style.setProperty('--guide-top', header.offsetHeight + 'px');
  jumpToChapter(target, { flash: true, instant: true });
});

const copyBtn = guide.querySelector('#copyCfWorker');
const codeEl = guide.querySelector('#cfWorkerCode');
if (copyBtn && codeEl) {
  let copyTimer = 0;
  const done = (label) => {
    copyBtn.textContent = label;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copyBtn.textContent = '复制 Worker 代码';
    }, 2000);
  };
  copyBtn.onclick = async () => {
    const text = codeEl.textContent || '';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        done('已复制 ✓');
        return;
      }
    } catch {}
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    done(ok ? '已复制 ✓' : '请手动选中代码复制');
  };
}
