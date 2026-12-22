import crypto from "node:crypto";
import { QUESTIONS, TOPICS } from "../questions.js";

const E = process.env, TOKEN = E.BOT_TOKEN, PASS = E.TEACHER_PASSWORD;
const RU = E.KV_REST_API_URL || E.UPSTASH_REDIS_REST_URL, RT = E.KV_REST_API_TOKEN || E.UPSTASH_REDIS_REST_TOKEN;
const N = Number(E.QUESTIONS) || 20, COINS = [5, 3, 3], REST = 1, TTL = 28800; // 1-3 o‘rin: COINS, qolganlar: REST
const LV = ["Oson", "O‘rtacha", "Qiyin"], LVTXT = ["oson, maktab o‘quvchisi ham biladigan", "o‘rtacha, ko‘pchilik biladigan", "qiyin, yaxshi biladiganlar javob bera oladigan"];
const GMODEL = E.AI_MODEL || "gemini-3.8-flash";
const HOOK = crypto.createHash("sha256").update(TOKEN || "x").digest("hex").slice(0, 24);

/* ---------- Redis (Upstash REST) ---------- */
const hd = { Authorization: "Bearer " + RT, "Content-Type": "application/json" };
const R = async (...c) => { const r = await fetch(RU, { method: "POST", headers: hd, body: JSON.stringify(c) }), j = await r.json(); if (j.error) throw new Error(j.error); return j.result; };
const PL = async (cmds) => { const r = await fetch(RU + "/pipeline", { method: "POST", headers: hd, body: JSON.stringify(cmds) }), j = await r.json(); return j.map((x) => { if (x.error) throw new Error(x.error); return x.result; }); };
const J = (v) => (v ? JSON.parse(v) : null);
const hall = async (k) => { const a = (await R("HGETALL", k)) || [], o = {}; if (Array.isArray(a)) for (let i = 0; i < a.length; i += 2) o[a[i]] = J(a[i + 1]); else for (const f in a) o[f] = J(a[f]); return o; };
const gr = async (code) => J(await R("GET", "room:" + code));
const sr = (r) => R("SET", "room:" + r.code, JSON.stringify(r), "EX", TTL);
const sp = (code, p) => R("HSET", "pl:" + code, String(p.id), JSON.stringify(p));
const isT = async (uid) => (await R("SISMEMBER", "teachers", String(uid))) === 1;
const gkey = async () => J(await R("GET", "cfg"))?.gkey || E.GEMINI_API_KEY || "";

