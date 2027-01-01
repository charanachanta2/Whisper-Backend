import { useEffect, useMemo, useRef, useState, memo, useCallback } from "react";
import { Phone, Video, Plus, Mic, ArrowUp, Image as Img, Music2, Palette, Reply, Pencil, Trash2, Copy, Check, CheckCheck, Clock3, RotateCcw, X, Play, Pause, UserPlus, Users, LogOut, ListChecks, PhoneMissed, PhoneIncoming, Eraser, FileText, EyeOff, Search as SearchI } from "lucide-react";
import { useStore, S, send, retry, discard, act, ask, go, back, loadOlder, openChat, putRoom, summary, toast, tryIt } from "./store.js";
import { get, post, patch, del, pick, shrink, tooBig, mediaInfo, upload, clock, day, ago, mmss, buzz } from "./lib.js";
import { Avatar, IconBtn, Btn, Sheet, Empty, Confirm, Pickable, Row, Field, Loading, SearchBox, Switch, useLongPress, useAuto, tierOf, TIERS } from "./ui.jsx";
import * as Call from "./call.js";
import { InBar } from "./bar.jsx";
import { RoomCards } from "./party.jsx"; import { Dial } from "./dial.jsx"; import { SharedCard } from "./share.jsx"; import { stopSong } from "./song.js";

