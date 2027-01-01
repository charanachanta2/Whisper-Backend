import { useEffect, useLayoutEffect, useRef, useState, memo } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, X, Check, Search } from "lucide-react";
import { addCloser, back, useStore } from "./store.js";
import { InBar } from "./bar.jsx";

// The glow: how much two people have talked. It lights up when the other person is in your chat right now.
export const TIERS = [{ k: "white", name: "White", at: 0 }, { k: "silver", name: "Silver", at: 40 }, { k: "gold", name: "Gold", at: 150 }, { k: "platinum", name: "Platinum", at: 500 }, { k: "diamond", name: "Diamond", at: 1500 }, { k: "crimson", name: "Crimson gold", at: 4000 }];
export const tierOf = score => { let i = 0; while (TIERS[i + 1] && score >= TIERS[i + 1].at) i++; const t = TIERS[i], n = TIERS[i + 1]; return { ...t, i, next: n, progress: n ? (score - t.at) / (n.at - t.at) : 1 }; };
const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
export const Avatar = memo(function Avatar({ user, size = 44, score, inside, online, big }) {
  const [broken, setBroken] = useState(null); const src = big || size > 110 ? user?.avatarUrl : user?.avatarThumbUrl || user?.avatarUrl; const t = score > 0 || inside ? tierOf(score || 0) : null;
  return <span className={`av ${t ? "ringed t-" + t.k : ""} ${inside ? "lit" : ""}`} style={{ "--s": size + "px", "--p": t ? t.progress : 0 }}>
    {t && <i className="ring" />}
    <span className="face" style={{ "--h": hue(user?.id || user?.name) }}>{src && broken !== src ? <img src={src} alt="" loading="lazy" draggable="false" onError={() => setBroken(src)} /> : <b>{(user?.name || "?").trim().slice(0, 1).toUpperCase()}</b>}</span>
    {online && !inside && <em className="dot" />}
  </span>;
});
export const IconBtn = ({ icon: I, label, size = 22, className = "", ...p }) => <button type="button" className={"ib " + className} aria-label={label} title={label} {...p}><I size={size} strokeWidth={1.9} /></button>;
export const Btn = ({ busy, kind = "main", children, className = "", ...p }) => <button type="button" {...p} className={`btn ${kind} ${className}`} disabled={p.disabled || busy}>{busy ? <span className="spin" /> : children}</button>;
export const Switch = ({ on, onChange, label, disabled }) => <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={"sw " + (on ? "on" : "")} onClick={() => onChange(!on)}><i /></button>;
export const Field = ({ label, hint, error, children, ...p }) => <label className="field"><span>{label}</span>{children || <input {...p} />}{(error || hint) && <small className={error ? "err" : ""}>{error || hint}</small>}</label>;
export const Row = ({ icon: I, title, sub, right, onClick, danger, children }) => { const T = onClick ? "button" : "div"; return <T type={onClick ? "button" : undefined} className={"row " + (danger ? "danger" : "")} onClick={onClick}>{I && <span className="ri"><I size={20} strokeWidth={1.9} /></span>}{children}<span className="rt"><b>{title}</b>{sub && <small>{sub}</small>}</span>{right}</T>; };
export const Empty = ({ title, text, children }) => <div className="empty"><Drop /><h3>{title}</h3><p>{text}</p>{children}</div>;
// Hush's mark: sound going quiet.
export const Drop = ({ size = 54 }) => <svg className="mark" width={size} height={size} viewBox="0 0 60 60" aria-hidden="true"><rect x="6" y="6" width="12" height="48" rx="6" /><rect x="24" y="17" width="12" height="26" rx="6" /><rect x="42" y="24" width="12" height="12" rx="6" /></svg>;
export const Loading = () => <div className="loading"><span className="spin" /></div>;
export const SearchBox = ({ value, onChange, placeholder }) => <div className="search glass"><Search size={18} /><input type="search" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="search" />{value && <IconBtn icon={X} size={16} label="Clear" onClick={() => onChange("")} />}</div>;

