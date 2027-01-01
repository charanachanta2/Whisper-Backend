// Small, hot data (people, chats, follows, posts, stories, notifications) lives in
// memory and is saved to MongoDB one document at a time, only when it changed.
// Messages are NOT kept here: see messages.js.
//
// Run a single server process. Two copies would each have their own memory.
const { col } = require("./db");
const config = require("./config");

const NAMES = ["users", "rooms", "follows", "posts", "stories", "notifications", "pushSubs"];
const S = {};
for (const n of NAMES) S[n] = new Map();
const dirty = new Map(NAMES.map(n => [n, new Set()]));

// Fast lookups, kept in step by put()/remove().
const following = new Map(), followers = new Map(), roomsOf = new Map(), usernames = new Map(), notesOf = new Map(), subsOf = new Map();
const addTo = (map, key, v) => { let s = map.get(key); if (!s) map.set(key, (s = new Set())); s.add(v); };
const dropFrom = (map, key, v) => map.get(key)?.delete(v);
const EMPTY = new Set();

function index(name, d) {
  if (name === "follows") { addTo(following, d.a, d.b); addTo(followers, d.b, d.a); }
  else if (name === "rooms") for (const u of d.members) addTo(roomsOf, u, d.id);
  else if (name === "users") usernames.set(d.username, d.id);
  else if (name === "notifications") addTo(notesOf, d.userId, d.id);
  else if (name === "pushSubs") addTo(subsOf, d.userId, d.id);
}
function unindex(name, d) {
  if (name === "follows") { dropFrom(following, d.a, d.b); dropFrom(followers, d.b, d.a); }
  else if (name === "rooms") for (const u of d.members) dropFrom(roomsOf, u, d.id);
  else if (name === "users") usernames.delete(d.username);
  else if (name === "notifications") dropFrom(notesOf, d.userId, d.id);
  else if (name === "pushSubs") dropFrom(subsOf, d.userId, d.id);
}

async function load() {
  await Promise.all(NAMES.map(async n => {
    for await (const { _id, ...d } of col(n).find({}, { batchSize: 1000 })) { S[n].set(d.id, d); index(n, d); }
  }));
}
let timer = null, running = null;
function schedule(ms = config.flushMs) { if (!timer) timer = setTimeout(() => { timer = null; flush(); }, ms); }
function touch(name, d) { dirty.get(name).add(d.id); schedule(); }
function put(name, d) { S[name].set(d.id, d); index(name, d); touch(name, d); return d; }
function remove(name, id) { const d = S[name].get(id); if (!d) return; unindex(name, d); S[name].delete(id); dirty.get(name).add(id); schedule(); }

function flush() {
  if (running) return running.then(() => flush());
  const jobs = [];
  for (const n of NAMES) {
    const ids = [...dirty.get(n)];
    if (!ids.length) continue;
    dirty.get(n).clear();
    const ops = ids.map(id => { const d = S[n].get(id); return d ? { replaceOne: { filter: { _id: id }, replacement: { ...d }, upsert: true } } : { deleteOne: { filter: { _id: id } } }; });
    jobs.push(col(n).bulkWrite(ops, { ordered: false }).catch(err => {
      console.error(`[state] saving ${n} failed, will retry:`, err.message);
      for (const id of ids) dirty.get(n).add(id);
      schedule(2000);
    }));
  }
  if (!jobs.length) return Promise.resolve();
  running = Promise.all(jobs).finally(() => { running = null; });
  return running;
}
async function flushAll() {
  clearTimeout(timer); timer = null;
  for (let i = 0; i < 5; i++) { await flush(); if (NAMES.every(n => !dirty.get(n).size)) return; }
  console.error("[state] some changes could not be saved");
}
module.exports = {
  S, load, touch, put, remove, flushAll, NAMES,
  followingOf: u => following.get(u) || EMPTY, followersOf: u => followers.get(u) || EMPTY,
  roomsOf: u => [...(roomsOf.get(u) || EMPTY)].map(id => S.rooms.get(id)).filter(Boolean),
  notesOf: u => [...(notesOf.get(u) || EMPTY)].map(id => S.notifications.get(id)).filter(Boolean),
  subsOf: u => [...(subsOf.get(u) || EMPTY)].map(id => S.pushSubs.get(id)).filter(Boolean),
  userByName: n => S.users.get(usernames.get(String(n || "").trim().toLowerCase())),
};