// ---------------------------------------------------------------- list
const ChatRow = memo(function ChatRow({ r, me, typing, live }) {
  const [menu, setMenu] = useState(false), lp = useLongPress(() => { buzz(12); setMenu(true); }); const mine = r.last?.userId === me; const who = Object.values(typing || {});
  return <><button type="button" className={"chatrow " + (r.unread ? "unread" : "")} onClick={() => openChat(r.id)} {...lp}>
    {r.direct ? <Avatar user={r.other || { name: r.name }} size={54} score={r.score} inside={r.inside} online={r.online} /> : <GroupFace room={r} size={54} />}
    <span className="rt"><b>{r.name}</b><small className={who.length ? "typing" : ""}>{who.length ? (r.direct ? "typing" : `${who[0]} is typing`) : live ? "In a call now" : <>{mine && r.last && <Ticks m={r.last} room={r} me={me} />}{!r.direct && r.last && !mine ? r.last.userName + ": " : ""}{summary(r.last)}</>}</small></span>
    <span className="meta"><time>{r.last ? ago(r.last.ts) : ""}</time>{r.unread > 0 && <i className="count">{r.unread > 99 ? "99+" : r.unread}</i>}</span>
  </button>{menu && <RoomSheet room={r} onClose={() => setMenu(false)} />}</>;
});
export const GroupFace = ({ room, size }) => <span className="gface" style={{ "--s": size + "px" }}>{room.members.slice(0, 2).map(u => <Avatar key={u.id} user={u} size={size * 0.66} />)}</span>;
export function Chats() {
  const rooms = useStore(s => s.rooms), ready = useStore(s => s.roomsReady), me = useStore(s => s.me.id), typing = useStore(s => s.typing), calls = useStore(s => s.calls), online = useStore(s => s.online), [q, setQ] = useState(null), [group, setGroup] = useState(false), [menu, setMenu] = useState(null);
  const list = rooms.filter(r => r.name?.toLowerCase().includes((q || "").toLowerCase()) && (r.last || !r.direct || q)), here = rooms.filter(r => r.inside).length, unread = rooms.filter(r => r.unread).length;
  return <div className="chatsp"><header className="hometop">{q == null ? <p><b>{online ? (unread ? `${unread} unread` : "All quiet") : "Connecting"}</b>{here > 0 && <span>{here} here with you</span>}</p> : <input autoFocus type="search" value={q} placeholder="Search chats" aria-label="Search chats" onChange={e => setQ(e.target.value)} />}<IconBtn icon={q == null ? SearchI : X} label={q == null ? "Search chats" : "Close search"} onClick={() => setQ(q == null ? "" : null)} /><IconBtn icon={Users} label="New group" onClick={() => setGroup(true)} /></header>
    {q == null && <RoomCards />}{!ready ? <Loading /> : list.length ? <Dial rooms={list} onOpen={openChat} render={(r, p) => <DialRow key={r.id} r={r} me={me} typing={typing[r.id]} live={calls[r.id]} p={p} onMenu={setMenu} />} /> : <Empty title={q ? "No chats found" : "It's quiet in here"} text={q ? "Try a different name." : "Find someone in People and say hello."} />}
    {group && <NewGroup onClose={() => setGroup(false)} />}{menu && <RoomSheet room={menu} onClose={() => setMenu(null)} />}</div>;
}
const DialRow = memo(function DialRow({ r, me, typing, live, p, onMenu }) {
  const lp = useLongPress(() => { buzz(12); onMenu(r); }), who = Object.values(typing || {}), mine = r.last?.userId === me, face = r.other || r.members.find(u => u.id !== me) || r.members[0];
  return <button type="button" {...p} {...lp}><span className="dph"><Avatar user={r.direct ? face : { ...face }} size={400} big />{r.online && !r.inside && <em className="dot" />}</span><b className={"dnm " + (who.length ? "speaking" : "")}>{r.name}</b><span className="dms">{who.length ? "typing" : live ? "In a call now" : r.inside ? <><i className="herenow">Here now</i>{summary(r.last)}</> : <>{mine && r.last && <Ticks m={r.last} room={r} me={me} />}{!r.direct && r.last && !mine ? r.last.userName.split(" ")[0] + ": " : ""}{summary(r.last)}</>}</span><span className="dmt">{r.unread > 0 ? <i>{r.unread}</i> : r.last ? ago(r.last.ts) : ""}</span></button>;
});
function useFriends() { const [f, setF] = useState(null); useEffect(() => { get("/people/friends").then(r => setF(r.users)).catch(e => { toast(e, true); setF([]); }); }, []); return f; }
export { useFriends };
function NewGroup({ onClose }) {
  const friends = useFriends(), [ids, setIds] = useState([]), [name, setName] = useState(""), [busy, setBusy] = useState(false);
  return <Sheet title="New group" tall onClose={onClose}>{close => <div className="stack"><Field label="Group name" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="Weekend plans" />{!friends ? <Loading /> : friends.length ? <Pickable users={friends} ids={ids} onChange={setIds} /> : <p className="soft">Follow people first, then you can add them here.</p>}<Btn busy={busy} disabled={!ids.length} className="stick" onClick={async () => { setBusy(true); const r = await tryIt(() => post("/rooms", { name, ids })); setBusy(false); if (r) { putRoom(r.room); close(); openChat(r.room.id); } }}>Create group</Btn></div>}</Sheet>;
}
function RoomSheet({ room: first, onClose }) {
  const room = useStore(s => s.rooms.find(r => r.id === first.id)) || first, [hide, setHide] = useState(Boolean(room.private)); const keep = async on => { setHide(on); const r = await tryIt(() => post(`/rooms/${room.id}/private`, { on })); r ? putRoom(r.room) : setHide(!on); };
  const [look, setLook] = useState(false), [sure, setSure] = useState(false), [add, setAdd] = useState(false), [ren, setRen] = useState(false), me = useStore(s => s.me.id); const t = tierOf(room.score || 0);
  if (sure) return <Confirm title={room.direct ? "Clear this chat?" : "Leave this group?"} text={room.direct ? `It's removed for you only. ${room.name} keeps their copy.` : "You won't get new messages from it. Someone can add you again."} yes={room.direct ? "Clear chat" : "Leave group"} onYes={() => tryIt(() => del(`/rooms/${room.id}`)).then(() => S().stack.some(x => x.props.id === room.id) && back())} onClose={onClose} />;
  if (look) return <Background room={room} onClose={onClose} />;
  if (add) return <AddPeople room={room} onClose={onClose} />; if (ren) return <Rename room={room} onClose={onClose} />;
  return <Sheet title={room.name} onClose={onClose}>{close => <div className="stack">
    {room.direct && <div className="glowcard"><Avatar user={room.other} size={76} score={Math.max(1, room.score)} inside /><div><b>{t.name} glow</b><p>{t.next ? `${t.next.at - room.score} more messages to ${t.next.name}.` : "The brightest glow there is."} It lights up around {room.name.split(" ")[0]}'s photo while they're in this chat.</p><div className="steps">{TIERS.map((x, i) => <i key={x.k} className={`t-${x.k} ${i <= t.i ? "on" : ""}`} title={x.name} />)}</div></div></div>}
    <div className="list">{room.direct ? <Row icon={Users} title="View profile" onClick={() => { close(); go("profile", { id: room.other.id }); }} /> : <><Row icon={UserPlus} title="Add people" onClick={() => setAdd(true)} /><Row icon={Pencil} title="Rename group" onClick={() => setRen(true)} /></>}
      <Row icon={Palette} title="Chat background" sub="Use your own photos" onClick={() => setLook(true)} /><Row icon={EyeOff} title="Private notifications" sub={`Notifications from this chat only say "New message" or that there's a call. They don't show who it is or what was sent.`} right={<Switch label="Private notifications" on={hide} onChange={keep} />} /><Row icon={room.direct ? Eraser : LogOut} danger title={room.direct ? "Clear chat" : "Leave group"} onClick={() => setSure(true)} /></div>
    {!room.direct && <><h4>{room.members.length} people</h4><div className="list">{room.members.map(u => <Row key={u.id} title={u.id === me ? "You" : u.name} sub={"@" + u.username} onClick={u.id === me ? undefined : () => { close(); go("profile", { id: u.id }); }}><Avatar user={u} size={40} /></Row>)}</div></>}
  </div>}</Sheet>;
}
function Rename({ room, onClose }) { const [n, setN] = useState(room.name); return <Sheet title="Rename group" onClose={onClose}>{close => <div className="stack"><Field label="Group name" value={n} maxLength={60} onChange={e => setN(e.target.value)} /><Btn disabled={!n.trim()} onClick={() => tryIt(() => patch(`/rooms/${room.id}`, { name: n })).then(r => r && close())}>Save name</Btn></div>}</Sheet>; }
function AddPeople({ room, onClose }) { const f = useFriends(), [ids, setIds] = useState([]); const have = new Set(room.members.map(u => u.id)), left = f?.filter(u => !have.has(u.id)); return <Sheet title="Add people" tall onClose={onClose}>{close => <div className="stack">{!f ? <Loading /> : left.length ? <Pickable users={left} ids={ids} onChange={setIds} /> : <p className="soft">Everyone you're connected to is already here.</p>}<Btn disabled={!ids.length} className="stick" onClick={() => tryIt(() => post(`/rooms/${room.id}/members`, { ids }), "Added to the group").then(r => r && close())}>Add to group</Btn></div>}</Sheet>; }

// ---------------------------------------------------------------- messages
function Ticks({ m, room, me }) {
  if (m.type === "call") return null; if (m.local) return m.failed ? null : <Clock3 className="tk" size={13} />;
  const others = room.members.filter(u => u.id !== me); const all = (o) => others.length > 0 && others.every(u => (o?.[u.id] || 0) >= m.ts);
  return all(room.reads) ? <CheckCheck className="tk read" size={15} aria-label="Read" /> : all(room.delivered) ? <CheckCheck className="tk" size={15} aria-label="Delivered" /> : <Check className="tk" size={14} aria-label="Sent" />;
}
const LINK = /(https?:\/\/[^\s<]+[^\s<.,;:!?)'"\]])/g;
const Linked = ({ text }) => text.split(LINK).map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : p));
const onlyEmoji = t => t.length < 24 && /^(\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\s|\p{Regional_Indicator})+$/u.test(t);
let playing = null;
export function Voice({ media, mine }) {
  const a = useRef(), [on, setOn] = useState(false), [t, setT] = useState(0), [d, setD] = useState(media.duration || 0), [rate, setRate] = useState(1); const wave = media.wave?.length ? media.wave : Array.from({ length: 32 }, (_, i) => 0.3 + 0.5 * Math.abs(Math.sin(i * 1.7)));
  useEffect(() => () => { if (playing === a.current) playing = null; }, []);
  const toggle = () => { const e = a.current; if (on) return e.pause(); if (playing && playing !== e) playing.pause(); playing = e; e.playbackRate = rate; e.play().catch(() => toast("This voice message can't be played here.", true)); };
  return <div className={"voice " + (mine ? "me" : "")}><audio ref={a} src={media.local || media.url} preload="metadata" onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => setT(0)} onTimeUpdate={e => setT(e.target.currentTime)} onLoadedMetadata={e => isFinite(e.target.duration) && setD(e.target.duration)} /><IconBtn icon={on ? Pause : Play} size={18} label={on ? "Pause" : "Play"} className="solid" onClick={toggle} /><div className="wave" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); if (d) a.current.currentTime = ((e.clientX - r.left) / r.width) * d; }}>{wave.map((v, i) => <i key={i} className={d && i / wave.length < t / d ? "on" : ""} style={{ height: `${18 + v * 82}%` }} />)}</div><button type="button" className="rate" onClick={() => { const n = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(n); a.current.playbackRate = n; }}>{on || rate !== 1 ? `${rate}×` : mmss(d)}</button></div>;
}
function Attach({ m, onView }) {
  const x = m.media, ratio = x.width && x.height ? Math.min(1.8, Math.max(0.6, x.width / x.height)) : 1, src = x.local || (m.type === "image" ? x.thumbUrl || x.url : x.url);
  return <button type="button" className="pic" style={{ aspectRatio: ratio }} onClick={() => onView(m)} aria-label={m.type === "video" ? "Play video" : "Open photo"}>{m.type === "video" ? <><video src={src + (x.local ? "" : "#t=0.1")} muted playsInline preload="metadata" /><span className="playb"><Play size={24} fill="currentColor" /></span></> : <img src={src} alt="" loading="lazy" decoding="async" draggable="false" />}{m.local && m.progress < 1 && !m.failed && <span className="prog" style={{ "--v": m.progress || 0.02 }} />}</button>;
}
const Msg = memo(function Msg({ m, room, me, first, last, showDay, picking, picked, onPick, onMenu, onReply, onView, onJump, lit, vol }) {
  const mine = m.userId === me, el = useRef(), sx = useRef(null); const lp = useLongPress(() => { buzz(14); onMenu(m, el.current.getBoundingClientRect()); });
  const swipe = { onTouchStart: e => { sx.current = [e.touches[0].clientX, e.touches[0].clientY, 0]; }, onTouchMove: e => { const s = sx.current; if (!s) return; const dx = e.touches[0].clientX - s[0], dy = e.touches[0].clientY - s[1]; if (!s[2] && Math.abs(dy) > 12) { sx.current = null; return; } if (dx > 14) { s[2] = Math.min(70, dx - 14); el.current.style.transform = `translateX(${s[2]}px)`; } }, onTouchEnd: () => { const s = sx.current; sx.current = null; if (!el.current) return; el.current.style.transform = ""; if (s?.[2] > 46 && !m.local) { buzz(10); onReply(m); } } };
  const taps = useRef(0); const dbl = () => { const n = Date.now(); if (n - taps.current < 300 && !m.local) { act("react", { roomId: room.id, id: m.id, emoji: "❤️" }); buzz(10); } taps.current = n; };
  const author = room.members.find(u => u.id === m.userId);
  const line = m.type === "call";
  const counts = useMemo(() => { const c = new Map(); for (const r of m.reactions || []) c.set(r.emoji, (c.get(r.emoji) || 0) + 1); return [...c]; }, [m.reactions]);
  return <>{showDay && <div className="day"><span>{day(m.ts)}</span></div>}
    {line ? <div className="callline">{m.call.missed ? <PhoneMissed size={15} /> : <PhoneIncoming size={15} />}{m.call.missed ? (mine ? "No answer" : "Missed call") : `${m.call.video ? "Video" : "Voice"} call, ${mmss(m.call.seconds)}`}<time>{clock(m.ts)}</time></div> :
      <div id={"m-" + m.id} className={`msg ${mine ? "me" : ""} ${first ? "first" : ""} ${last ? "last" : ""} ${lit ? "jump" : ""} ${m.local ? "new" : ""}`} onClick={picking ? () => mine && !m.local && onPick(m.id) : undefined}>
        {picking && <span className={`tick ${picked ? "on" : ""} ${mine && !m.local ? "" : "hide"}`}>{picked && <Check size={14} strokeWidth={3} />}</span>}
        {!room.direct && !mine && <span className="who">{last && <Avatar user={author || { name: m.userName }} size={28} />}</span>}
        <div className="bwrap" ref={el} {...(picking || m.local ? {} : { ...lp, ...swipe, onClick: dbl })}>
          <div className={`bub v${m.text?.length > 110 ? 3 : vol} k-${m.type} ${m.type === "text" && !m.replyTo && onlyEmoji(m.text) ? "emoji" : ""}`}>
            {!room.direct && !mine && first && <b className="name">{m.userName}</b>}
            {m.replyTo && <button type="button" className="quote" onClick={e => { e.stopPropagation(); onJump(m.replyTo.id); }}><b>{m.replyTo.userId === me ? "You" : m.replyTo.userName}</b><span>{m.replyTo.type === "deleted" ? "Deleted message" : m.replyTo.text || summary(m.replyTo)}</span></button>}
            {m.type === "audio" ? <Voice media={m.media} mine={mine} /> : m.media && /image|video/.test(m.type) ? <Attach m={m} onView={onView} /> : m.media ? <a className="song" href={m.media.url} target="_blank" rel="noopener noreferrer"><FileText size={20} /><span>{m.media.name || "File"}</span></a> : null}
            {m.share && <SharedCard share={m.share} />}
            {m.music && <a className="song" href={m.music.url} target="_blank" rel="noopener noreferrer"><Music2 size={20} /><span>{m.music.title || "Song"}<small>{m.music.artist || new URL(m.music.url).hostname.replace(/^www\.|^open\./, "")}</small></span></a>}
            {m.text && m.type !== "music" && <p dir="auto"><Linked text={m.text} /></p>}
            <span className="stamp">{m.editedAt && "edited "}{clock(m.ts)}{mine && <Ticks m={m} room={room} me={me} />}</span>
          </div>
          {counts.length > 0 && <div className="reacts">{counts.map(([e, n]) => <button type="button" key={e} className={m.reactions.some(r => r.userId === me && r.emoji === e) ? "on" : ""} onClick={ev => { ev.stopPropagation(); act("react", { roomId: room.id, id: m.id, emoji: e }); }}>{e}{n > 1 && <b>{n}</b>}</button>)}</div>}
        </div>
        {m.failed && <div className="failed"><span>{m.why || "Not sent."}</span>{m.failed !== "final" && <button type="button" onClick={() => retry(m)}><RotateCcw size={14} />Try again</button>}<button type="button" onClick={() => discard(m)}>Remove</button></div>}
      </div>}</>;
});
const PATTERNS = ["dots", "grid", "waves", "checks"], COLORS = ["#f26b3a", "#f0a8c4", "#f2c230", "#8fb4ff", "#1f8a5b", "#1f4bff", "#111214", "#f4f4f1"];
const split = v => { const m = v.slice(6).match(/^(.+?)(?:\|(\d+))?$/); return { url: m[1], dim: Number(m[2] || 0) }; };
function Scene({ value: v }) {
  if (!v || v.startsWith("scene:")) return <div className="aurora in" />;
  if (v.startsWith("color:")) return <div className="scene" style={{ background: v.slice(6) }} />;
  if (v.startsWith("pattern:")) return <div className={"scene " + v.slice(8)} />;
  const { url, dim } = split(v); return <div className="scene"><img src={url} alt="" /><i style={{ opacity: dim / 100 }} /></div>;
}
const EMOJI = ["❤️", "😂", "🔥", "😮", "😢", "👍"], MORE = "😀 😍 🥰 😘 😎 🤩 🥳 😭 😡 🤯 😴 🤔 🙄 😬 🫡 🤝 🙏 👏 🙌 💪 👀 💯 ✨ 🎉 💀 🌹 🖤 💙 💔 ☕".split(" ");