/* ---------- Telegram ---------- */
async function tg(method, params = {}) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) });
    const j = await r.json(); if (!j.ok) console.error(method, j.description); return j.result;
  } catch (e) { console.error(method, e.message); }
}
const say = (chat, text, extra = {}) => tg("sendMessage", { chat_id: chat, text, ...extra });
const openBtn = (base) => ({ reply_markup: { inline_keyboard: [[{ text: "🎁 O‘yinni ochish", web_app: { url: base } }]] } });
function authUser(initData) {
  const sp2 = new URLSearchParams(initData || ""), hash = sp2.get("hash"); if (!hash) return null; sp2.delete("hash");
  const dcs = [...sp2.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(TOKEN).digest();
  if (crypto.createHmac("sha256", secret).update(dcs).digest("hex") !== hash) return null;
  if (Date.now() / 1000 - Number(sp2.get("auth_date") || 0) > 86400) return null;
  try { return JSON.parse(sp2.get("user")); } catch { return null; }
}

/* ---------- Savollar ---------- */
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0), fmt = (ms) => (ms / 1000).toFixed(1).replace(".", ",");
async function aiText(prompt, key) {
  const vx = key.startsWith("AQ."), models = [...new Set([E.AI_MODEL, "gemini-flash-latest", "gemini-2.5-flash"].filter(Boolean))]; let err = "";
  for (const m of models) {
    try {
      const r = await fetch(vx ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent` : `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: "POST", signal: AbortSignal.timeout(45000), headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.8, maxOutputTokens: 8192 } })
      });
      const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || "HTTP " + r.status);
      return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    } catch (e) { err = err || e.message; if (e.name === "TimeoutError") break; }
  }
  throw new Error(err || "javob yo‘q");
}
const okQ = (x) => x && typeof x.q === "string" && Array.isArray(x.o) && x.o.length === 4 && x.o.every((s) => typeof s === "string" && s) && new Set(x.o).size === 4 && Number.isInteger(x.a) && x.a >= 0 && x.a < 4;
async function genPool(topic, level, key) {
  const part = async (k) => {
    try {
      const txt = await aiText(`"${topic}" mavzusida 25 ta viktorina savoli yoz. Qiyinlik: ${LVTXT[level]}. Til: mavzuda boshqa til ko‘rsatilmagan bo‘lsa, o‘zbek tilida (lotin yozuvida). Har bir savolda 4 ta javob varianti va aniq bitta to‘g‘ri javob bo‘lsin. To‘g‘ri javob 100% to‘g‘ri bo‘lsin, ishonching komil bo‘lmagan savolni yozma. ` +
        (k ? "Mavzuning kam uchraydigan jihatlaridan tanla. " : "") + `Faqat JSON qaytar: {"savollar":[{"q":"savol","o":["A","B","C","D"],"a":0}]}, a to‘g‘ri javobning 0 dan 3 gacha raqami.`, key);
      return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)).savollar || [];
    } catch (e) { console.error("AI xatosi:", e.message); genPool.err = genPool.err || e.message; return []; }
  };
  const out = [], seen = new Set();
  for (const x of (await Promise.all([part(0), part(1)])).flat()) if (okQ(x) && !seen.has(x.q)) { seen.add(x.q); out.push({ t: topic, q: x.q, o: x.o, a: x.a }); }
  return out;
}
const bankPool = () => QUESTIONS.map((x) => ({ t: TOPICS[x.t], l: x.l, q: x.q, o: x.o, a: x.a }));
const pick = (r, pool) => pool.map((x) => ({ x, s: (x.l != null ? Math.abs(x.l - r.level) : 0) + Math.random() * 1.5 })).sort((a, b) => a.s - b.s).slice(0, r.n)
  .map(({ x }) => { const idx = shuffle([0, 1, 2, 3]); return { t: x.t, q: x.q, o: idx.map((k) => x.o[k]), a: idx.indexOf(x.a) }; });

