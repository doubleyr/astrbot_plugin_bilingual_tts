import { flushChanges } from './sync.js';
import { state } from './store.js';
import { getPlan, list, reduce } from './components.js';
import { flip, syncOrder } from './plans.js';
let drag;
list.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag || state.plans.length < 2 || !e.target.closest('.handle')) return;
  const node = e.target.closest('article');
  const box = node.getBoundingClientRect();
  drag = { node, y: e.clientY, start: e.clientY, box, id: e.pointerId, offset: e.clientY - box.top };
  list.setPointerCapture(e.pointerId);
});
function position() {
  const d = drag;
  if (!d?.ghost) return;
  d.ghost.style.transform = 'translate3d(0,' + (d.y - d.offset - d.box.top) + 'px,0) scale(1.012)';
  const others = [...list.children].filter((n) => n !== d.node);
  const y = d.y - list.getBoundingClientRect().top;
  const before = others.find((n) => y < n.offsetTop + n.offsetHeight / 2) || null;
  if (before !== d.node.nextElementSibling) flip(() => list.insertBefore(d.node, before), d.node);
}
function tick() {
  if (!drag?.ghost) return;
  const y = drag.y;
  if (y < 66 || y > innerHeight - 66) {
    scrollBy(0, y < 66 ? -Math.min(18, (66 - y) * 0.24) : Math.min(18, (y - innerHeight + 66) * 0.24));
    position();
  }
  drag.frame = requestAnimationFrame(tick);
}
list.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!e.buttons && e.pointerType === 'mouse') return drop(true);
  drag.y = e.clientY;
  if (!drag.ghost) {
    if (Math.abs(drag.start - e.clientY) < 5) return;
    const g = (drag.ghost = drag.node.cloneNode(true));
    g.classList.add('ghost');
    g.style.width = drag.box.width + 'px';
    g.style.left = drag.box.left + 'px';
    g.style.top = drag.box.top + 'px';
    g.style.transformOrigin = 'center ' + drag.offset + 'px';
    g.inert = true;
    document.body.appendChild(g);
    drag.node.classList.add('placeholder');
    document.body.classList.add('sorting');
    tick();
  }
  position();
});
function drop(cancel) {
  if (!drag) return;
  if (list.hasPointerCapture(drag.id)) list.releasePointerCapture(drag.id);
  if (drag.ghost) {
    const { node, ghost, frame, box } = drag;
    cancelAnimationFrame(frame);
    document.body.classList.remove('sorting');
    if (cancel) syncOrder();
    else {
      state.plans = [...list.children].map((n) => getPlan(n.dataset.id)).filter(Boolean);
      flushChanges();
    }
    const goal = node.getBoundingClientRect().top - box.top;
    const landing = ghost.animate(
      [
        { transform: ghost.style.transform, opacity: 0.97 },
        { transform: 'translateY(' + goal + 'px)', opacity: 1 },
      ],
      { duration: reduce.matches ? 0 : 210, easing: 'cubic-bezier(.16,.78,.22,1)', fill: 'forwards' }
    );
    landing.onfinish = () => {
      node.classList.remove('placeholder');
      node.style.transition = 'none';
      void node.offsetHeight;
      node.style.transition = '';
      ghost.remove();
    };
  }
  drag = null;
}
window.addEventListener('blur', () => drop(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) drop(true);
});
list.addEventListener('pointerup', () => drop(false));
list.addEventListener('pointercancel', () => drop(true));
list.addEventListener('lostpointercapture', () => drop(true));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') drop(true);
});

export { drop };
