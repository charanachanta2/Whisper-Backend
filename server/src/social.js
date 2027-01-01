// Who can see whom, and the shapes sent to the app.
const { S, followingOf, followersOf } = require("./state");
const thumbOf = url => (url && /^\/avatars\/[^/?]+/.test(url) ? url.replace(/^(\/avatars\/[^/?]+)/, "$1/thumb") : url || null);
const person = u => ({ id: u.id, username: u.username, name: u.name, avatarUrl: u.avatarUrl || null, avatarThumbUrl: thumbOf(u.avatarUrl) });
const settingsOf = u => ({ readReceipts: true, showOnline: true, privateAlerts: false, ...(u.settings || {}) });
const visibilityOf = u => (u.visibility?.mode === "only" ? { mode: "only", ids: u.visibility.ids || [] } : { mode: "everyone", ids: [] });
const meForClient = u => ({ ...person(u), bio: u.bio || "", settings: settingsOf(u), visibility: visibilityOf(u), canInvite: Boolean(u.canInvite) });

// "Only show this account to": everyone else can't find the person, open their profile or see what they share.
const canSeeAccount = (viewerId, owner) => owner.id === viewerId || visibilityOf(owner).mode === "everyone" || owner.visibility.ids.includes(viewerId);
const active = id => { const u = S.users.get(id); return u && u.active !== false ? u : null; };
const isFollowing = (a, b) => followingOf(a).has(b);
// Connected means both follow each other. Only then can two people text, call, or see what the other shares.
const connected = (a, b) => isFollowing(a, b) && isFollowing(b, a);
const friendIds = u => { const back = followersOf(u); return new Set([...followingOf(u)].filter(x => back.has(x))); };
// "Only share this with": the chosen people, plus anyone mentioned in it.
function canViewItem(viewerId, item) {
  if (item.userId === viewerId) return true;
  const owner = active(item.userId);
  if (!owner || !connected(viewerId, owner.id) || !canSeeAccount(viewerId, owner)) return false;
  return !Array.isArray(item.audience) || item.audience.includes(viewerId) || (item.mentions || []).includes(viewerId);
}
const withFlags = (me, u) => ({ ...person(u), followedByMe: isFollowing(me, u.id), followsMe: isFollowing(u.id, me) });
const mentionUsers = item => (item.mentions || []).map(active).filter(Boolean).map(u => ({ id: u.id, username: u.username, name: u.name }));
const audienceFor = (item, me) => (item.userId === me ? { audience: Array.isArray(item.audience) ? item.audience : null } : {});
function post(p, me) {
  const { likes = [], comments = [], audience, clientId, ...rest } = p; const a = S.users.get(p.userId), fans = likes.filter(u => u !== me).map(active).filter(Boolean);
  return { ...rest, ...audienceFor(p, me), author: a ? person(a) : { id: p.userId, name: p.userName }, likeCount: likes.length, likedByMe: likes.includes(me), savedByMe: (S.users.get(me)?.saved || []).includes(p.id), likers: (fans.filter(u => connected(me, u.id)).concat(fans.filter(u => !connected(me, u.id)))).slice(0, 2).map(person), commentCount: comments.length, mentionUsers: mentionUsers(p),
    comments: comments.slice(-200).map(c => { const u = S.users.get(c.userId); return { id: c.id, parentId: c.parentId || null, likeCount: (c.likes || []).length, likedByMe: (c.likes || []).includes(me), text: c.text, createdAt: c.createdAt, author: u ? person(u) : { id: c.userId, name: c.userName } }; }) };
}
function viewers(s) { return (s.viewers || []).map(uid => { const u = S.users.get(uid); return u && { ...person(u), viewedAt: s.viewTimes?.[uid] || null, liked: (s.likes || []).includes(uid) }; }).filter(Boolean).reverse(); }
function story(s, me) {
  const { viewers: v = [], likes = [], viewTimes, mediaOwnerId, audience, clientId, ...rest } = s; const a = S.users.get(s.userId), mine = s.userId === me;
  return { ...rest, ...audienceFor(s, me), author: a ? person(a) : { id: s.userId, name: s.userName }, viewedByMe: mine || v.includes(me), likedByMe: likes.includes(me), ...(mine ? { viewCount: v.length, likeCount: likes.length } : {}), mentionUsers: mentionUsers(s),
    canReshare: !mine && (s.mentions || []).includes(me) && ![...S.stories.values()].some(x => x.userId === me && x.sharedFrom?.storyId === s.id) };
}
module.exports = { person, meForClient, settingsOf, visibilityOf, canSeeAccount, active, isFollowing, connected, friendIds, canViewItem, withFlags, post, story, viewers, thumbOf };