export function Chat({ id }) {
  const room = useStore(s => s.rooms.find(r => r.id === id)), box = useStore(s => s.msgs[id]), me = useStore(s => s.me.id), typing = useStore(s => s.typing[id]), call = useStore(s => s.calls[id]), myCall = useStore(s => s.call?.roomId), online = useStore(s => s.online);
  const [menu, setMenu] = useState(null), [reply, setReply] = useState(null), [edit, setEdit] = useState(null), [info, setInfo] = useState(false), [look, setLook] = useState(false), [view, setView] = useState(null), [picks, setPicks] = useState(null), [lit, setLit] = useState(null); const scroll = useRef();
  const list = box?.list || [];
  const onMenu = useCallback((m, rect) => setMenu({ m, rect }), []), onReply = useCallback(m => { setEdit(null); setReply(m); document.querySelector(".composer textarea")?.focus(); }, []), onPick = useCallback(i => setPicks(p => (p.includes(i) ? p.filter(x => x !== i) : [...p, i])), []);
  const onJump = useCallback(i => { const e = document.getElementById("m-" + i); if (!e) return toast("That message is further up. Scroll to load it."); e.scrollIntoView({ block: "center", behavior: "smooth" }); setLit(i); setTimeout(() => setLit(null), 1400); }, []);
  useEffect(() => { const e = scroll.current; if (e) e.scrollTop = 0; }, [list.at(-1)?.local && list.at(-1)?.id]);
  useEffect(() => { const e = scroll.current; if (e && box?.ready && box.more && e.scrollHeight <= e.clientHeight + 200) loadOlder(id); }, [box?.ready, list.length]);
  if (!room) return <section className="screen"><Loading /></section>;
  const who = Object.values(typing || {}), rows = [];
  for (let i = list.length - 1; i >= 0; i--) { const m = list[i], p = list[i - 1], n = list[i + 1]; const join = (a, b) => a && b && a.userId === b.userId && a.type !== "call" && b.type !== "call" && Math.abs(a.ts - b.ts) < 5 * 60e3; const nd = !p || new Date(p.ts).toDateString() !== new Date(m.ts).toDateString(); rows.push(<div key={m.clientId || m.id}><Msg m={m} room={room} me={me} first={!join(p, m) || nd} last={!join(m, n)} showDay={nd && (p || !box.more)} picking={Boolean(picks)} picked={picks?.includes(m.id)} onPick={onPick} onMenu={onMenu} onReply={onReply} onView={setView} onJump={onJump} lit={lit === m.id} vol={Math.min(3, list.length - 1 - i)} /></div>); }
  const startCall = video => Call.join(id, { video, start: true });
  const sub = who.length ? (room.direct ? "typing" : `${who[0]} is typing`) : !online ? "Connecting" : room.direct ? (room.inside ? "In this chat" : room.online ? "Online" : "@" + (room.other?.username || "")) : `${room.members.length} people`;
  return <section className="screen chat"><Scene value={room.background} />
    <header className="top"><IconBtn icon={BackI} size={26} label="Back" onClick={back} /><button type="button" className="peer" onClick={() => setInfo(true)}>{room.direct ? <Avatar user={room.other || room} size={42} score={room.score} inside={room.inside} online={room.online} /> : <GroupFace room={room} size={42} />}<span className="rt"><b>{room.name}{room.private && <EyeOff size={14} className="priv" aria-label="Private notifications are on" />}</b><small className={who.length ? "typing" : room.inside ? "inside" : ""}>{sub}</small></span></button><IconBtn icon={Phone} label="Voice call" onClick={() => startCall(false)} /><IconBtn icon={Video} label="Video call" size={24} onClick={() => startCall(true)} /></header>
    {call && myCall !== id && <button type="button" className="joinbar glass" onClick={() => Call.join(id, { video: call.video })}><Phone size={17} />{call.peers.length} in a call<b>Join</b></button>}
    <div className="msgs" ref={scroll} onScroll={e => { const t = e.currentTarget; if (t.scrollHeight - t.clientHeight + t.scrollTop < 700) loadOlder(id); }}><div className="pad" />{rows}{box?.ready && !list.length && <Empty title={`Say hello to ${room.name.split(" ")[0]}`} text="The more you two talk, the brighter the glow around their photo gets." />}{(!box?.ready || box.more) && <Loading />}</div>
    {picks ? <InBar wide k="pick"><div className="composer pickbar"><Btn kind="quiet" onClick={() => setPicks(null)}>Cancel</Btn><span>{picks.length} selected</span><Btn kind="bad" disabled={!picks.length} onClick={async () => { const r = await act("delete", { roomId: id, ids: picks }); if (r.ok) setPicks(null); }}>Delete</Btn></div></InBar> : room.canWrite === false ? <InBar wide k="locked"><button type="button" className="locked" onClick={() => go("profile", { id: room.other.id })}>You can text once the follow request is accepted.<b>Open profile</b></button></InBar> : <Composer room={room} reply={reply} edit={edit} clear={() => { setReply(null); setEdit(null); }} onLook={() => setLook(true)} />}
    {menu && <MsgMenu {...menu} me={me} room={room} onClose={() => setMenu(null)} onReply={onReply} onEdit={m => { setReply(null); setEdit(m); }} onSelect={m => setPicks([m.id])} />}
    {info && <RoomSheet room={room} onClose={() => setInfo(false)} />}{look && <Background room={room} onClose={() => setLook(false)} />}{view && <Viewer m={view} onClose={() => setView(null)} />}</section>;
}
import { ChevronLeft as BackI } from "lucide-react";
function MsgMenu({ m, rect, me, room, onClose, onReply, onEdit, onSelect }) {
  const [more, setMore] = useState(false), mine = m.userId === me, canEdit = mine && m.type === "text" && Date.now() - m.ts < 5 * 60e3; const run = f => () => { onClose(); f(); }; const n = 2 + (canEdit ? 1 : 0) + (mine ? 2 : 0) + (m.text ? 1 : 0); const h = 64 + n * 50; const top = Math.max(60, Math.min(innerHeight - h - 40, rect.top - 30));
  const react = e => run(() => act("react", { roomId: room.id, id: m.id, emoji: e }));
  return <div className="scrim clear" onPointerDown={e => e.target === e.currentTarget && onClose()}><div className={"pop " + (mine ? "right" : "")} style={{ top }}><div className={"emojis glass " + (more ? "more" : "")}>{[...EMOJI, ...(more ? MORE : [])].map(e => <button type="button" key={e} onClick={react(e)}>{e}</button>)}{!more && <IconBtn icon={Plus} label="More" size={20} onClick={() => setMore(true)} />}</div>
    <div className="menu glass"><Row icon={Reply} title="Reply" onClick={run(() => onReply(m))} />{m.text && <Row icon={Copy} title="Copy" onClick={run(() => navigator.clipboard.writeText(m.text).then(() => toast("Copied")).catch(() => toast("Couldn't copy.", true)))} />}{canEdit && <Row icon={Pencil} title="Edit" onClick={run(() => onEdit(m))} />}{mine && <><Row icon={ListChecks} title="Select" onClick={run(() => onSelect(m))} /><Row icon={Trash2} danger title="Delete for everyone" onClick={run(() => act("delete", { roomId: room.id, ids: [m.id] }))} /></>}</div></div></div>;
}
export function Viewer({ m, onClose }) { return <div className="viewer" onClick={onClose} role="dialog" aria-label="Photo"><IconBtn icon={X} label="Close" className="glass" onClick={onClose} />{m.type === "video" ? <video src={m.media.local || m.media.url} controls autoPlay playsInline onClick={e => e.stopPropagation()} /> : <img src={m.media.local || m.media.url} alt="" />}</div>; }
// Everyone in the chat sees the same background, in private chats and groups.
function Background({ room, onClose }) {
  const [busy, setBusy] = useState(false), [draft, setDraft] = useState(null), use = v => act("background", { roomId: room.id, value: v }), cur = room.background?.startsWith("image:") ? split(room.background).url : null;
  const add = async () => { const [f] = await pick("image/*"); if (!f) return; setBusy(true); await tryIt(async () => setDraft({ url: (await upload(await shrink(f))).url, dim: 20 })); setBusy(false); };
  if (draft) return <Sheet title="Preview" tall onClose={onClose}>{close => <div className="stack"><div className="bgprev"><Scene value={`image:${draft.url}|${draft.dim}`} /><div className="msg first last"><div className="bub"><p>How does this look?</p></div></div><div className="msg me first last"><div className="bub"><p>Easy to read</p></div></div></div><label className="field"><span>Darken the photo</span><input type="range" min="0" max="80" step="5" value={draft.dim} onChange={e => setDraft({ ...draft, dim: Number(e.target.value) })} /></label><Btn onClick={async () => { const r = await use(`image:${draft.url}|${draft.dim}`); if (r.ok) close(); }}>Set for everyone in this chat</Btn><Btn kind="quiet" onClick={() => setDraft(null)}>Back</Btn></div>}</Sheet>;
  return <Sheet title="Chat background" tall onClose={onClose}><div className="stack"><p className="soft">{room.direct ? `You and ${room.name.split(" ")[0]} both see it, and either of you can change it.` : "Everyone in the group sees it, and anyone can change it."}</p>
    <h4>Photos in this chat</h4><div className="swatches"><button type="button" className="addp" disabled={busy} onClick={add}>{busy ? <span className="spin" /> : <><Img size={22} /><small>Add photo</small></>}</button>{(room.photos || []).map(u => <span key={u} className="ph"><button type="button" aria-label="Use this photo" className={cur === u ? "on" : ""} onClick={() => setDraft({ url: u, dim: cur === u ? split(room.background).dim : 20 })}><img src={u} alt="" /></button><IconBtn icon={X} size={14} label="Remove photo" onClick={() => act("background:remove", { roomId: room.id, url: u })} /></span>)}</div>
    <h4>Colours and patterns</h4><div className="swatches"><button type="button" aria-label="Default" className={!room.background ? "on" : ""} onClick={() => use(null)}><small>Default</small></button>{PATTERNS.map(p => <button type="button" key={p} aria-label={p} className={room.background === "pattern:" + p ? "on" : ""} onClick={() => use("pattern:" + p)}><div className={"scene " + p} /></button>)}{COLORS.map(c => <button type="button" key={c} aria-label={c} className={room.background === "color:" + c ? "on" : ""} style={{ background: c }} onClick={() => use("color:" + c)} />)}</div></div></Sheet>;
}
const MUSIC = /^https:\/\/(open\.spotify\.com|spotify\.link|music\.apple\.com|music\.youtube\.com|soundcloud\.com|on\.soundcloud\.com)\/\S+$/i;
const drafts = {};
function Composer({ room, reply, edit, clear, onLook }) {
  const [text, setText] = useState(drafts[room.id] || ""), [menu, setMenu] = useState(false), [rec, setRec] = useState(null); const ta = useAuto(text), typed = useRef(0), stopT = useRef();
  useEffect(() => { if (edit) { setText(edit.text); ta.current?.focus(); } }, [edit]); useEffect(() => { if (!edit) drafts[room.id] = text; }, [text]);
  const stopTyping = () => { clearTimeout(stopT.current); if (typed.current) { typed.current = 0; ask("typing", { roomId: room.id, typing: false }); } }; useEffect(() => stopTyping, []);
  const change = v => { setText(v); if (edit) return; if (v && Date.now() - typed.current > 2500) { typed.current = Date.now(); ask("typing", { roomId: room.id, typing: true }); } clearTimeout(stopT.current); stopT.current = setTimeout(stopTyping, 3500); };
  const quote = reply && { id: reply.id, userId: reply.userId, userName: reply.userName, type: reply.type, text: (reply.text || "").slice(0, 140) };
  const go2 = async () => { const t = text.trim(); if (!t) return; stopTyping(); if (edit) { const r = await act("edit", { roomId: room.id, id: edit.id, text: t }); if (r.ok) { setText(""); clear(); } return; } send(room.id, MUSIC.test(t) ? { type: "music", music: { url: t, title: "" }, replyTo: quote } : { text: t, replyTo: quote }); setText(""); clear(); ta.current?.focus(); };
  const attach = async () => { setMenu(false); for (const f0 of (await pick("image/*,video/*", true)).slice(0, 10)) { const f = await shrink(f0), big = tooBig(f); if (big) { toast(big, true); continue; } const url = URL.createObjectURL(f); send(room.id, { type: f.type.startsWith("video/") ? "video" : "image", blob: f, progress: 0, media: { local: url, mime: f.type, name: f0.name, size: f.size, ...(await mediaInfo(f, url)) }, replyTo: quote }); } clear(); };
  if (rec) return <Recorder onDone={v => { setRec(null); if (v) send(room.id, { type: "audio", blob: v.blob, progress: 0, media: { local: URL.createObjectURL(v.blob), mime: v.blob.type, size: v.blob.size, duration: v.seconds, wave: v.wave }, replyTo: quote }); clear(); }} />;
  return <InBar wide k="compose"><div className="cwrap">{menu && <div className="plus"><Row icon={Img} title="Photos and videos" onClick={attach} /><Row icon={Palette} title="Chat background" onClick={() => { setMenu(false); onLook(); }} /></div>}{(reply || edit) && <div className="replybar"><span className="ri">{edit ? <Pencil size={17} /> : <Reply size={17} />}</span><span className="rt"><b>{edit ? "Editing" : `Replying to ${reply.userId === S().me.id ? "yourself" : reply.userName}`}</b><small>{edit ? edit.text : summary(reply)}</small></span><IconBtn icon={X} size={18} label="Cancel" onClick={() => { if (edit) setText(""); clear(); }} /></div>}
    <div className="composer"><IconBtn icon={Plus} size={24} label="Add" className={menu ? "turn" : ""} onClick={() => setMenu(!menu)} /><textarea ref={ta} rows={1} value={text} dir="auto" placeholder="Message" aria-label="Message" enterKeyHint="send" onChange={e => change(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go2(); } }} onPaste={async e => { const f = [...e.clipboardData.files].find(x => x.type.startsWith("image/")); if (!f) return; e.preventDefault(); const b = await shrink(f), url = URL.createObjectURL(b); send(room.id, { type: "image", blob: b, progress: 0, media: { local: url, mime: b.type, size: b.size, ...(await mediaInfo(b, url)) } }); }} />{text.trim() ? <IconBtn icon={edit ? Check : ArrowUp} label="Send" className="solid send" onPointerDown={e => e.preventDefault()} onClick={go2} /> : <IconBtn icon={Mic} label="Record a voice message" onClick={() => setRec(true)} />}</div>
  </div></InBar>;
}
function Recorder({ onDone }) {
  const [sec, setSec] = useState(0), [bars, setBars] = useState([]), r = useRef({});
  useEffect(() => { let off = false; (async () => {
    try {
      stopSong(); const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); if (off) return st.getTracks().forEach(t => t.stop());
      const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find(m => MediaRecorder.isTypeSupported(m)); const m = new MediaRecorder(st, { mimeType: mime, audioBitsPerSecond: 48000 }), parts = [], all = []; const c = new AudioContext(), an = c.createAnalyser(); an.fftSize = 512; c.createMediaStreamSource(st).connect(an); const buf = new Uint8Array(an.fftSize);
      const t0 = Date.now(), tick = setInterval(() => { an.getByteTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v - 128) / 128); all.push(Math.min(1, p * 1.8)); setBars(all.slice(-38)); const s = (Date.now() - t0) / 1000; setSec(s); if (s > 300) r.current.finish(true); }, 90);
      const clean = () => { clearInterval(tick); st.getTracks().forEach(t => t.stop()); c.close(); }; m.ondataavailable = e => e.data.size && parts.push(e.data); m.start(1000);
      r.current.finish = keep => { if (r.current.done) return; r.current.done = true; const seconds = (Date.now() - t0) / 1000; m.onstop = () => { clean(); if (!keep || seconds < 0.6) return onDone(null); const wave = Array.from({ length: 40 }, (_, i) => { const a = all.slice(Math.floor(i * all.length / 40), Math.max(1, Math.ceil((i + 1) * all.length / 40))); return a.length ? Math.max(...a) : 0.1; }); onDone({ blob: new Blob(parts, { type: m.mimeType.split(";")[0] }), seconds, wave }); }; m.stop(); }; r.current.clean = () => { if (!r.current.done) { r.current.done = true; m.onstop = null; try { m.stop(); } catch {} clean(); } };
    } catch { toast("Hush can't use your microphone. Allow it in your browser or phone settings.", true); onDone(null); } })(); return () => { off = true; r.current.clean?.(); }; }, []);
  return <InBar wide k="rec"><div className="composer recording"><IconBtn icon={Trash2} label="Discard" onClick={() => (r.current.finish ? r.current.finish(false) : onDone(null))} /><i className="reddot" /><time>{mmss(sec)}</time><div className="wave live">{bars.map((v, i) => <i key={i} style={{ height: `${10 + v * 90}%` }} />)}</div><IconBtn icon={ArrowUp} label="Send voice message" className="solid send" onClick={() => r.current.finish?.(true)} /></div></InBar>;
}
