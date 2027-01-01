import { useEffect, useRef, useState } from "react";
import { useStore, set } from "./store.js"; import { hushSound } from "./lib.js";
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Every time Hush opens: the name goes from loud to quiet, with its sound.
// Phones only allow sound after a touch, so if it's refused, the first touch during the opening plays it.
export function Opening() {
  const [gone, setGone] = useState(false), welcome = useStore(s => s.welcome);
  useEffect(() => { let played = false; const go = () => { if (!played) hushSound().then(ok => { played ||= ok; }); }; go(); window.addEventListener("pointerdown", go); const quit = () => window.removeEventListener("pointerdown", go), t2 = setTimeout(quit, 1300), t = setTimeout(() => setGone(true), calm() ? 300 : 2100); return () => { clearTimeout(t); clearTimeout(t2); quit(); }; }, []);
  return gone || welcome ? null : <div className="opening" aria-hidden="true"><div className="word">hush</div></div>;
}
// Once, right after someone creates their account.
export function Welcome() {
  const name = useStore(s => s.welcome), [out, setOut] = useState(false), timers = useRef([]);
  const end = () => { setOut(true); timers.current.push(setTimeout(() => { set({ welcome: null }); setOut(false); }, 420)); };
  useEffect(() => { if (!name) return; hushSound(true); timers.current.push(setTimeout(end, calm() ? 1800 : 4600)); return () => { timers.current.forEach(clearTimeout); timers.current = []; }; }, [name]);
  return name ? <button type="button" className={"welcome " + (out ? "out" : "")} onClick={end} aria-label={`Welcome to Hush, ${name}. Tap to continue`}><span className="w1">Welcome to</span><span className="word">hush</span><span className="w3">{name}</span></button> : null;
}