/* ---------- O‘yin mantig‘i ---------- */
const avgMs = (p) => (p.res.length ? p.res.reduce((s, x) => s + x.ms, 0) / p.res.length : 0);
const newPlayer = (id, name) => ({ id, name, qs: null, i: 0, score: 0, correct: 0, res: [], done: false, started: false, qStart: 0, viol: 0, kicked: false });
function record(r, p, i, k) {
  const q = p.qs[i], real = Date.now() - p.qStart, el = Math.min(real, r.secs * 1000), ok = k === q.a && real <= (r.secs + 2) * 1000;
  if (ok) { p.score += 100 + Math.round(((r.secs * 1000 - el) / (r.secs * 1000)) * 50); p.correct++; }
  p.res.push({ q: q.q, t: q.t, ok, ms: k < 0 ? r.secs * 1000 : el, right: q.o[q.a], chosen: k >= 0 ? q.o[k] : null });
  p.i++; p.qStart = 0; if (p.i >= r.n) p.done = true;
}
function current(r, p) {
  while (!p.done && p.qStart && Date.now() - p.qStart > (r.secs + 1.5) * 1000) record(r, p, p.i, -1);
  if (p.done) return null; if (!p.qStart) p.qStart = Date.now(); return p.qs[p.i];
}
function classStats(ps) {
  const res = ps.flatMap((p) => p.res); if (!res.length) return "Statistika uchun ma’lumot yo‘q.";
  const asked = {}; res.forEach((x) => { const a = (asked[x.q] ||= { n: 0, bad: 0 }); a.n++; if (!x.ok) a.bad++; });
  const hard = Object.entries(asked).filter(([, a]) => a.n >= 2 && a.bad > 0).sort((a, b) => b[1].bad / b[1].n - a[1].bad / a[1].n).slice(0, 5);
  const weak = ps.filter((p) => p.res.length && pct(p.correct, p.res.length) < 50).map((p) => p.name);
  let t = `📊 Sinf statistikasi\nIshtirokchilar: ${ps.length} ta\nO‘rtacha ball: ${Math.round(ps.reduce((s, p) => s + p.score, 0) / ps.length)}\nTo‘g‘ri javoblar: ${pct(res.filter((x) => x.ok).length, res.length)}%\nO‘rtacha javob vaqti: ${fmt(res.reduce((s, x) => s + x.ms, 0) / res.length)} soniya\nVaqtida javob bermaganlar: ${res.filter((x) => x.chosen === null).length} ta savol`;
  if (hard.length) t += "\n\nEng ko‘p xato qilingan savollar:\n" + hard.map(([q, a]) => `• ${q}\n  ${pct(a.bad, a.n)}% xato (${a.bad}/${a.n})`).join("\n");
  if (weak.length) t += `\n\nYordam kerak bo‘lishi mumkin (50% dan kam): ${weak.join(", ")}`;
  return t;
}
async function finishRoom(r) {
  if (r.status === "done") return;
  const ps = Object.values(await hall("pl:" + r.code)), ok = ps.filter((p) => !p.kicked).sort((a, b) => b.score - a.score || b.correct - a.correct || avgMs(a) - avgMs(b));
  let c = 0; ok.forEach((p) => { p.coins = p.viol > 0 ? 0 : c < 3 && p.score > 0 ? COINS[c++] : REST; }); // qoidani buzganlarga tanga yo‘q
  await Promise.all(ok.filter((p) => p.coins > 0).map(async (p) => { const x = J(await R("HGET", "roster", String(p.id))); if (x) { x.coins = (x.coins || 0) + p.coins; await R("HSET", "roster", String(p.id), JSON.stringify(x)); } }));
  const row = (p) => ({ uid: p.id, name: p.name, score: p.score, correct: p.correct, ms: Math.round(avgMs(p)), coins: p.coins || 0, viol: p.viol, kicked: p.kicked });
  r.rk = [...ok.map(row), ...ps.filter((p) => p.kicked).map(row)]; r.stats = classStats(ok); r.status = "done"; await sr(r);
}
async function tView(r) {
  const ps = Object.values(await hall("pl:" + r.code));
  const v = { state: r.status, code: r.code, topic: r.topic || "Aralash", level: LV[r.level], secs: r.secs, n: r.n, note: r.note, group: r.group,
    players: ps.map((p) => ({ name: p.name, done: p.done, i: p.i, viol: p.viol, kicked: p.kicked })) };
  if (r.status === "done") { v.ranking = r.rk; v.stats = r.stats; } return v;
}
async function appState(r, p) {
  const base = { name: p.name, code: r.code, n: r.n, secs: r.secs, topic: r.topic || "Aralash", viol: p.viol };
  if (p.kicked) return { ...base, state: "kicked" };
  if (r.status === "lobby") return { ...base, state: "lobby" };
  if (r.status === "playing") {
    if (!p.qs) p.qs = pick(r, J(await R("GET", "pool:" + r.code)) || []);
    if (p.done) return { ...base, state: "waiting" };
    if (!p.started) return { ...base, state: "ready" };
    const q = current(r, p); if (!q) return { ...base, state: "waiting" };
    return { ...base, state: "play", i: p.i, q: q.q, o: q.o, left: Math.max(0, r.secs - (Date.now() - p.qStart) / 1000) };
  }
  const rk = r.rk || [], good = rk.filter((x) => !x.kicked), me = good.findIndex((x) => x.uid === p.id), mine = rk.find((x) => x.uid === p.id);
  return { ...base, state: "done", ranking: good.slice(0, 10).map((x) => ({ name: x.name, score: x.score, coins: x.coins, me: x.uid === p.id })),
    my: { rank: me + 1, total: good.length, score: p.score, correct: p.correct, avgMs: Math.round(avgMs(p)), coins: mine?.coins || 0, review: p.res.map((x) => ({ q: x.q, ok: x.ok, right: x.right, chosen: x.chosen })) } };
}

