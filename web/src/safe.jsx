// The secret safe. Opened from People by typing username.secret. It closes as soon as you leave the app.
import { useEffect, useRef, useState } from "react";
import { Lock, ImagePlus, UsersRound, X, Trash2, ChevronLeft, ChevronRight } from "lucide-react";
import { put, del, pick, shrink, upload, secretPicture } from "./lib.js";
import { back, toast, tryIt } from "./store.js";
import { Btn, Screen, Sheet, Confirm, Pickable, Loading, IconBtn, Row } from "./ui.jsx";
import { useFriends } from "./chat.jsx";
const mb = n => (n < 104857 ? (n ? "under 0.1" : "0") : (n / 1048576).toFixed(1)) + " MB";
function Secret({ id, small }) {
  const [url, setUrl] = useState(null), [bad, setBad] = useState(false);
  useEffect(() => { let u, off = false; setUrl(null); setBad(false); secretPicture(id, small).then(x => { if (off) return URL.revokeObjectURL(x); u = x; setUrl(x); }).catch(() => !off && setBad(true)); return () => { off = true; u && URL.revokeObjectURL(u); }; }, [id, small]);
  return url ? <img src={url} alt="" draggable={false} /> : bad ? <span className="soft">Couldn't load</span> : small ? null : <Loading />;
}
export function Safe({ first }) {
  const [d, setD] = useState(first), [busy, setBusy] = useState(null), [at, setAt] = useState(null), [who, setWho] = useState(false), [sure, setSure] = useState(false), picking = useRef(false), shut = useRef(false), cur = at != null ? d.items[at] : null;
  // Leaving the app blanks the safe at once (so it isn't in the app switcher), and coming back lands on the page before it.
  const [hidden, setHidden] = useState(false); useEffect(() => { const f = () => { if (document.visibilityState === "hidden") { if (!picking.current) { shut.current = true; setHidden(true); } } else if (shut.current) { shut.current = false; setTimeout(back, 0); } }; document.addEventListener("visibilitychange", f); return () => document.removeEventListener("visibilitychange", f); }, []);
  const add = async () => {
    picking.current = true; let files; try { files = await pick("image/*", true); } finally { setTimeout(() => (picking.current = false), 800); } if (!files?.length) return;
    for (let i = 0; i < files.length; i++) { setBusy(files.length > 1 ? `Adding ${i + 1} of ${files.length}` : "Adding"); const r = await tryIt(async () => upload(await shrink(files[i]), null, "/api/safe")); if (!r) break; setD(x => ({ ...x, items: [r.item, ...x.items], used: r.used })); }
    setBusy(null);
  };
  const gone = async () => { const r = await tryIt(() => del("/safe/" + cur.id)); if (r) { setD(x => ({ ...x, items: x.items.filter(i => i.id !== cur.id), used: r.used })); setAt(null); toast("Deleted"); } };
  if (hidden) return <Screen title=""><div /></Screen>;
  const full = d.mine ? Math.min(100, (d.used / d.limit) * 100) : 0;
  const view = cur && !sure && <div className="viewer" role="dialog" aria-label="Picture" onClick={() => setAt(null)}><IconBtn icon={X} label="Close" className="glass" onClick={() => setAt(null)} /><Secret id={cur.id} /><div className="safebar" onClick={e => e.stopPropagation()}><IconBtn icon={ChevronLeft} className="glass" label="Previous" disabled={at === 0} onClick={() => setAt(at - 1)} />{d.mine && <IconBtn icon={Trash2} className="glass" label="Delete picture" onClick={() => setSure(true)} />}<IconBtn icon={ChevronRight} className="glass" label="Next" disabled={at === d.items.length - 1} onClick={() => setAt(at + 1)} /></div></div>;
  return <Screen title={d.mine ? "Your safe" : `${d.owner.name.split(" ")[0]}'s safe`} sub={d.mine ? null : "Shared with you"} footer={view}><div className="stack pad safe">
    {d.mine && <><div className="safeuse"><div className="sbar" role="meter" aria-label="Safe space used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(full)}><i className="p-photos" style={{ width: d.used ? `max(3px, ${full}%)` : 0 }} /></div><p className="soft">{mb(d.used)} of {Math.round(d.limit / 1048576)} MB used</p></div>
      <div className="list glass"><Row icon={UsersRound} title="Who can open it" sub={d.shared.length ? `${d.shared.length} ${d.shared.length === 1 ? "person" : "people"}, by typing ${d.owner.username}.secret` : "Only you"} onClick={() => setWho(true)} /></div>
      <Btn disabled={Boolean(busy)} onClick={add}>{busy || <><ImagePlus size={20} />Add pictures</>}</Btn></>}
    {d.items.length ? <div className="pgrid">{d.items.map((x, i) => <button type="button" key={x.id} aria-label={`Picture ${i + 1}`} onClick={() => setAt(i)}><Secret id={x.id} small /></button>)}</div> : <div className="empty"><Lock size={34} /><h3>Nothing in here yet</h3><p>{d.mine ? "Pictures you add stay out of your chats, posts and profile." : "Pictures they add will show up here."}</p></div>}
  </div>
    {sure && <Confirm title="Delete this picture?" text="It's removed from your safe for good." yes="Delete" onYes={gone} onClose={() => setSure(false)} />}
    {who && <Who d={d} onDone={shared => setD(x => ({ ...x, shared }))} onClose={() => setWho(false)} />}</Screen>;
}
function Who({ d, onDone, onClose }) {
  const friends = useFriends(), [ids, setIds] = useState(d.shared), [busy, setBusy] = useState(false);
  return <Sheet title="Who can open it" tall onClose={onClose}>{close => <div className="stack"><p className="soft">They type <b>{d.owner.username}.secret</b> in People. They can look, but not add or delete. Nobody is notified, so tell them yourself.</p>{!friends ? <Loading /> : friends.length ? <Pickable users={friends} ids={ids} onChange={setIds} /> : <p className="soft">You aren't connected to anyone yet.</p>}<Btn className="stick" busy={busy} disabled={!friends} onClick={async () => { setBusy(true); const r = await tryIt(() => put("/safe/shared", { ids })); setBusy(false); if (r) { onDone(r.shared); close(); } }}>Save</Btn></div>}</Sheet>;
}
