// 사우나 7일 알림 (GitHub Actions에서 매일 저녁 7시 실행: .github/workflows/sauna-nudge.yml)
// 마지막 사우나 인증(또는 같이 간 친구로 태그)에서 7일·14일·21일…이 지난 사람에게만 각자 푸시.
// 한 번도 인증 안 한 사람과 설정에서 끈 사람(members.nudgeOff)은 제외. DRY_RUN=1 이면 보내지 않고 인원만 출력.
const admin = require("firebase-admin");
admin.initializeApp({ credential: admin.credential.cert(require(process.env.SA_FILE)) });
const db = admin.firestore();
const APP_URL = "https://joonchilly.github.io/CHOWOL/";
const DRY = process.env.DRY_RUN === "1";
let sent = 0;
async function send(uids, title, body, hash, tag) {
  uids = [...new Set(uids)].filter(Boolean);
  if (!uids.length) return;
  const tokens = [];
  for (let i = 0; i < uids.length; i += 10) {
    const s = await db.collection("pushTokens").where("uid", "in", uids.slice(i, i + 10)).get();
    s.forEach((d) => tokens.push(d.id));
  }
  sent++;
  if (DRY || !tokens.length) return;
  const res = await admin.messaging().sendEachForMulticast({
    tokens,
    data: { title, body: body || "", url: APP_URL + (hash || ""), tag: tag || "" },
    webpush: { headers: { Urgency: "high", TTL: "86400" } }
  });
  const dead = [];
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (!r.success && (c === "messaging/registration-token-not-registered" || c === "messaging/invalid-registration-token" || c === "messaging/invalid-argument")) dead.push(tokens[i]);
  });
  await Promise.all(dead.map((t) => db.doc("pushTokens/" + t).delete()));
}

function weekStartKST(ts) {
  const k = new Date(ts + 9 * 3600000); // 한국 시간 기준 날짜
  const day = (k.getUTCDay() + 6) % 7;
  return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() - day) - 9 * 3600000;
}
const DAY = 86400000;
const NUDGE = [
  ["🧖 사우나 간 지 {d}일째예요", "{crew} 슬슬 땀 뺄 타이밍이에요. 오늘 저녁 어때요?"],
  ["🔥 사우나 열정, 식고 있나요?", "마지막 인증이 {d}일 전이에요. {crew} 돌판에 물 한 바가지 부어 줄 사람!"],
  ["🧊 냉탕이 {name}님을 기다려요", "{d}일 동안 땀 한 방울 없었어요. {crew} 이번 주엔 꼭 가요."],
  ["♨️ {name}님, 초월할 시간이에요", "사우나 안 간 지 {d}일. {crew} 카톡으로 크루 모아 볼까요?"]
];
(async () => {
  const now = Date.now();
  const last = {}; // uid → 마지막 사우나 시각
  const mark = (uid, ts) => { if (uid && ts && (!last[uid] || ts > last[uid])) last[uid] = ts; };
  const take = (d) => { mark(d.author, d.ts); (d.with || []).forEach((u) => mark(u, d.ts)); };
  (await db.collection("sauna").get()).forEach((x) => take(x.data()));
  (await db.collection("posts").where("sauna", "!=", null).get()).forEach((x) => { const d = x.data(); take({ author: d.author, ts: d.ts, with: (d.sauna && d.sauna.with) || [] }); });
  const members = (await db.collection("members").get()).docs;
  // 이번 주(월요일부터) 다녀온 크루 수: 알림 문구에 사용
  const ws = weekStartKST(now);
  const wentThisWeek = members.filter((m) => last[m.id] && last[m.id] >= ws).length;
  const crew = wentThisWeek ? "이번 주 벌써 크루 " + wentThisWeek + "명이 다녀왔어요." : "이번 주 아직 아무도 안 갔어요.";
  for (const m of members) {
    const md = m.data() || {};
    if (md.nudgeOff || !last[m.id]) continue;
    const days = Math.floor((now - last[m.id]) / DAY);
    if (days < 7) continue;
    // 같은 공백 기간에는 7일마다 한 번만 (7, 14, 21일째…)
    const step = Math.floor(days / 7);
    const ref = db.doc("nudges/" + m.id);
    const prev = (await ref.get()).data() || {};
    if (prev.last === last[m.id] && prev.step >= step) continue;
    const name = md.nick || md.authName || "친구";
    const [t, b] = NUDGE[(step - 1) % NUDGE.length];
    const fill = (x) => x.replace("{d}", days).replace("{name}", name).replace("{crew}", crew);
    await send([m.id], fill(t), fill(b), "#home", "nudge");
    if (!DRY) await ref.set({ last: last[m.id], step, sentAt: now });
  }
  // 공개 저장소라 이름은 남기지 않고 인원만 기록
  console.log((DRY ? "[연습] " : "") + "확인 " + members.length + "명 · 알림 대상 " + sent + "명");
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