/* ---------- Amallar ---------- */
const rl = async () => ({ list: Object.entries(await hall("roster")).map(([id, v]) => ({ id, ...v })) });
const T = (f) => async (c, j) => ((await isT(c.uid)) ? f(c, j) : { error: "Ruxsat yo‘q" });
const P = (f) => async (c, j) => {
  const code = String(j.code || ""); if (!code) return { state: "none" };
  const [rs, ps] = await PL([["GET", "room:" + code], ["HGET", "pl:" + code, String(c.uid)]]), r = J(rs), p = J(ps);
  if (!r || !p) return { state: "none" };
  if (c.web && p.tok !== c.web.tok) return { state: "none" };
  const out = await f(r, p, j); if (JSON.stringify(p) !== ps) await sp(code, p); return out;
};
const myRoom = async (c) => { const code = await R("GET", "tr:" + c.uid); return code ? gr(code) : null; };
const A = {
  me: async (c) => ({ teacher: await isT(c.uid), reg: J(await R("HGET", "roster", String(c.uid))), ai: !!(await gkey()), code: (await R("GET", "wh:" + c.uid)) || "" }),
  tlogin: async (c, j) => { if (j.password !== PASS) return { error: "Parol noto‘g‘ri" }; await R("SADD", "teachers", String(c.uid)); return { teacher: true }; },
  apply: async (c, j) => {
    const name = String(j.name || "").trim().slice(0, 40), phone = String(j.phone || "").replace(/[^\d+]/g, "").slice(0, 16);
    if (name.length < 2) return { error: "Ism va familiyangizni yozing" };
    if (phone.replace(/\D/g, "").length < 7) return { error: "Telefon raqamingizni to‘liq yozing" };
    const old = J(await R("HGET", "roster", String(c.uid))); if (old?.status === "ok") return { reg: old };
    const reg = { name, phone, status: "pending", group: "", at: Date.now() }; await R("HSET", "roster", String(c.uid), JSON.stringify(reg));
    await Promise.all(((await R("SMEMBERS", "teachers")) || []).map((t) => say(Number(t), `🔔 Yangi ariza: ${name}, ${phone}`, openBtn(c.base))));
    return { reg };
  },
  roster: T(() => rl()),
  decide: T(async (c, j) => { const x = J(await R("HGET", "roster", String(j.id))); if (x) { x.status = j.ok ? "ok" : "no"; await R("HSET", "roster", String(j.id), JSON.stringify(x)); if (/^\d+$/.test(String(j.id))) await say(Number(j.id), j.ok ? "✅ Arizangiz qabul qilindi! Endi o‘yinlarga kod bilan kira olasiz." : "❌ Arizangiz rad etildi.", j.ok ? openBtn(c.base) : {}); } return rl(); }),
  setgroup: T(async (c, j) => { const x = J(await R("HGET", "roster", String(j.id))); if (x) { x.group = String(j.group || "").trim().slice(0, 30); await R("HSET", "roster", String(j.id), JSON.stringify(x)); } return rl(); }),
  remove: T(async (c, j) => { await R("HDEL", "roster", String(j.id)); return rl(); }),
  setkey: T(async (c, j) => { const k = String(j.key || "").trim(); await R("SET", "cfg", JSON.stringify({ gkey: k })); return { ai: !!k }; }),
  create: T(async (c, j) => {
    const topic = String(j.topic || "").trim().slice(0, 80), level = Math.min(2, Math.max(0, Number(j.level) || 0)), secs = Math.min(120, Math.max(5, Number(j.secs) || 20)), key = await gkey();
    let pool = [], note = "";
    if (topic && key) { genPool.err = ""; pool = await genPool(topic, level, key); if (pool.length < 5) { pool = []; note = "Sun’iy intellekt ishlamadi" + (genPool.err ? ": " + String(genPool.err).slice(0, 160) : "") + ". Tayyor baza ishlatilmoqda."; } }
    else if (topic) note = "API kalit kiritilmagan, tayyor savollar bazasi (aralash mavzu) ishlatilmoqda.";
    const bank = !pool.length; if (bank) pool = bankPool();
    let code; do { code = String(Math.floor(10000 + Math.random() * 90000)); } while (await R("EXISTS", "room:" + code));
    const r = { code, teacher: c.uid, topic: bank ? "" : topic, level, secs, n: Math.min(N, pool.length), group: String(j.group || ""), status: "lobby", note };
    await Promise.all([sr(r), R("SET", "pool:" + code, JSON.stringify(pool), "EX", TTL), R("SET", "tr:" + c.uid, code, "EX", TTL)]);
    return tView(r);
  }),
  tstate: T(async (c) => { const r = await myRoom(c); return r ? tView(r) : { state: "none" }; }),
  start: T(async (c) => { const r = await myRoom(c); if (r && r.status === "lobby" && Object.keys(await hall("pl:" + r.code)).length) { r.status = "playing"; await sr(r); } return r ? tView(r) : { state: "none" }; }),
  finish: T(async (c) => { const r = await myRoom(c); if (r) await finishRoom(r); return r ? tView(r) : { state: "none" }; }),
  reset: T(async (c) => { await R("DEL", "tr:" + c.uid); return { state: "none" }; }),
  join: async (c, j) => {
    const reg = J(await R("HGET", "roster", String(c.uid)));
    if (reg?.status !== "ok") return { error: "Avval ariza yuboring va o‘qituvchi tasdiqlashini kuting" };
    const r = await gr(String(j.code || "")); if (!r) return { error: "Bunday kod topilmadi" };
    let p = J(await R("HGET", "pl:" + r.code, String(c.uid)));
    if (!p && r.status === "done") return { error: "Bu o‘yin tugagan" };
    if (!p && r.group && reg.group !== r.group) return { error: `Bu o‘yin “${r.group}” guruhi uchun` };
    if (!p) { p = newPlayer(c.uid, reg.name); if (r.status === "playing") p.qs = pick(r, J(await R("GET", "pool:" + r.code)) || []); await PL([["HSET", "pl:" + r.code, String(c.uid), JSON.stringify(p)], ["EXPIRE", "pl:" + r.code, TTL]]); }
    await R("SET", "wh:" + c.uid, r.code, "EX", TTL);
    const out = await appState(r, p); if (JSON.stringify(p) !== JSON.stringify(J(await R("HGET", "pl:" + r.code, String(c.uid))))) await sp(r.code, p); return out;
  },
  state: P((r, p) => appState(r, p)),
  addstudents: T(async (c, j) => {
    const names = String(j.names || "").split(/\r?\n/).map((x) => x.trim().slice(0, 40)).filter((x) => x.length >= 2).slice(0, 200); if (!names.length) return { error: "Ismlarni yozing" };
    const group = String(j.group || "").trim().slice(0, 30), args = [];
    for (const name of names) args.push("m" + crypto.randomBytes(5).toString("hex"), JSON.stringify({ name, phone: "", status: "ok", group, at: Date.now(), web: true }));
    await R("HSET", "roster", ...args); return rl();
  }),
  wlist: async (c, j) => {
    const r = await gr(String(j.code || "")); if (!r) return { error: "Bunday kod topilmadi" }; if (r.status === "done") return { error: "Bu o‘yin tugagan" };
    const [ro, pl] = await Promise.all([hall("roster"), hall("pl:" + r.code)]);
    return { group: r.group || "", list: Object.entries(ro).filter(([, v]) => v.status === "ok" && (!r.group || v.group === r.group)).map(([id, v]) => ({ id, name: v.name, taken: !!pl[id] })).sort((a, b) => a.name.localeCompare(b.name)) };
  },
  wjoin: async (c, j) => {
    const r = await gr(String(j.code || "")); if (!r || r.status === "done") return { error: "O‘yin topilmadi yoki tugagan" };
    const pid = String(j.pid || ""), reg = J(await R("HGET", "roster", pid));
    if (!reg || reg.status !== "ok" || (r.group && reg.group !== r.group)) return { error: "Ro‘yxatda bunday o‘quvchi yo‘q" };
    const p = newPlayer(pid, reg.name); p.tok = crypto.randomBytes(12).toString("hex");
    if (r.status === "playing") p.qs = pick(r, J(await R("GET", "pool:" + r.code)) || []);
    if ((await R("HSETNX", "pl:" + r.code, pid, JSON.stringify(p))) !== 1) return { error: "Bu ism band. Boshqasini tanlang" };
    await R("EXPIRE", "pl:" + r.code, TTL);
    return { ...(await appState(r, p)), tok: p.tok, pid };
  },
  rating: async (c) => {
    const all = Object.entries(await hall("roster")).filter(([, v]) => v.status === "ok"), t = await isT(c.uid);
    if (!t && !all.some(([id]) => id === String(c.uid))) return { error: "Ruxsat yo‘q" };
    return { list: all.map(([id, v]) => ({ name: v.name, group: v.group || "", coins: v.coins || 0, me: id === String(c.uid) })).sort((a, b) => b.coins - a.coins || a.name.localeCompare(b.name)) };
  },
  notes: async (c) => { const reg = J(await R("HGET", "roster", String(c.uid))), all = J(await R("GET", "notes")) || []; return { list: all.filter((x) => !x.group || x.group === reg?.group) }; },
  tnotes: T(async () => ({ list: J(await R("GET", "notes")) || [] })),
  announce: T(async (c, j) => {
    const text = String(j.text || "").trim().slice(0, 500); if (text.length < 2) return { error: "Xabar matnini yozing" };
    const all = J(await R("GET", "notes")) || []; all.unshift({ text, group: String(j.group || ""), at: Date.now() });
    await R("SET", "notes", JSON.stringify(all.slice(0, 30))); return { list: all.slice(0, 30) };
  }),
  leave: async (c) => { await R("DEL", "wh:" + c.uid); return { state: "none" }; },
  begin: P((r, p) => { if (r.status === "playing" && !p.done && !p.kicked) p.started = true; return appState(r, p); }),
  answer: P((r, p, j) => {
    if (r.status === "playing" && p.started && !p.done && p.qs && p.i === j.i && Number.isInteger(j.k) && j.k >= -1 && j.k < 4) { if (!p.qStart) p.qStart = Date.now(); record(r, p, j.i, j.k); }
    return appState(r, p);
  }),
  viol: P((r, p) => { if (r.status === "playing" && p.started && !p.done) { p.viol++; if (p.viol >= 2) { p.kicked = true; p.done = true; } } return appState(r, p); })
};

