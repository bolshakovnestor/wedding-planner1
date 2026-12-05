// Весільний планер — єдина серверна точка входу.
// Ізоляція: функція працює ТІЛЬКИ з таблицями wed_* і бакетом wedding-files.
// Користувачі — власні (wed_users), не Supabase Auth; токен підписаний секретом з wed_config.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-wed-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const BUCKET = "wedding-files";
const MODEL_SMART = "claude-sonnet-5-5";
const MODEL_FAST = "claude-haiku-5-5";
const PRICES: Record<string, [number, number]> = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10] };
const MONTHLY_LIMIT_USD = 5;

// ---------- токени ----------
let secretCache: string | null = null;
async function secret() {
  if (secretCache) return secretCache;
  const { data } = await db.from("wed_config").select("value").eq("key", "token_secret").single();
  secretCache = data!.value;
  return secretCache!;
}
const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(await secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
async function makeToken(uid: string) {
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ uid, exp: Date.now() + 120 * 864e5 })));
  return `${payload}.${await hmac(payload)}`;
}
async function readToken(tok: string | null) {
  if (!tok || !tok.includes(".")) return null;
  const [payload, sig] = tok.split(".");
  if ((await hmac(payload)) !== sig) return null;
  const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  if (!p.uid || p.exp < Date.now()) return null;
  const { data } = await db.from("wed_users").select("id,username,display_name,color").eq("id", p.uid).maybeSingle();
  return data;
}

// ---------- дозволені поля ----------
const COLS: Record<string, string[]> = {
  wed_items: ["kind", "category", "title", "status", "price_total", "currency", "address", "lat", "lng", "url", "links", "contact", "notes", "card", "tags", "rating", "due_date", "done", "image_path", "sort", "archived"],
  wed_guests: ["side", "name", "relation", "group_name", "phone", "plus_ones", "kids", "status", "table_no", "notes"],
  wed_settings: ["wedding_date", "city", "guests_est", "budget", "currency", "notes"],
};
const pick = (table: string, row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row || {}).filter(([k]) => COLS[table].includes(k)));

const KIND_UA: Record<string, string> = { venue: "локацію", vendor: "підрядника", reel: "рілз", reference: "референс", wish: "побажання", task: "задачу" };
async function log(uid: string, action: string, entity: string, entity_id: string | null, summary: string) {
  await db.from("wed_activity").insert({ user_id: uid, action, entity, entity_id, summary });
}