export function Screen({ title, sub, right, left, children, className = "", bare, footer, onBack }) {
  return <section className={"screen " + className}><InBar k={title}><div className="backbar"><button type="button" onClick={onBack || back}><ChevronLeft size={22} />Back</button>{right}</div></InBar><div className="body">{!bare && title && <div className="ptitle">{left}<h1>{title}</h1>{sub && <small>{sub}</small>}</div>}{children}</div>{footer}</section>;
}
export function Sheet({ title, onClose, children, tall, action }) {
  const [out, setOut] = useState(false), el = useRef(), drag = useRef(null); const cb = useRef(onClose); cb.current = onClose;
  const close = useRef(() => { setOut(true); setTimeout(() => cb.current(), 220); }).current;
  useEffect(() => { const k = e => e.key === "Escape" && close(); addEventListener("keydown", k); const off = addCloser(close); const was = document.activeElement; el.current?.focus({ preventScroll: true }); return () => { removeEventListener("keydown", k); off(); was?.focus?.({ preventScroll: true }); }; }, []);
  const move = e => { if (drag.current == null) return; const d = Math.max(0, e.clientY - drag.current); el.current.style.transform = `translateY(${d}px)`; el.current.style.transition = "none"; };
  const up = e => { if (drag.current == null) return; const d = e.clientY - drag.current; drag.current = null; el.current.style.transition = ""; el.current.style.transform = ""; if (d > 90) close(); };
  return createPortal(<div className={"scrim " + (out ? "out" : "")} onPointerDown={e => e.target === e.currentTarget && close()}>
    <div ref={el} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`sheet glass ${tall ? "tall" : ""}`}>
      <div className="grab" onPointerDown={e => { if (e.target.closest("button")) return; drag.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={move} onPointerUp={up} onPointerCancel={up}><i />{title && <div className="sh"><h3>{title}</h3>{action}<IconBtn icon={X} label="Close" size={20} onClick={close} /></div>}</div>
      <div className="sb">{typeof children === "function" ? children(close) : children}</div>
    </div></div>, document.body);
}
export const Confirm = ({ title, text, yes, onYes, onClose }) => { const [busy, setBusy] = useState(false); return <Sheet title={title} onClose={onClose}>{close => <div className="stack"><p className="soft">{text}</p><Btn kind="bad" busy={busy} onClick={async () => { setBusy(true); await onYes(); close(); }}>{yes}</Btn><Btn kind="quiet" onClick={close}>Cancel</Btn></div>}</Sheet>; };
export const PersonRow = ({ user, sub, right, onClick, score, inside, online }) => <div className="row"><button type="button" className="prow" onClick={onClick}><Avatar user={user} size={46} score={score} inside={inside} online={online} /><span className="rt"><b>{user.name}</b><small>{sub ?? "@" + user.username}</small></span></button>{right}</div>;
export const Pickable = ({ users, ids, onChange }) => <div className="list">{users.map(u => { const on = ids.includes(u.id); return <button type="button" key={u.id} role="checkbox" aria-checked={on} className="row" onClick={() => onChange(on ? ids.filter(i => i !== u.id) : [...ids, u.id])}><Avatar user={u} size={42} /><span className="rt"><b>{u.name}</b><small>@{u.username}</small></span><span className={"tick " + (on ? "on" : "")}>{on && <Check size={15} strokeWidth={3} />}</span></button>; })}</div>;
// After a long press something new is usually under the finger. Lifting it must not press that.
function swallow() { const eat = e => { e.preventDefault(); e.stopPropagation(); }, off = () => setTimeout(() => { document.removeEventListener("click", eat, true); for (const t of ["pointerup", "pointercancel", "touchend"]) window.removeEventListener(t, off, true); }, 350); document.addEventListener("click", eat, true); for (const t of ["pointerup", "pointercancel", "touchend"]) window.addEventListener(t, off, true); }
export function useLongPress(fn, ms = 420) { const t = useRef(), p = useRef(), fired = useRef(false); return { onPointerDown: e => { if (e.button) return; fired.current = false; p.current = [e.clientX, e.clientY]; clearTimeout(t.current); t.current = setTimeout(() => { fired.current = true; swallow(); fn(); }, ms); }, onPointerMove: e => { if (p.current && Math.hypot(e.clientX - p.current[0], e.clientY - p.current[1]) > 10) clearTimeout(t.current); }, onPointerUp: () => clearTimeout(t.current), onPointerCancel: () => clearTimeout(t.current), onPointerLeave: () => clearTimeout(t.current), onContextMenu: e => { e.preventDefault(); }, onClickCapture: e => { if (fired.current) { e.preventDefault(); e.stopPropagation(); fired.current = false; } } }; }

// Bends what's behind the glass at its edges, like a real lens (Chrome and Edge; others get a clean blur).
export function Lens() {
  const lite = useStore(s => s.prefs.lite), [map, setMap] = useState(null);
  useEffect(() => { if (!navigator.userAgentData || lite) { document.documentElement.dataset.lens = ""; return; }
    const w = 76, h = 56, c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"), d = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const nx = (x / w) * 2 - 1, ny = (y / h) * 2 - 1, r = Math.min(1, Math.hypot(nx ** 2, ny ** 2)), k = r ** 2.2, i = (y * w + x) * 4; d.data[i] = 128 - nx * k * 127; d.data[i + 1] = 128 - ny * k * 127; d.data[i + 2] = 128; d.data[i + 3] = 255; }
    g.putImageData(d, 0, 0); setMap(c.toDataURL()); document.documentElement.dataset.lens = "1"; }, [lite]);
  return map && !lite ? <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true"><filter id="lens" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%"><feImage href={map} x="0" y="0" width="76" height="56" preserveAspectRatio="none" result="m" /><feDisplacementMap in="SourceGraphic" in2="m" scale="34" xChannelSelector="R" yChannelSelector="G" /></filter></svg> : null;
}
// Grows a text box with its text. An empty box is always one line: while the bar is still widening, its placeholder would wrap and be measured as several.
export const useAuto = value => { const r = useRef(), fit = () => { const e = r.current; if (!e) return; if (!e.value) { e.style.height = ""; return; } e.style.height = "0"; e.style.height = Math.min(140, e.scrollHeight) + "px"; }; useLayoutEffect(fit, [value]); useEffect(() => { let w = 0; const e = r.current; if (!e) return; const ro = new ResizeObserver(() => { if (e.clientWidth !== w) { w = e.clientWidth; fit(); } }); ro.observe(e); return () => ro.disconnect(); }, []); return r; };