export default async function handler(req, res) {
  const u = new URL(req.url, "http://x"), a = u.searchParams.get("a"), j = req.body && typeof req.body === "object" ? req.body : {};
  const base = E.PUBLIC_URL || "https://" + req.headers.host, out = (o, c = 200) => res.status(c).json(o);
  try {
    if (!TOKEN || !PASS || !RU) return out({ error: "BOT_TOKEN, TEACHER_PASSWORD yoki Redis ulanmagan" }, 500);
    if (a === "setup") {
      if (u.searchParams.get("p") !== PASS) return out({ error: "parol noto‘g‘ri" }, 403);
      return out({ base, webhook: await tg("setWebhook", { url: `${base}/api?a=hook&s=${HOOK}`, allowed_updates: ["message"] }),
        menu: await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "🎄 O‘yin", web_app: { url: base } } }) });
    }
    if (a === "hook") {
      if (u.searchParams.get("s") !== HOOK) return out({}, 403);
      if (j.message) await say(j.message.chat.id, "🎄 Yangi yil viktorinasiga xush kelibsiz!\nO‘yinni ochish uchun tugmani bosing.", openBtn(base));
      return out({ ok: true });
    }
    const fn = A[a]; if (!fn) return out({ error: "yo‘q" }, 404);
    let c;
    if (a === "wlist" || a === "wjoin") c = { base };
    else if (j.wpid && j.wtok) { if (!["state", "begin", "answer", "viol"].includes(a)) return out({ error: "auth" }, 401); c = { uid: String(j.wpid), base, web: { tok: String(j.wtok) } }; }
    else { const user = authUser(j.initData); if (!user) return out({ error: "auth" }, 401); c = { uid: user.id, base }; }
    out(await fn(c, j));
  } catch (e) { console.error(e); out({ error: "xato" }, 400); }
}