// ---------- Claude ----------
type Tool = { name: string; description: string; input_schema: Record<string, unknown> };
async function claude(uid: string, task: string, model: string, system: string, user: string | any[], maxTokens = 3000, tool?: Tool): Promise<any> {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("Немає ANTHROPIC_API_KEY у секретах Supabase");
  const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0);
  const { data: used } = await db.from("wed_ai_usage").select("cost_usd").gte("created_at", start.toISOString());
  const spent = (used || []).reduce((s, r) => s + Number(r.cost_usd), 0);
  if (spent >= MONTHLY_LIMIT_USD) throw new Error(`Ліміт ШІ на місяць ($${MONTHLY_LIMIT_USD}) вичерпано`);
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: maxTokens, system: tool ? `${system}\n\nОбов'язково виклич інструмент ${tool.name} рівно один раз; жодного тексту поза ним.` : system, messages: [{ role: "user", content: user }],
      ...(tool ? { tools: [tool], tool_choice: { type: "auto" } } : {}) }),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`Claude API: ${out?.error?.message || res.status}`);
  const u = out.usage || {};
  const [pi, po] = PRICES[model] || [2, 10];
  await db.from("wed_ai_usage").insert({
    user_id: uid, task, model, input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0,
    cost_usd: ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6,
  });
  if (tool) {
    const tu = (out.content || []).find((c: { type: string }) => c.type === "tool_use");
    if (!tu) {
      const t = (out.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
      try { return parseJSON(t); } catch (_) { throw new Error("ШІ не повернув картку, спробуй ще раз"); }
    }
    if (out.stop_reason === "max_tokens") throw new Error("Відповідь ШІ обрізалась — текст задовгий, спробуй ще раз");
    return tu.input;
  }
  return (out.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
}
const S_ = (d = "") => ({ type: ["string", "null"], description: d });
const A_ = (d = "") => ({ type: "array", items: { type: "string" }, description: d });
const CARD_TOOL: Tool = {
  name: "save_card", description: "Зберегти структуровану картку пропозиції",
  input_schema: {
    type: "object",
    properties: {
      title: S_("назва"), category: S_("категорія"), summary: S_("2-3 речення — головне про пропозицію"),
      address: S_("адреса або null"), contacts: S_("контакти або null"), capacity: S_("місткість/обсяг або null"),
      prices: { type: "array", items: { type: "object", properties: { name: { type: "string" }, amount: { type: ["number", "null"] }, unit: S_(), note: S_() }, required: ["name"] } },
      estimate: { type: "object", properties: { total: { type: ["number", "null"] }, currency: { type: "string" }, breakdown: A_("кроки розрахунку з числами"), assumptions: A_("припущення") }, required: ["total"] },
      deposit: S_(), included: A_(), not_included: A_(), conditions: A_(), pros: A_(), cons: A_(), questions: A_(), tags: A_(),
    },
    required: ["title", "summary", "prices", "estimate", "included", "not_included", "conditions", "pros", "cons", "questions"],
  },
};
const REEL_TOOL: Tool = {
  name: "save_idea", description: "Зберегти ідею з рілза",
  input_schema: {
    type: "object",
    properties: { ok: { type: "boolean", description: "false, якщо з опису ідею не зрозуміти" }, title: S_(), idea: S_(), category: S_(), how: S_(), tags: A_() },
    required: ["ok"],
  },
};
function parseJSON(text: string) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("ШІ повернув не JSON");
  return JSON.parse(m[0]);
}

const CARD_SCHEMA = `{
  "title": "назва",
  "category": "категорія (для підрядника: Фотограф, Відеограф, Ведучий, Музика/DJ, Декор і флористика, Торт і солодке, Кейтеринг, Транспорт, Сукня, Костюм, Обручки, Макіяж і зачіска, Поліграфія, Інше; для локації: Ресторан, Садиба/котедж, Шатро/просто неба, Банкетна зала, Інше)",
  "summary": "2-3 речення — головне про пропозицію",
  "address": "адреса або null",
  "contacts": "телефони/месенджери/імена або null",
  "capacity": "місткість/обсяг (текстом) або null",
  "prices": [{"name": "позиція", "amount": 0, "unit": "за особу|за подію|за годину|за шт|інше", "note": "уточнення"}],
  "estimate": {"total": 0, "currency": "UAH", "breakdown": ["рядок розрахунку з числами"], "assumptions": ["припущення"]},
  "deposit": "умови передоплати або null",
  "included": ["що входить"],
  "not_included": ["що треба окремо"],
  "conditions": ["важливі умови: години, корковий збір, обмеження, штрафи, дедлайни"],
  "pros": ["сильні сторони"],
  "cons": ["слабкі сторони / ризики"],
  "questions": ["що ще уточнити"],
  "tags": ["короткі теги"]
}`;

function cardSystem(settings: Record<string, unknown>) {
  return `Ти — помічник з планування весілля Вікусі й Нестора (Україна). Дата весілля: ${settings.wedding_date || "не визначено"}, місто: ${settings.city || "—"}, орієнтовно гостей: ${settings.guests_est || "—"}, валюта: ${settings.currency || "UAH"}.
Твоє завдання — зробити структуровану картку пропозиції лише з наданих фактів. Нічого не вигадуй: якщо даних немає — null або порожній масив, а відсутнє винеси в "questions".
Кошторис "estimate.total" рахуй для заявленої кількості гостей і дати, лише з цін у тексті; кожен крок розрахунку — у breakdown з числами; усе неочевидне — в assumptions. Якщо ціни невідомі — total = null.
Пиши стисло: кожен пункт списку — до 15 слів, у кожному списку не більше 7 пунктів, breakdown — до 8 рядків. Відповідай українською. Заповни картку через інструмент save_card за такою структурою:
${CARD_SCHEMA}`;
}

