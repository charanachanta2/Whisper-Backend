import { useEffect, useLayoutEffect, useRef, useState } from "react";
// The four pages sit side by side. Slide a finger across and the next one comes with it, and so does the slider in the bar.
const LIST = ["chats", "moments", "people", "you"], SLOT = { chats: 0, moments: 1, people: 3, you: 4 }, TIME = 380, EASE = "cubic-bezier(.2,.8,.2,1)";
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Things that use a sideways finger themselves keep it.
const busy = (e, top) => { for (; e && e !== top; e = e.parentElement) { if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.dataset?.noswipe != null) return true; if (e.scrollWidth > e.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(e).overflowX) && !e.matches(".dial,.home")) return true; } return false; };
export function Pager({ tab, tabs, onTab }) {
  const box = useRef(), on = useRef(onTab), [pages, setPages] = useState([tab]), m = useRef({ cur: tab, to: null, side: 1, t: 0, timer: 0, moving: false }).current; on.current = onTab;
  const page = id => box.current?.querySelector(`[data-page="${id}"]`), bead = () => document.querySelector(".dock");
  const paint = ease => {
    const a = page(m.cur), b = m.to && page(m.to), d = bead(), go = ease ? `transform ${TIME}ms ${EASE}` : "none";
    if (a) { a.style.transition = go; a.style.transform = m.t || m.to ? `translate3d(${-m.t * m.side * 100}%,0,0)` : ""; }
    if (b) { b.style.transition = go; b.style.transform = `translate3d(${(1 - m.t) * m.side * 100}%,0,0)`; }
    if (d) { const x = d.querySelector(".bead"); if (x) x.style.transition = go; d.style.setProperty("--i", SLOT[m.cur] + (m.to ? (SLOT[m.to] - SLOT[m.cur]) * m.t : 0)); }
  };
  // Lands on a page: `id` is where we are now.
  const land = id => { clearTimeout(m.timer); m.timer = 0; m.cur = id; m.to = null; m.t = 0; m.moving = false; paint(false); const x = bead()?.querySelector(".bead"); if (x) x.style.transition = ""; setPages([id]); };
  const glide = t => { m.moving = true; const end = t ? m.to : m.cur; void box.current.offsetWidth; m.t = t; paint(true); clearTimeout(m.timer); m.timer = setTimeout(() => land(end), calm() ? 0 : TIME + 20); };
  // A tap in the bar slides there too.
  useLayoutEffect(() => {
    if (tab === m.cur && !m.to) return; if (m.moving && tab === (m.t ? m.to : m.cur)) return;
    if (m.timer) land(m.t ? m.to : m.cur); if (tab === m.cur) return;
    m.to = tab; m.side = LIST.indexOf(tab) > LIST.indexOf(m.cur) ? 1 : -1; m.t = 0; m.tap = true; setPages([m.cur, tab]);
  }, [tab]);
  useLayoutEffect(() => { if (m.to && page(m.to)) { if (m.tap) { m.tap = false; paint(false); glide(1); } else if (!m.moving) paint(false); } }, [pages]);
  useEffect(() => {
    const el = box.current; let s = null;
    const start = e => { s = null; if (e.touches.length > 1 || busy(e.target, el)) return; if (m.timer) { const id = m.t ? m.to : m.cur; land(id); } const p = e.touches[0]; s = { x: p.clientX, y: p.clientY, lock: false, last: p.clientX, at: e.timeStamp, v: 0 }; };
    const move = e => {
      if (!s) return; const p = e.touches[0], dx = p.clientX - s.x, dy = p.clientY - s.y;
      if (!s.lock) { if (Math.abs(dy) > 9 && Math.abs(dy) >= Math.abs(dx)) { s = null; return; } if (Math.abs(dx) < 9 || Math.abs(dx) < Math.abs(dy) * 1.2) return; s.lock = true; s.x += Math.sign(dx) * 9; }
      if (e.cancelable) e.preventDefault();
      const d = p.clientX - s.x, side = d < 0 ? 1 : -1, to = LIST[LIST.indexOf(m.cur) + side] || null, dt = e.timeStamp - s.at; if (dt > 0) { s.v = 0.6 * ((p.clientX - s.last) / dt) + 0.4 * s.v; s.last = p.clientX; s.at = e.timeStamp; }
      let t = Math.min(1, Math.abs(d) / el.clientWidth); if (!to) t *= 0.22; // nothing further that way: it gives a little, then springs back
      if (to !== m.to) { const old = m.to && page(m.to); if (old) old.style.transform = "translate3d(200%,0,0)"; m.to = to; setPages(to ? [m.cur, to] : [m.cur]); } m.side = side; m.t = t; paint(false);
    };
    const end = e => {
      const q = s; s = null; if (!q?.lock) return; const fast = e.type === "touchend" && e.timeStamp - q.at < 90 && -q.v * m.side > 0.35, back = e.type !== "touchend" || q.v * m.side > 0.35;
      if (!m.to) { m.moving = true; m.t = 0; paint(true); const a = page(m.cur); if (a) a.style.transform = "translate3d(0,0,0)"; clearTimeout(m.timer); m.timer = setTimeout(() => land(m.cur), TIME + 20); return; }
      if (!back && (m.t > 0.38 || fast)) { const to = m.to; glide(1); on.current(to); } else glide(0);
    };
    el.addEventListener("touchstart", start, { passive: true }); el.addEventListener("touchmove", move, { passive: false }); el.addEventListener("touchend", end); el.addEventListener("touchcancel", end);
    return () => { clearTimeout(m.timer); el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", move); el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end); };
  }, []);
  return <main className="pager" ref={box}>{LIST.filter(id => pages.includes(id)).map(id => { const X = tabs[id]; return <div className="home" key={id} data-page={id} aria-hidden={id !== tab || undefined}><X /></div>; })}</main>;
}
