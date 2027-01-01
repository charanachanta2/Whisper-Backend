// Keeps the app exactly as tall as the screen.
// An installed iPhone app is told its page is shorter than the screen (by the height of the status bar), which left
// the bar floating too high. iOS also doesn't shrink the page for the keyboard. So the height is measured here instead.
const root = document.documentElement, vv = window.visualViewport;
const typing = () => { const e = document.activeElement; return Boolean(e && (e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName))); };
function fit() {
  let h = window.innerHeight; const missing = screen.height - h;
  // An installed iPhone app always fills the screen, whatever height iOS reports: after switching apps it can keep reporting the height it had with the keyboard open.
  if (navigator.standalone && missing > 0 && window.innerWidth === screen.width && (missing <= 100 || /iPhone/.test(navigator.userAgent))) h = screen.height;
  const keys = Boolean(vv && vv.scale < 1.05 && typing() && h - vv.height > 160);
  if (keys) { h = vv.height; if (window.scrollY) window.scrollTo(0, 0); }
  root.style.setProperty("--h", Math.round(h) + "px"); root.style.setProperty("--vt", (keys ? Math.round(vv.offsetTop) : 0) + "px"); const opened = keys && !root.hasAttribute("data-keys"); root.toggleAttribute("data-keys", keys);
  // The box you're typing in moves clear of both the keyboard and the bar.
  if (opened) setTimeout(() => { const e = document.activeElement; if (e?.closest(".body,.sb,.home")) { e.scrollIntoView({ block: "center" }); if (window.scrollY) window.scrollTo(0, 0); } }, 60);
}
// iOS doesn't say when a text box disappears along with its keyboard, which left the app squeezed into the top half.
// So while the keyboard seems to be up, keep checking.
let held = false, watch = 0; const check = () => { if (!held) fit(); if (!root.hasAttribute("data-keys")) { clearInterval(watch); watch = 0; } };
new MutationObserver(() => { if (root.hasAttribute("data-keys") && !watch) watch = setInterval(check, 250); }).observe(root, { attributes: true, attributeFilter: ["data-keys"] });
// Tapping a button while typing used to close the keyboard first. Everything moved, the tap missed, and you had to tap again.
// Now the keyboard stays until the tap has done its work, and nothing moves under a finger.
document.addEventListener("mousedown", e => { if (typing() && e.target.closest?.("button") && !e.target.closest("input,textarea,label")) e.preventDefault(); });
window.addEventListener("pointerdown", () => { held = true; }, true); for (const e of ["pointerup", "pointercancel"]) window.addEventListener(e, () => setTimeout(() => { held = false; fit(); }, 80), true);
document.addEventListener("visibilitychange", () => { held = false; if (document.hidden && typing()) document.activeElement.blur(); });
fit(); let t; const soon = () => { if (!held) fit(); clearTimeout(t); t = setTimeout(fit, 350); };
for (const e of ["resize", "orientationchange", "pageshow", "focusin", "focusout"]) window.addEventListener(e, soon);
document.addEventListener("visibilitychange", soon); const calmFit = () => { if (!held) fit(); }; vv?.addEventListener("resize", calmFit); vv?.addEventListener("scroll", calmFit);