async function getSettings() {
  const { data } = await db.from("wed_settings").select("*").eq("id", 1).single();
  return data || {};
}

function notesText(notes: Array<{ by_name?: string; at?: string; text: string }>) {
  return (notes || []).map((n) => `[${(n.at || "").slice(0, 10)} ${n.by_name || ""}] ${n.text}`).join("\n\n");
}

// ---------- рілзи ----------
async function fetchReelMeta(url: string) {
  const meta: Record<string, string> = {};
  try {
    if (/tiktok\.com/i.test(url)) {
      const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
      if (r.ok) {
        const j = await r.json();
        meta.title = j.title || ""; meta.author = j.author_name || ""; meta.thumb = j.thumbnail_url || "";
      }
    }
    if (!meta.title) {
      const r = await fetch(url, { headers: { "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Accept-Language": "uk,en;q=0.8" }, redirect: "follow" });
      const html = (await r.text()).slice(0, 400000);
      const og = (p: string) => {
        const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]+content=["']([^"']*)["']`, "i")) ||
          html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${p}["']`, "i"));
        return m ? m[1].replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))) : "";
      };
      meta.title = meta.title || og("og:title");
      meta.description = og("og:description") || og("description");
      meta.thumb = meta.thumb || og("og:image");
    }
  } catch (_) { /* мережа/блокування — покладемося на текст користувача */ }
  return meta;
}

// ---------- геокодування ----------
async function geocode(q: string) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=uk&q=${encodeURIComponent(q)}`, {
    headers: { "User-Agent": "wedding-planner-vn/1.0 (personal use)" },
  });
  if (!r.ok) return null;
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lng: +j[0].lon, display: j[0].display_name } : null;
}


// ---------- пошук локації в інтернеті (Instagram/Google/сайти) ----------
const LOC_TOOL: Tool = {
  name: "save_location", description: "Зберегти знайдене розташування закладу",
  input_schema: {
    type: "object",
    properties: {
      found: { type: "boolean" }, name: S_("назва закладу"), address: S_("повна адреса: вулиця, номер, населений пункт, область"),
      lat: { type: ["number", "null"] }, lng: { type: ["number", "null"] },
      source: S_("звідки взято адресу (URL)"), note: S_("коротко: наскільки впевнений, що це саме цей заклад"),
    },
    required: ["found"],
  },
};
async function locate(uid: string, item: any, settings: any) {
  const key = Deno.env.get("ANTHROPIC_API_KEY")!;
  const handle = String(item.url || "").match(/instagram\.com\/([A-Za-z0-9_.]+)/i)?.[1];
  let ig = "";
  if (item.url) { const m = await fetchReelMeta(item.url); ig = [m.title, m.description].filter(Boolean).join(" | "); }
  const ctx = [`Назва: ${item.title}`, item.category && `Тип: ${item.category}`, item.url && `Посилання: ${item.url}`, handle && `Instagram: @${handle}`,
    ig && `Опис профілю: ${ig}`, item.contact && `Контакт: ${item.contact}`, `Місто/регіон весілля: ${settings.city || "Івано-Франківськ"}`,
    `Листування з закладом (може містити адресу):\n${notesText(item.notes).slice(0, 3000)}`].filter(Boolean).join("\n");
  const system = `Ти знаходиш точне розташування весільного закладу чи підрядника в Україні. Пошукай в інтернеті (Instagram-профіль, Google Maps, сайт, Facebook, каталоги) за назвою, ніком в Instagram і містом. Перевір, що знайдене — саме цей заклад (назва/нік збігаються). Не вигадуй: якщо не знайшов адресу, found=false. Координати давай лише якщо вони прямо є в джерелі (наприклад, у посиланні Google Maps). Наприкінці обов'язково виклич save_location рівно один раз.`;
  const tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }, LOC_TOOL];
  const messages: any[] = [{ role: "user", content: ctx }];
  let out: any = null, searches = 0;
  for (let step = 0; step < 4; step++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL_SMART, max_tokens: 2500, system, tools, messages }),
    });
    out = await res.json();
    if (!res.ok) throw new Error(`Claude API: ${out?.error?.message || res.status}`);
    const u = out.usage || {}; searches += u.server_tool_use?.web_search_requests || 0;
    const [pi, po] = PRICES[MODEL_SMART];
    await db.from("wed_ai_usage").insert({ user_id: uid, task: "locate", model: MODEL_SMART, input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0,
      cost_usd: ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6 + (u.server_tool_use?.web_search_requests || 0) * 0.01 });
    const tu = (out.content || []).find((c: any) => c.type === "tool_use" && c.name === "save_location");
    if (tu) return { ...tu.input, searches };
    if (out.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: out.content }); continue; }
    messages.push({ role: "assistant", content: out.content }, { role: "user", content: "Виклич save_location з тим, що знайшов (або found=false)." });
  }
  return { found: false, searches };
}

