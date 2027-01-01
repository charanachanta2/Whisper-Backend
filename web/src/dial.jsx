import { useEffect, useLayoutEffect, useRef, memo } from "react";
import { Avatar, tierOf } from "./ui.jsx";
// The chat list. The chat in focus is loud: big photo, big bold name. The rest wait quietly, and scrolling turns the volume.
const STEP = 104, mix = (a, b, e) => a + (b - a) * e, ease = e => e * e * (3 - 2 * e);
export const Dial = memo(function Dial({ rooms, render, onOpen }) {
  const scroll = useRef(), stage = useRef(), raf = useRef(0);
  const paint = () => {
    raf.current = 0; const S = stage.current, sc = scroll.current; if (!S || !sc) return; const W = S.clientWidth, BIG = Math.min(W * 0.72, sc.clientHeight * 0.42), phi = Math.max(0, Math.min(rooms.length - 1, sc.scrollTop / STEP)), loud = i => ease(Math.max(0, 1 - Math.abs(i - phi))), H = i => { const e = loud(i); return mix(50, BIG, e) + 20 + 72 * Math.max(0, Math.min(1, (e - 0.04) / 0.34)); };
    let y = 8; const f = Math.floor(phi); for (let i = 0; i < f; i++) y -= H(i); y -= (phi - f) * H(f);
    [...S.children].forEach((el, i) => {
      const e = loud(i), q = el._q ||= { ph: el.querySelector(".dph"), nm: el.querySelector(".dnm"), ms: el.querySelector(".dms") }, h = H(i), show = y < sc.clientHeight && y + h > -20; el.style.visibility = show ? "" : "hidden";
      if (show) { el.style.transform = `translateY(${y}px)`; el.style.height = h + "px"; q.ph.style.width = mix(50, W, e) + "px"; q.ph.style.height = mix(50, BIG, e) + "px"; q.ph.style.borderRadius = mix(25, 30, e) + "px"; const pw = mix(50, W, e), ph = mix(50, BIG, e), under = e > 0.18, o = under ? Math.min(1, (e - 0.18) / 0.3) : Math.max(0, 1 - e / 0.14), x = under ? 2 : pw + 16; q.nm.style.opacity = q.ms.style.opacity = o; q.nm.style.transform = `translate(${x}px,${under ? ph + 12 : 4 + (ph - 50) / 2}px)`; q.nm.style.fontSize = (under ? mix(24, 34, e) : 18) + "px"; q.nm.style.fontWeight = Math.round(mix(Number(el.dataset.w), 740, e)); q.nm.style.letterSpacing = mix(-0.012, -0.045, e) + "em"; q.ms.style.transform = `translate(${under ? 3 : x}px,${under ? ph + 54 : 29 + (ph - 50) / 2}px)`; q.ms.style.fontSize = mix(14.5, 17, e) + "px"; el.classList.toggle("loud", e > 0.6); el.style.setProperty("--e", e); } y += h;
    });
  };
  const ask = () => { raf.current ||= requestAnimationFrame(paint); };
  useLayoutEffect(paint); useEffect(() => { const ro = new ResizeObserver(ask); ro.observe(scroll.current); return () => { ro.disconnect(); cancelAnimationFrame(raf.current); raf.current = 0; }; }, []);
  return <div className="dial" ref={scroll} onScroll={ask}><div style={{ height: `calc(100% + ${(rooms.length - 1) * STEP}px)` }}>{rooms.map((r, i) => <i key={r.id} className="stop" style={{ top: i * STEP }} />)}<div className="dstage" ref={stage}>{rooms.map(r => render(r, { className: `drow ${r.unread ? "unread" : ""} ${r.inside ? "here" : ""} t-${tierOf(r.score || 0).k}`, "data-w": r.unread ? 680 : 430 + 40 * tierOf(r.score || 0).i, onClick: () => onOpen(r.id) }))}</div></div></div>;
});
