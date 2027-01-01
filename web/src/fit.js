// Keeps the app exactly as tall as the screen.
// An installed iPhone app is told its page is shorter than the screen (by the height of the status bar), which left
// the bar floating too high. iOS also doesn't shrink the page for the keyboard. So the height is measured here instead.
const root = document.documentElement, vv = window.visualViewport;
const typing = () => { const e = document.activeElement; return Boolean(e && (e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName))); };
function fit() {
  let h = window.innerHeight; const missing = screen.height - h;
  if (navigator.standalone && matchMedia("(orientation: portrait)").matches && missing > 0 && missing <= 100) h = screen.height;
  const keys = Boolean(vv && vv.scale < 1.05 && typing() && h - vv.height > 160);
  if (keys) { h = vv.height; if (window.scrollY) window.scrollTo(0, 0); }
  root.style.setProperty("--h", Math.round(h) + "px"); root.style.setProperty("--vt", (keys ? Math.round(vv.offsetTop) : 0) + "px"); root.toggleAttribute("data-keys", keys);
}
fit(); let t; const soon = () => { fit(); clearTimeout(t); t = setTimeout(fit, 350); };
for (const e of ["resize", "orientationchange", "pageshow", "focusin", "focusout"]) window.addEventListener(e, soon);
document.addEventListener("visibilitychange", soon); vv?.addEventListener("resize", fit); vv?.addEventListener("scroll", fit);