// кілька спроб: повна адреса → без індексу → вулиця+село → село+область; Nominatim, потім Photon
async function photon(q: string) {
  try {
    const r = await fetch(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`);
    if (!r.ok) return null;
    const f = (await r.json()).features?.[0];
    return f ? { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], display: f.properties?.name || "" } : null;
  } catch (_) { return null; }
}
async function geocodeSmart(addr: string) {
  const clean = addr.replace(/\b\d{5}\b/g, "").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
  const parts = clean.split(",").map((x) => x.trim()).filter(Boolean);
  const settlement = parts.find((x) => /^(с\.|смт|м\.|село|місто)/i.test(x));
  const oblast = parts.find((x) => /област/i.test(x));
  const street = parts.find((x) => /^(вул|вулиця|просп|пров|пл\.)/i.test(x));
  const num = parts.find((x) => /^\d+[а-яa-z]?$/i.test(x));
  const strip = (x?: string) => (x || "").replace(/^(с\.|смт|м\.|село|місто)\s*/i, "");
  const exact = [clean, [street && street + (num ? " " + num : ""), strip(settlement), oblast].filter(Boolean).join(", ")];
  for (const q of exact) { const g = await geocode(q) || await photon(q); if (g) return { ...g, approx: false }; }
  if (settlement) {
    const q = [strip(settlement), oblast || "Україна"].join(", ");
    const g = await geocode(q) || await photon(q); if (g) return { ...g, approx: true };
  }
  return null;
}

// ---------- обробник ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let body: Record<string, any> = {};
  try { body = await req.json(); } catch (_) { /* */ }

  try {
    // ВХІД
    if (body.action === "login") {
      const uname = String(body.username || "").trim().toLowerCase();
      const since = new Date(Date.now() - 15 * 60e3).toISOString();
      const { count } = await db.from("wed_activity").select("id", { count: "exact", head: true })
        .eq("action", "login_fail").eq("entity_id", uname).gte("created_at", since);
      if ((count || 0) >= 8) return json({ error: "Забагато спроб. Спробуй через 15 хвилин." }, 429);
      const { data } = await db.rpc("wed_login", { p_username: uname, p_password: String(body.password || "") });
      const u = data?.[0];
      if (!u) {
        await db.from("wed_activity").insert({ action: "login_fail", entity: "auth", entity_id: uname, summary: "невдала спроба входу" });
        return json({ error: "Невірне ім'я або пароль" }, 401);
      }
      return json({ token: await makeToken(u.id), user: u });
    }

    const me = await readToken(req.headers.get("x-wed-token"));
    if (!me) return json({ error: "AUTH" }, 401);
    const uid = me.id;

    switch (body.action) {
      case "load": {
        const [items, guests, settings, users, activity, usage] = await Promise.all([
          db.from("wed_items").select("*").eq("archived", false).order("sort").order("created_at", { ascending: false }),
          db.from("wed_guests").select("*").order("created_at"),
          getSettings(),
          db.from("wed_users").select("id,username,display_name,color"),
          db.from("wed_activity").select("*").neq("action", "login_fail").order("created_at", { ascending: false }).limit(150),
          db.from("wed_ai_usage").select("cost_usd,created_at").gte("created_at", new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()),
        ]);
        const paths = (items.data || []).map((i) => i.image_path).filter(Boolean);
        let urls: Record<string, string> = {};
        if (paths.length) {
          const { data } = await db.storage.from(BUCKET).createSignedUrls(paths, 60 * 60 * 24);
          urls = Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
        }
        return json({
          me, items: (items.data || []).map((i) => ({ ...i, image_url: i.image_path ? urls[i.image_path] || null : null })),
          guests: guests.data || [], settings, users: users.data || [], activity: activity.data || [],
          ai_spent: (usage.data || []).reduce((s, r) => s + Number(r.cost_usd), 0),
        });
      }

      case "save": {
        const table = body.table;
        if (!COLS[table]) return json({ error: "bad table" }, 400);
        const row = pick(table, body.row);
        if (table === "wed_settings") {
          await db.from("wed_settings").update({ ...row, updated_by: uid, updated_at: new Date().toISOString() }).eq("id", 1);
          await log(uid, "update", "settings", "1", "оновив(ла) налаштування весілля");
          return json({ ok: true });
        }
        const label = table === "wed_guests" ? `гостя «${row.name ?? ""}»` : `${KIND_UA[String(row.kind)] || "запис"} «${row.title ?? ""}»`;
        if (body.id) {
          const { data: old } = await db.from(table).select("*").eq("id", body.id).single();
          const { data, error } = await db.from(table).update({ ...row, updated_by: uid, updated_at: new Date().toISOString() }).eq("id", body.id).select("*").single();
          if (error) throw error;
          const changed = Object.keys(row).filter((k) => JSON.stringify(old?.[k]) !== JSON.stringify(row[k]));
          if (changed.length) {
            const name = table === "wed_guests" ? `гостя «${data.name}»` : `${KIND_UA[data.kind] || "запис"} «${data.title}»`;
            const what = changed.includes("status") ? ` → статус «${({ idea: "Ідея", contacted: "Написали", offer: "Є пропозиція", shortlist: "У фіналі", chosen: "Обрали", rejected: "Відмова", planned: "Під питанням", invited: "Запрошено", confirmed: "Буде", maybe: "Можливо", declined: "Не буде" } as Record<string, string>)[data.status] || data.status}»` : changed.includes("notes") ? " (нова відповідь/нотатка)" : "";
            await log(uid, row.archived ? "delete" : "update", table, body.id, `змінив(ла) ${name}${what}`);
          }
          return json({ row: data });
        }
        const { data, error } = await db.from(table).insert({ ...row, created_by: uid, updated_by: uid }).select("*").single();
        if (error) throw error;
        await log(uid, "create", table, data.id, `додав(ла) ${label}`);
        return json({ row: data });
      }

      case "delete": {
        const table = body.table;
        if (!["wed_items", "wed_guests"].includes(table)) return json({ error: "bad table" }, 400);
        const { data: old } = await db.from(table).select("*").eq("id", body.id).single();
        if (table === "wed_items") {
          await db.from(table).update({ archived: true, updated_by: uid, updated_at: new Date().toISOString() }).eq("id", body.id);
        } else {
          await db.from(table).delete().eq("id", body.id);
        }
        const name = table === "wed_guests" ? `гостя «${old?.name}»` : `${KIND_UA[old?.kind] || "запис"} «${old?.title}»`;
        await log(uid, "delete", table, body.id, `видалив(ла) ${name}`);
        return json({ ok: true });
      }

      case "restore": {
        await db.from("wed_items").update({ archived: false, updated_by: uid }).eq("id", body.id);
        const { data } = await db.from("wed_items").select("kind,title").eq("id", body.id).single();
        await log(uid, "update", "wed_items", body.id, `відновив(ла) ${KIND_UA[data?.kind] || "запис"} «${data?.title}»`);
        return json({ ok: true });
      }

      case "upload_url": {
        const ext = String(body.ext || "jpg").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "jpg";
        const path = `refs/${crypto.randomUUID()}.${ext}`;
        const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error) throw error;
        return json({ path, token: data.token, signedUrl: data.signedUrl });
      }

      case "geocode": {
        const g = await geocodeSmart(String(body.q || ""));
        return json({ result: g });
      }

      // ШІ: картка з відповідей/умов (нова або перерахунок)
      case "ai_card": {
        const settings = await getSettings();
        const { data: item } = body.id ? await db.from("wed_items").select("*").eq("id", body.id).single() : { data: null };
        const raw = [item ? notesText(item.notes) : "", body.text || ""].filter(Boolean).join("\n\n");
        if (!raw.trim()) return json({ error: "Немає тексту умов/відповідей" }, 400);
        const kind = item?.kind || body.kind || "venue";
        const txt = await claude(uid, "card", MODEL_SMART, cardSystem(settings),
          `Тип: ${kind === "venue" ? "локація" : "підрядник"}\nНазва (якщо відома): ${item?.title || body.title || "—"}\nПосилання: ${item?.url || body.url || "—"}\n\nВідповіді, умови, листування:\n${raw}`, 16000, CARD_TOOL);
        const card = txt;
        let patch: Record<string, unknown> = { card, updated_by: uid, updated_at: new Date().toISOString() };
        if (card.estimate?.total != null) patch.price_total = card.estimate.total;
        if (card.address && !item?.address) patch.address = card.address;
        if (card.contacts && !item?.contact) patch.contact = card.contacts;
        if (card.category && !item?.category) patch.category = card.category;
        if (card.address && !(item?.lat)) {
          const g = await geocodeSmart(card.address) || await geocode(`${card.address}, ${settings.city || ""}`);
          if (g) patch = { ...patch, lat: g.lat, lng: g.lng };
        }
        if (item) {
          const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
          await log(uid, "ai", "wed_items", item.id, `оновив(ла) ШІ-картку «${item.title}»`);
          return json({ row: data });
        }
        return json({ card, patch });
      }

      // ШІ: змінити картку промптом
      case "ai_locate": {
        const settings = await getSettings();
        const { data: item } = await db.from("wed_items").select("*").eq("id", body.id).single();
        const r = await locate(uid, item, settings);
        if (!r.found || !(r.address || (r.lat && r.lng))) return json({ error: "Не знайшов адресу в інтернеті. Впиши її вручну в «Редагувати» або постав точку на карті." }, 404);
        let pt: any = r.address ? await geocodeSmart(r.address) : null;
        const inUA = (a: number, b: number) => a > 44 && a < 53 && b > 22 && b < 41;
        if ((!pt || pt.approx) && r.lat && r.lng && inUA(r.lat, r.lng)) pt = { lat: r.lat, lng: r.lng, approx: false };
        const patch: Record<string, unknown> = { address: r.address || item.address, updated_by: uid, updated_at: new Date().toISOString() };
        if (pt) { patch.lat = pt.lat; patch.lng = pt.lng; }
        const links = [...(item.links || [])]; if (r.source && !links.includes(r.source) && r.source !== item.url) links.push(r.source);
        patch.links = links;
        const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
        await log(uid, "ai", "wed_items", item.id, `ШІ знайшов адресу «${item.title}»: ${r.address || "координати"}`);
        return json({ row: data, located: !!pt, approx: !!pt?.approx, address: r.address, note: r.note, source: r.source });
      }

      case "ai_edit": {
        const settings = await getSettings();
        const { data: item } = await db.from("wed_items").select("*").eq("id", body.id).single();
        const txt = await claude(uid, "edit", MODEL_SMART, cardSystem(settings) + `\n\nТобі дадуть поточну картку, первинні відповіді та інструкцію. Онови картку згідно з інструкцією (нові факти, знижки, зміни кількості гостей тощо), перерахуй estimate. Поверни ПОВНУ оновлену картку.`,
          `Поточна картка:\n${JSON.stringify(item.card || {}, null, 1)}\n\nПервинні відповіді:\n${notesText(item.notes)}\n\nІНСТРУКЦІЯ від ${me.display_name}: ${body.prompt}`, 16000, CARD_TOOL);
        const card = txt;
        const notes = [...(item.notes || []), { by: uid, by_name: me.display_name, at: new Date().toISOString(), text: `✎ ${body.prompt}`, prompt: true }];
        const patch: Record<string, unknown> = { card, notes, updated_by: uid, updated_at: new Date().toISOString() };
        if (card.estimate?.total != null) patch.price_total = card.estimate.total;
        const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
        await log(uid, "ai", "wed_items", item.id, `змінив(ла) картку «${item.title}» промптом: ${String(body.prompt).slice(0, 80)}`);
        return json({ row: data });
      }

      // ШІ: рілз/тікток → головна ідея
      case "ai_reel": {
        // id — повторний аналіз існуючого рілза; frames — кадри/скріни з рілза (jpeg base64), зняті в браузері
        const { data: old } = body.id ? await db.from("wed_items").select("*").eq("id", body.id).single() : { data: null };
        const url = String(body.url ?? old?.url ?? "").trim();
        const extra = String(body.text || "").trim();
        const frames: string[] = (Array.isArray(body.frames) ? body.frames : []).filter((f: unknown) => typeof f === "string" && f.length < 600000).slice(0, 8);
        const meta: Record<string, string> = url ? await fetchReelMeta(url) : {};
        // обкладинка TikTok/OG як ще один кадр
        if (meta.thumb && frames.length < 8) {
          try { const r = await fetch(meta.thumb); if (r.ok && (r.headers.get("content-type") || "").includes("image")) {
            const b = new Uint8Array(await r.arrayBuffer()); if (b.length < 1.5e6) { let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); frames.unshift(btoa(bin)); } } } catch (_) { /* */ }
        }
        const prevNotes = old ? notesText(old.notes) : "";
        const source = [meta.title && `Заголовок: ${meta.title}`, meta.author && `Автор: ${meta.author}`, meta.description && `Опис: ${meta.description}`, prevNotes && `Попередні нотатки:\n${prevNotes}`, extra && `Від нас: ${extra}`].filter(Boolean).join("\n");
        let r: any = { ok: false };
        if (source || frames.length) {
          const content: any[] = frames.map((f) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f } }));
          content.push({ type: "text", text: `Посилання: ${url || "—"}\n${source || "(опису немає — суди з кадрів)"}${frames.length ? `\n\nВище ${frames.length} кадр(и) з цього відео по порядку.` : ""}` });
          r = await claude(uid, "reel", frames.length ? MODEL_SMART : MODEL_FAST,
            `Ти допомагаєш Вікусі й Нестору збирати ідеї для весілля з рілзів/тіктоків. Тобі дають кадри з відео (якщо є), опис і нотатки. Уважно розглянь кадри: що показано, який декор, поза, локація, прийом зйомки, текст на екрані. Визнач головну весільну ідею. Не вигадуй того, чого не видно і не написано. Якщо ідею зрозуміти неможливо — ok=false. Відповідай українською через інструмент save_idea. Поля: ok; title — коротка назва ідеї до 6 слів; idea — головна ідея 1-3 речення, конкретно (що саме видно); category — одне з: Декор, Фото/відео, Сукня і образ, Церемонія, Банкет і меню, Розваги, Музика, Торт, Запрошення, Подарунки гостям, Організація, Інше; how — як застосувати у нас, 1 речення; tags — 2-4 теги.`,
            content, 1500, REEL_TOOL).catch((e: Error) => ({ ok: false, err: e.message }));
        }
        const understood = r.ok !== false && !!r.idea;
        // перший кадр — мініатюра в картці
        let image_path = old?.image_path || null;
        const firstUser = (Array.isArray(body.frames) ? body.frames : [])[0];
        if (typeof firstUser === "string" && !image_path) {
          const bytes = Uint8Array.from(atob(firstUser), (c) => c.charCodeAt(0));
          const path = `reels/${crypto.randomUUID()}.jpg`;
          const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg" });
          if (!up.error) image_path = path;
        }
        const notes = [...(old?.notes || []), ...(extra ? [{ by: uid, by_name: me.display_name, at: new Date().toISOString(), text: extra }] : [])];
        const row: Record<string, unknown> = {
          kind: "reel", url: url || null, image_path, notes, updated_by: uid, updated_at: new Date().toISOString(),
          title: understood ? (r.title || "Ідея") : (old?.title || (extra ? extra.slice(0, 60) : "Рілз без опису")),
          category: understood ? (r.category || "Інше") : (old?.category || "Інше"),
          card: { ...(old?.card || {}), ...(understood ? { idea: r.idea, how: r.how, pending: false } : { pending: true }),
            thumb: old?.card?.thumb || meta.thumb || null, author: meta.author || old?.card?.author || null,
            source_text: (meta.description || meta.title || old?.card?.source_text || "").slice(0, 600), frames_seen: frames.length },
          tags: understood ? (r.tags || []) : (old?.tags || []),
        };
        let data;
        if (old) { ({ data } = await db.from("wed_items").update(row).eq("id", old.id).select("*").single()); }
        else {
          const ins = await db.from("wed_items").insert({ ...row, status: "idea", created_by: uid }).select("*").single();
          if (ins.error) throw ins.error; data = ins.data;
          await log(uid, "create", "wed_items", data.id, `додав(ла) рілз «${data.title}»`);
        }
        if (old && understood) await log(uid, "ai", "wed_items", old.id, `ШІ розібрав рілз «${data.title}»`);
        return json({ row: data, understood });
      }

      // ШІ: порівняння вибраних карток
      case "ai_compare": {
        const settings = await getSettings();
        const { data: items } = await db.from("wed_items").select("title,category,price_total,address,card,notes,status").in("id", body.ids || []);
        const txt = await claude(uid, "compare", MODEL_SMART,
          `Ти — прискіпливий помічник з планування весілля (дата ${settings.wedding_date}, гостей ~${settings.guests_est}, бюджет ${settings.budget || "не задано"} ${settings.currency}). Порівняй варіанти тільки за фактами з карток. Українською, коротко, без води. Формат markdown:
**Висновок:** який варіант і чому (1-2 речення)
**Ціна за наші умови:** список
**Ключові відмінності:** 3-6 пунктів
**Ризики/що уточнити перед вибором:** пункти`,
          JSON.stringify((items || []).map((i) => ({ ...i, notes: notesText(i.notes).slice(0, 3000) })), null, 1), 1500);
        return json({ text: txt });
      }

      default:
        return json({ error: "unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: (e as Error).message || String(e) }, 500);
  }
});
