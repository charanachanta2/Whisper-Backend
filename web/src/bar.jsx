import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
// The one bar. Whatever you're doing, its control lives here, and the glass reshapes to fit it.
let host = null; const waiting = new Set(); const setHost = e => { host = e; waiting.forEach(f => f(e)); };
export const Top = createContext(true);
export function InBar({ children, wide, k }) {
  const top = useContext(Top), [el, setEl] = useState(host); useEffect(() => { waiting.add(setEl); setEl(host); return () => waiting.delete(setEl); }, []);
  return el && top ? createPortal(<div className={"barin " + (wide ? "wide" : "")} key={k}>{children}</div>, el) : null;
}
export function Bar({ hidden }) {
  const box = useRef(), inner = useRef(), [size, setSize] = useState(null);
  useLayoutEffect(() => {
    setHost(inner.current); const fit = () => { const c = inner.current?.lastElementChild; if (c) setSize([c.classList.contains("wide") ? box.current.parentElement.clientWidth - 20 : c.offsetWidth, c.offsetHeight]); };
    const ro = new ResizeObserver(fit), mo = new MutationObserver(() => { ro.disconnect(); [...inner.current.children, box.current.parentElement].forEach(c => ro.observe(c)); fit(); }); mo.observe(inner.current, { childList: true }); fit(); return () => { ro.disconnect(); mo.disconnect(); setHost(null); };
  }, []);
  return <div ref={box} className={"bar glass " + (hidden ? "away" : "")} style={size ? { width: size[0], height: size[1] } : undefined}><div ref={inner} className="bari" /></div>;
}
