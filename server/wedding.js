// supabase/functions/wedding/index.ts
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
var cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-wed-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
var json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
var db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false }
});
var BUCKET = "wedding-files";
var MODEL_SMART = "claude-sonnet-5-5";
var MODEL_FAST = "claude-haiku-5-5";
var PRICES = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10] };
var MONTHLY_LIMIT_USD = 5;
var secretCache = null;
async function secret() {
  if (secretCache) return secretCache;
  const { data } = await db.from("wed_config").select("value").eq("key", "token_secret").single();
  secretCache = data.value;
  return secretCache;
}
var b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(await secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
async function makeToken(uid) {
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ uid, exp: Date.now() + 120 * 864e5 })));
  return `${payload}.${await hmac(payload)}`;
}
async function readToken(tok) {
  if (!tok || !tok.includes(".")) return null;
  const [payload, sig] = tok.split(".");
  if (await hmac(payload) !== sig) return null;
  const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  if (!p.uid || p.exp < Date.now()) return null;
  const { data } = await db.from("wed_users").select("id,username,display_name,color").eq("id", p.uid).maybeSingle();
  return data;
}
var COLS = {
  wed_items: ["kind", "category", "title", "status", "price_total", "currency", "address", "lat", "lng", "url", "links", "contact", "notes", "card", "tags", "rating", "due_date", "done", "image_path", "sort", "archived"],
  wed_guests: ["side", "name", "relation", "group_name", "phone", "plus_ones", "kids", "status", "table_no", "notes"],
  wed_settings: ["wedding_date", "city", "guests_est", "budget", "currency", "notes"]
};
var pick = (table, row) => Object.fromEntries(Object.entries(row || {}).filter(([k]) => COLS[table].includes(k)));
var KIND_UA = { venue: "\u043B\u043E\u043A\u0430\u0446\u0456\u044E", vendor: "\u043F\u0456\u0434\u0440\u044F\u0434\u043D\u0438\u043A\u0430", reel: "\u0440\u0456\u043B\u0437", reference: "\u0440\u0435\u0444\u0435\u0440\u0435\u043D\u0441", wish: "\u043F\u043E\u0431\u0430\u0436\u0430\u043D\u043D\u044F", task: "\u0437\u0430\u0434\u0430\u0447\u0443" };
async function log(uid, action, entity, entity_id, summary) {
  await db.from("wed_activity").insert({ user_id: uid, action, entity, entity_id, summary });
}
async function claude(uid, task, model, system, user, maxTokens = 3e3, tool) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("\u041D\u0435\u043C\u0430\u0454 ANTHROPIC_API_KEY \u0443 \u0441\u0435\u043A\u0440\u0435\u0442\u0430\u0445 Supabase");
  const start = /* @__PURE__ */ new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const { data: used } = await db.from("wed_ai_usage").select("cost_usd").gte("created_at", start.toISOString());
  const spent = (used || []).reduce((s, r) => s + Number(r.cost_usd), 0);
  if (spent >= MONTHLY_LIMIT_USD) throw new Error(`\u041B\u0456\u043C\u0456\u0442 \u0428\u0406 \u043D\u0430 \u043C\u0456\u0441\u044F\u0446\u044C ($${MONTHLY_LIMIT_USD}) \u0432\u0438\u0447\u0435\u0440\u043F\u0430\u043D\u043E`);
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: tool ? `${system}

\u041E\u0431\u043E\u0432'\u044F\u0437\u043A\u043E\u0432\u043E \u0432\u0438\u043A\u043B\u0438\u0447 \u0456\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 ${tool.name} \u0440\u0456\u0432\u043D\u043E \u043E\u0434\u0438\u043D \u0440\u0430\u0437; \u0436\u043E\u0434\u043D\u043E\u0433\u043E \u0442\u0435\u043A\u0441\u0442\u0443 \u043F\u043E\u0437\u0430 \u043D\u0438\u043C.` : system,
      messages: [{ role: "user", content: user }],
      ...tool ? { tools: [tool], tool_choice: { type: "auto" } } : {}
    })
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`Claude API: ${out?.error?.message || res.status}`);
  const u = out.usage || {};
  const [pi, po] = PRICES[model] || [2, 10];
  await db.from("wed_ai_usage").insert({
    user_id: uid,
    task,
    model,
    input_tokens: u.input_tokens || 0,
    output_tokens: u.output_tokens || 0,
    cost_usd: ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6
  });
  if (tool) {
    const tu = (out.content || []).find((c) => c.type === "tool_use");
    if (!tu) {
      const t = (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
      try {
        return parseJSON(t);
      } catch (_) {
        throw new Error("\u0428\u0406 \u043D\u0435 \u043F\u043E\u0432\u0435\u0440\u043D\u0443\u0432 \u043A\u0430\u0440\u0442\u043A\u0443, \u0441\u043F\u0440\u043E\u0431\u0443\u0439 \u0449\u0435 \u0440\u0430\u0437");
      }
    }
    if (out.stop_reason === "max_tokens") throw new Error("\u0412\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u044C \u0428\u0406 \u043E\u0431\u0440\u0456\u0437\u0430\u043B\u0430\u0441\u044C \u2014 \u0442\u0435\u043A\u0441\u0442 \u0437\u0430\u0434\u043E\u0432\u0433\u0438\u0439, \u0441\u043F\u0440\u043E\u0431\u0443\u0439 \u0449\u0435 \u0440\u0430\u0437");
    return tu.input;
  }
  return (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
}
var S_ = (d = "") => ({ type: ["string", "null"], description: d });
var A_ = (d = "") => ({ type: "array", items: { type: "string" }, description: d });
var CARD_TOOL = {
  name: "save_card",
  description: "\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0441\u0442\u0440\u0443\u043A\u0442\u0443\u0440\u043E\u0432\u0430\u043D\u0443 \u043A\u0430\u0440\u0442\u043A\u0443 \u043F\u0440\u043E\u043F\u043E\u0437\u0438\u0446\u0456\u0457",
  input_schema: {
    type: "object",
    properties: {
      title: S_("\u043D\u0430\u0437\u0432\u0430"),
      category: S_("\u043A\u0430\u0442\u0435\u0433\u043E\u0440\u0456\u044F"),
      summary: S_("2-3 \u0440\u0435\u0447\u0435\u043D\u043D\u044F \u2014 \u0433\u043E\u043B\u043E\u0432\u043D\u0435 \u043F\u0440\u043E \u043F\u0440\u043E\u043F\u043E\u0437\u0438\u0446\u0456\u044E"),
      address: S_("\u0430\u0434\u0440\u0435\u0441\u0430 \u0430\u0431\u043E null"),
      contacts: S_("\u043A\u043E\u043D\u0442\u0430\u043A\u0442\u0438 \u0430\u0431\u043E null"),
      capacity: S_("\u043C\u0456\u0441\u0442\u043A\u0456\u0441\u0442\u044C/\u043E\u0431\u0441\u044F\u0433 \u0430\u0431\u043E null"),
      prices: { type: "array", items: { type: "object", properties: { name: { type: "string" }, amount: { type: ["number", "null"] }, unit: S_(), note: S_() }, required: ["name"] } },
      estimate: { type: "object", properties: { total: { type: ["number", "null"] }, currency: { type: "string" }, breakdown: A_("\u043A\u0440\u043E\u043A\u0438 \u0440\u043E\u0437\u0440\u0430\u0445\u0443\u043D\u043A\u0443 \u0437 \u0447\u0438\u0441\u043B\u0430\u043C\u0438"), assumptions: A_("\u043F\u0440\u0438\u043F\u0443\u0449\u0435\u043D\u043D\u044F") }, required: ["total"] },
      deposit: S_(),
      included: A_(),
      not_included: A_(),
      conditions: A_(),
      pros: A_(),
      cons: A_(),
      questions: A_(),
      tags: A_()
    },
    required: ["title", "summary", "prices", "estimate", "included", "not_included", "conditions", "pros", "cons", "questions"]
  }
};
var REEL_TOOL = {
  name: "save_idea",
  description: "\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0456\u0434\u0435\u044E \u0437 \u0440\u0456\u043B\u0437\u0430",
  input_schema: {
    type: "object",
    properties: { ok: { type: "boolean", description: "false, \u044F\u043A\u0449\u043E \u0437 \u043E\u043F\u0438\u0441\u0443 \u0456\u0434\u0435\u044E \u043D\u0435 \u0437\u0440\u043E\u0437\u0443\u043C\u0456\u0442\u0438" }, title: S_(), idea: S_(), category: S_(), how: S_(), tags: A_() },
    required: ["ok"]
  }
};
function parseJSON(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("\u0428\u0406 \u043F\u043E\u0432\u0435\u0440\u043D\u0443\u0432 \u043D\u0435 JSON");
  return JSON.parse(m[0]);
}
var CARD_SCHEMA = `{
  "title": "\u043D\u0430\u0437\u0432\u0430",
  "category": "\u043A\u0430\u0442\u0435\u0433\u043E\u0440\u0456\u044F (\u0434\u043B\u044F \u043F\u0456\u0434\u0440\u044F\u0434\u043D\u0438\u043A\u0430: \u0424\u043E\u0442\u043E\u0433\u0440\u0430\u0444, \u0412\u0456\u0434\u0435\u043E\u0433\u0440\u0430\u0444, \u0412\u0435\u0434\u0443\u0447\u0438\u0439, \u041C\u0443\u0437\u0438\u043A\u0430/DJ, \u0414\u0435\u043A\u043E\u0440 \u0456 \u0444\u043B\u043E\u0440\u0438\u0441\u0442\u0438\u043A\u0430, \u0422\u043E\u0440\u0442 \u0456 \u0441\u043E\u043B\u043E\u0434\u043A\u0435, \u041A\u0435\u0439\u0442\u0435\u0440\u0438\u043D\u0433, \u0422\u0440\u0430\u043D\u0441\u043F\u043E\u0440\u0442, \u0421\u0443\u043A\u043D\u044F, \u041A\u043E\u0441\u0442\u044E\u043C, \u041E\u0431\u0440\u0443\u0447\u043A\u0438, \u041C\u0430\u043A\u0456\u044F\u0436 \u0456 \u0437\u0430\u0447\u0456\u0441\u043A\u0430, \u041F\u043E\u043B\u0456\u0433\u0440\u0430\u0444\u0456\u044F, \u0406\u043D\u0448\u0435; \u0434\u043B\u044F \u043B\u043E\u043A\u0430\u0446\u0456\u0457: \u0420\u0435\u0441\u0442\u043E\u0440\u0430\u043D, \u0421\u0430\u0434\u0438\u0431\u0430/\u043A\u043E\u0442\u0435\u0434\u0436, \u0428\u0430\u0442\u0440\u043E/\u043F\u0440\u043E\u0441\u0442\u043E \u043D\u0435\u0431\u0430, \u0411\u0430\u043D\u043A\u0435\u0442\u043D\u0430 \u0437\u0430\u043B\u0430, \u0406\u043D\u0448\u0435)",
  "summary": "2-3 \u0440\u0435\u0447\u0435\u043D\u043D\u044F \u2014 \u0433\u043E\u043B\u043E\u0432\u043D\u0435 \u043F\u0440\u043E \u043F\u0440\u043E\u043F\u043E\u0437\u0438\u0446\u0456\u044E",
  "address": "\u0430\u0434\u0440\u0435\u0441\u0430 \u0430\u0431\u043E null",
  "contacts": "\u0442\u0435\u043B\u0435\u0444\u043E\u043D\u0438/\u043C\u0435\u0441\u0435\u043D\u0434\u0436\u0435\u0440\u0438/\u0456\u043C\u0435\u043D\u0430 \u0430\u0431\u043E null",
  "capacity": "\u043C\u0456\u0441\u0442\u043A\u0456\u0441\u0442\u044C/\u043E\u0431\u0441\u044F\u0433 (\u0442\u0435\u043A\u0441\u0442\u043E\u043C) \u0430\u0431\u043E null",
  "prices": [{"name": "\u043F\u043E\u0437\u0438\u0446\u0456\u044F", "amount": 0, "unit": "\u0437\u0430 \u043E\u0441\u043E\u0431\u0443|\u0437\u0430 \u043F\u043E\u0434\u0456\u044E|\u0437\u0430 \u0433\u043E\u0434\u0438\u043D\u0443|\u0437\u0430 \u0448\u0442|\u0456\u043D\u0448\u0435", "note": "\u0443\u0442\u043E\u0447\u043D\u0435\u043D\u043D\u044F"}],
  "estimate": {"total": 0, "currency": "UAH", "breakdown": ["\u0440\u044F\u0434\u043E\u043A \u0440\u043E\u0437\u0440\u0430\u0445\u0443\u043D\u043A\u0443 \u0437 \u0447\u0438\u0441\u043B\u0430\u043C\u0438"], "assumptions": ["\u043F\u0440\u0438\u043F\u0443\u0449\u0435\u043D\u043D\u044F"]},
  "deposit": "\u0443\u043C\u043E\u0432\u0438 \u043F\u0435\u0440\u0435\u0434\u043E\u043F\u043B\u0430\u0442\u0438 \u0430\u0431\u043E null",
  "included": ["\u0449\u043E \u0432\u0445\u043E\u0434\u0438\u0442\u044C"],
  "not_included": ["\u0449\u043E \u0442\u0440\u0435\u0431\u0430 \u043E\u043A\u0440\u0435\u043C\u043E"],
  "conditions": ["\u0432\u0430\u0436\u043B\u0438\u0432\u0456 \u0443\u043C\u043E\u0432\u0438: \u0433\u043E\u0434\u0438\u043D\u0438, \u043A\u043E\u0440\u043A\u043E\u0432\u0438\u0439 \u0437\u0431\u0456\u0440, \u043E\u0431\u043C\u0435\u0436\u0435\u043D\u043D\u044F, \u0448\u0442\u0440\u0430\u0444\u0438, \u0434\u0435\u0434\u043B\u0430\u0439\u043D\u0438"],
  "pros": ["\u0441\u0438\u043B\u044C\u043D\u0456 \u0441\u0442\u043E\u0440\u043E\u043D\u0438"],
  "cons": ["\u0441\u043B\u0430\u0431\u043A\u0456 \u0441\u0442\u043E\u0440\u043E\u043D\u0438 / \u0440\u0438\u0437\u0438\u043A\u0438"],
  "questions": ["\u0449\u043E \u0449\u0435 \u0443\u0442\u043E\u0447\u043D\u0438\u0442\u0438"],
  "tags": ["\u043A\u043E\u0440\u043E\u0442\u043A\u0456 \u0442\u0435\u0433\u0438"]
}`;
function cardSystem(settings) {
  return `\u0422\u0438 \u2014 \u043F\u043E\u043C\u0456\u0447\u043D\u0438\u043A \u0437 \u043F\u043B\u0430\u043D\u0443\u0432\u0430\u043D\u043D\u044F \u0432\u0435\u0441\u0456\u043B\u043B\u044F \u0412\u0456\u043A\u0443\u0441\u0456 \u0439 \u041D\u0435\u0441\u0442\u043E\u0440\u0430 (\u0423\u043A\u0440\u0430\u0457\u043D\u0430). \u0414\u0430\u0442\u0430 \u0432\u0435\u0441\u0456\u043B\u043B\u044F: ${settings.wedding_date || "\u043D\u0435 \u0432\u0438\u0437\u043D\u0430\u0447\u0435\u043D\u043E"}, \u043C\u0456\u0441\u0442\u043E: ${settings.city || "\u2014"}, \u043E\u0440\u0456\u0454\u043D\u0442\u043E\u0432\u043D\u043E \u0433\u043E\u0441\u0442\u0435\u0439: ${settings.guests_est || "\u2014"}, \u0432\u0430\u043B\u044E\u0442\u0430: ${settings.currency || "UAH"}.
\u0422\u0432\u043E\u0454 \u0437\u0430\u0432\u0434\u0430\u043D\u043D\u044F \u2014 \u0437\u0440\u043E\u0431\u0438\u0442\u0438 \u0441\u0442\u0440\u0443\u043A\u0442\u0443\u0440\u043E\u0432\u0430\u043D\u0443 \u043A\u0430\u0440\u0442\u043A\u0443 \u043F\u0440\u043E\u043F\u043E\u0437\u0438\u0446\u0456\u0457 \u043B\u0438\u0448\u0435 \u0437 \u043D\u0430\u0434\u0430\u043D\u0438\u0445 \u0444\u0430\u043A\u0442\u0456\u0432. \u041D\u0456\u0447\u043E\u0433\u043E \u043D\u0435 \u0432\u0438\u0433\u0430\u0434\u0443\u0439: \u044F\u043A\u0449\u043E \u0434\u0430\u043D\u0438\u0445 \u043D\u0435\u043C\u0430\u0454 \u2014 null \u0430\u0431\u043E \u043F\u043E\u0440\u043E\u0436\u043D\u0456\u0439 \u043C\u0430\u0441\u0438\u0432, \u0430 \u0432\u0456\u0434\u0441\u0443\u0442\u043D\u0454 \u0432\u0438\u043D\u0435\u0441\u0438 \u0432 "questions".
\u041A\u043E\u0448\u0442\u043E\u0440\u0438\u0441 "estimate.total" \u0440\u0430\u0445\u0443\u0439 \u0434\u043B\u044F \u0437\u0430\u044F\u0432\u043B\u0435\u043D\u043E\u0457 \u043A\u0456\u043B\u044C\u043A\u043E\u0441\u0442\u0456 \u0433\u043E\u0441\u0442\u0435\u0439 \u0456 \u0434\u0430\u0442\u0438, \u043B\u0438\u0448\u0435 \u0437 \u0446\u0456\u043D \u0443 \u0442\u0435\u043A\u0441\u0442\u0456; \u043A\u043E\u0436\u0435\u043D \u043A\u0440\u043E\u043A \u0440\u043E\u0437\u0440\u0430\u0445\u0443\u043D\u043A\u0443 \u2014 \u0443 breakdown \u0437 \u0447\u0438\u0441\u043B\u0430\u043C\u0438; \u0443\u0441\u0435 \u043D\u0435\u043E\u0447\u0435\u0432\u0438\u0434\u043D\u0435 \u2014 \u0432 assumptions. \u042F\u043A\u0449\u043E \u0446\u0456\u043D\u0438 \u043D\u0435\u0432\u0456\u0434\u043E\u043C\u0456 \u2014 total = null.
\u041F\u0438\u0448\u0438 \u0441\u0442\u0438\u0441\u043B\u043E: \u043A\u043E\u0436\u0435\u043D \u043F\u0443\u043D\u043A\u0442 \u0441\u043F\u0438\u0441\u043A\u0443 \u2014 \u0434\u043E 15 \u0441\u043B\u0456\u0432, \u0443 \u043A\u043E\u0436\u043D\u043E\u043C\u0443 \u0441\u043F\u0438\u0441\u043A\u0443 \u043D\u0435 \u0431\u0456\u043B\u044C\u0448\u0435 7 \u043F\u0443\u043D\u043A\u0442\u0456\u0432, breakdown \u2014 \u0434\u043E 8 \u0440\u044F\u0434\u043A\u0456\u0432. \u0412\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0430\u0439 \u0443\u043A\u0440\u0430\u0457\u043D\u0441\u044C\u043A\u043E\u044E. \u0417\u0430\u043F\u043E\u0432\u043D\u0438 \u043A\u0430\u0440\u0442\u043A\u0443 \u0447\u0435\u0440\u0435\u0437 \u0456\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 save_card \u0437\u0430 \u0442\u0430\u043A\u043E\u044E \u0441\u0442\u0440\u0443\u043A\u0442\u0443\u0440\u043E\u044E:
${CARD_SCHEMA}`;
}
async function getSettings() {
  const { data } = await db.from("wed_settings").select("*").eq("id", 1).single();
  return data || {};
}
function notesText(notes) {
  return (notes || []).map((n) => `[${(n.at || "").slice(0, 10)} ${n.by_name || ""}] ${n.text}`).join("\n\n");
}
async function fetchReelMeta(url) {
  const meta = {};
  try {
    if (/tiktok\.com/i.test(url)) {
      const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
      if (r.ok) {
        const j = await r.json();
        meta.title = j.title || "";
        meta.author = j.author_name || "";
        meta.thumb = j.thumbnail_url || "";
      }
    }
    if (!meta.title) {
      const r = await fetch(url, { headers: { "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Accept-Language": "uk,en;q=0.8" }, redirect: "follow" });
      const html = (await r.text()).slice(0, 4e5);
      const og = (p) => {
        const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]+content=["']([^"']*)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${p}["']`, "i"));
        return m ? m[1].replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))) : "";
      };
      meta.title = meta.title || og("og:title");
      meta.description = og("og:description") || og("description");
      meta.thumb = meta.thumb || og("og:image");
    }
  } catch (_) {
  }
  return meta;
}
async function geocode(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=uk&q=${encodeURIComponent(q)}`, {
    headers: { "User-Agent": "wedding-planner-vn/1.0 (personal use)" }
  });
  if (!r.ok) return null;
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lng: +j[0].lon, display: j[0].display_name } : null;
}
var LOC_TOOL = {
  name: "save_location",
  description: "\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0437\u043D\u0430\u0439\u0434\u0435\u043D\u0435 \u0440\u043E\u0437\u0442\u0430\u0448\u0443\u0432\u0430\u043D\u043D\u044F \u0437\u0430\u043A\u043B\u0430\u0434\u0443",
  input_schema: {
    type: "object",
    properties: {
      found: { type: "boolean" },
      name: S_("\u043D\u0430\u0437\u0432\u0430 \u0437\u0430\u043A\u043B\u0430\u0434\u0443"),
      address: S_("\u043F\u043E\u0432\u043D\u0430 \u0430\u0434\u0440\u0435\u0441\u0430: \u0432\u0443\u043B\u0438\u0446\u044F, \u043D\u043E\u043C\u0435\u0440, \u043D\u0430\u0441\u0435\u043B\u0435\u043D\u0438\u0439 \u043F\u0443\u043D\u043A\u0442, \u043E\u0431\u043B\u0430\u0441\u0442\u044C"),
      lat: { type: ["number", "null"] },
      lng: { type: ["number", "null"] },
      source: S_("\u0437\u0432\u0456\u0434\u043A\u0438 \u0432\u0437\u044F\u0442\u043E \u0430\u0434\u0440\u0435\u0441\u0443 (URL)"),
      note: S_("\u043A\u043E\u0440\u043E\u0442\u043A\u043E: \u043D\u0430\u0441\u043A\u0456\u043B\u044C\u043A\u0438 \u0432\u043F\u0435\u0432\u043D\u0435\u043D\u0438\u0439, \u0449\u043E \u0446\u0435 \u0441\u0430\u043C\u0435 \u0446\u0435\u0439 \u0437\u0430\u043A\u043B\u0430\u0434")
    },
    required: ["found"]
  }
};
async function locate(uid, item, settings) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  const handle = String(item.url || "").match(/instagram\.com\/([A-Za-z0-9_.]+)/i)?.[1];
  let ig = "";
  if (item.url) {
    const m = await fetchReelMeta(item.url);
    ig = [m.title, m.description].filter(Boolean).join(" | ");
  }
  const ctx = [
    `\u041D\u0430\u0437\u0432\u0430: ${item.title}`,
    item.category && `\u0422\u0438\u043F: ${item.category}`,
    item.url && `\u041F\u043E\u0441\u0438\u043B\u0430\u043D\u043D\u044F: ${item.url}`,
    handle && `Instagram: @${handle}`,
    ig && `\u041E\u043F\u0438\u0441 \u043F\u0440\u043E\u0444\u0456\u043B\u044E: ${ig}`,
    item.contact && `\u041A\u043E\u043D\u0442\u0430\u043A\u0442: ${item.contact}`,
    `\u041C\u0456\u0441\u0442\u043E/\u0440\u0435\u0433\u0456\u043E\u043D \u0432\u0435\u0441\u0456\u043B\u043B\u044F: ${settings.city || "\u0406\u0432\u0430\u043D\u043E-\u0424\u0440\u0430\u043D\u043A\u0456\u0432\u0441\u044C\u043A"}`,
    `\u041B\u0438\u0441\u0442\u0443\u0432\u0430\u043D\u043D\u044F \u0437 \u0437\u0430\u043A\u043B\u0430\u0434\u043E\u043C (\u043C\u043E\u0436\u0435 \u043C\u0456\u0441\u0442\u0438\u0442\u0438 \u0430\u0434\u0440\u0435\u0441\u0443):
${notesText(item.notes).slice(0, 3e3)}`
  ].filter(Boolean).join("\n");
  const system = `\u0422\u0438 \u0437\u043D\u0430\u0445\u043E\u0434\u0438\u0448 \u0442\u043E\u0447\u043D\u0435 \u0440\u043E\u0437\u0442\u0430\u0448\u0443\u0432\u0430\u043D\u043D\u044F \u0432\u0435\u0441\u0456\u043B\u044C\u043D\u043E\u0433\u043E \u0437\u0430\u043A\u043B\u0430\u0434\u0443 \u0447\u0438 \u043F\u0456\u0434\u0440\u044F\u0434\u043D\u0438\u043A\u0430 \u0432 \u0423\u043A\u0440\u0430\u0457\u043D\u0456. \u041F\u043E\u0448\u0443\u043A\u0430\u0439 \u0432 \u0456\u043D\u0442\u0435\u0440\u043D\u0435\u0442\u0456 (Instagram-\u043F\u0440\u043E\u0444\u0456\u043B\u044C, Google Maps, \u0441\u0430\u0439\u0442, Facebook, \u043A\u0430\u0442\u0430\u043B\u043E\u0433\u0438) \u0437\u0430 \u043D\u0430\u0437\u0432\u043E\u044E, \u043D\u0456\u043A\u043E\u043C \u0432 Instagram \u0456 \u043C\u0456\u0441\u0442\u043E\u043C. \u041F\u0435\u0440\u0435\u0432\u0456\u0440, \u0449\u043E \u0437\u043D\u0430\u0439\u0434\u0435\u043D\u0435 \u2014 \u0441\u0430\u043C\u0435 \u0446\u0435\u0439 \u0437\u0430\u043A\u043B\u0430\u0434 (\u043D\u0430\u0437\u0432\u0430/\u043D\u0456\u043A \u0437\u0431\u0456\u0433\u0430\u044E\u0442\u044C\u0441\u044F). \u041D\u0435 \u0432\u0438\u0433\u0430\u0434\u0443\u0439: \u044F\u043A\u0449\u043E \u043D\u0435 \u0437\u043D\u0430\u0439\u0448\u043E\u0432 \u0430\u0434\u0440\u0435\u0441\u0443, found=false. \u041A\u043E\u043E\u0440\u0434\u0438\u043D\u0430\u0442\u0438 \u0434\u0430\u0432\u0430\u0439 \u043B\u0438\u0448\u0435 \u044F\u043A\u0449\u043E \u0432\u043E\u043D\u0438 \u043F\u0440\u044F\u043C\u043E \u0454 \u0432 \u0434\u0436\u0435\u0440\u0435\u043B\u0456 (\u043D\u0430\u043F\u0440\u0438\u043A\u043B\u0430\u0434, \u0443 \u043F\u043E\u0441\u0438\u043B\u0430\u043D\u043D\u0456 Google Maps). \u041D\u0430\u043F\u0440\u0438\u043A\u0456\u043D\u0446\u0456 \u043E\u0431\u043E\u0432'\u044F\u0437\u043A\u043E\u0432\u043E \u0432\u0438\u043A\u043B\u0438\u0447 save_location \u0440\u0456\u0432\u043D\u043E \u043E\u0434\u0438\u043D \u0440\u0430\u0437.`;
  const tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }, LOC_TOOL];
  const messages = [{ role: "user", content: ctx }];
  let out = null, searches = 0;
  for (let step = 0; step < 4; step++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL_SMART, max_tokens: 2500, system, tools, messages })
    });
    out = await res.json();
    if (!res.ok) throw new Error(`Claude API: ${out?.error?.message || res.status}`);
    const u = out.usage || {};
    searches += u.server_tool_use?.web_search_requests || 0;
    const [pi, po] = PRICES[MODEL_SMART];
    await db.from("wed_ai_usage").insert({
      user_id: uid,
      task: "locate",
      model: MODEL_SMART,
      input_tokens: u.input_tokens || 0,
      output_tokens: u.output_tokens || 0,
      cost_usd: ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6 + (u.server_tool_use?.web_search_requests || 0) * 0.01
    });
    const tu = (out.content || []).find((c) => c.type === "tool_use" && c.name === "save_location");
    if (tu) return { ...tu.input, searches };
    if (out.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: out.content });
      continue;
    }
    messages.push({ role: "assistant", content: out.content }, { role: "user", content: "\u0412\u0438\u043A\u043B\u0438\u0447 save_location \u0437 \u0442\u0438\u043C, \u0449\u043E \u0437\u043D\u0430\u0439\u0448\u043E\u0432 (\u0430\u0431\u043E found=false)." });
  }
  return { found: false, searches };
}
async function photon(q) {
  try {
    const r = await fetch(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`);
    if (!r.ok) return null;
    const f = (await r.json()).features?.[0];
    return f ? { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], display: f.properties?.name || "" } : null;
  } catch (_) {
    return null;
  }
}
async function geocodeSmart(addr) {
  const clean = addr.replace(/\b\d{5}\b/g, "").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
  const parts = clean.split(",").map((x) => x.trim()).filter(Boolean);
  const settlement = parts.find((x) => /^(с\.|смт|м\.|село|місто)/i.test(x));
  const oblast = parts.find((x) => /област/i.test(x));
  const street = parts.find((x) => /^(вул|вулиця|просп|пров|пл\.)/i.test(x));
  const num = parts.find((x) => /^\d+[а-яa-z]?$/i.test(x));
  const strip = (x) => (x || "").replace(/^(с\.|смт|м\.|село|місто)\s*/i, "");
  const exact = [clean, [street && street + (num ? " " + num : ""), strip(settlement), oblast].filter(Boolean).join(", ")];
  for (const q of exact) {
    const g = await geocode(q) || await photon(q);
    if (g) return { ...g, approx: false };
  }
  if (settlement) {
    const q = [strip(settlement), oblast || "\u0423\u043A\u0440\u0430\u0457\u043D\u0430"].join(", ");
    const g = await geocode(q) || await photon(q);
    if (g) return { ...g, approx: true };
  }
  return null;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let body = {};
  try {
    body = await req.json();
  } catch (_) {
  }
  try {
    if (body.action === "login") {
      const uname = String(body.username || "").trim().toLowerCase();
      const since = new Date(Date.now() - 15 * 6e4).toISOString();
      const { count } = await db.from("wed_activity").select("id", { count: "exact", head: true }).eq("action", "login_fail").eq("entity_id", uname).gte("created_at", since);
      if ((count || 0) >= 8) return json({ error: "\u0417\u0430\u0431\u0430\u0433\u0430\u0442\u043E \u0441\u043F\u0440\u043E\u0431. \u0421\u043F\u0440\u043E\u0431\u0443\u0439 \u0447\u0435\u0440\u0435\u0437 15 \u0445\u0432\u0438\u043B\u0438\u043D." }, 429);
      const { data } = await db.rpc("wed_login", { p_username: uname, p_password: String(body.password || "") });
      const u = data?.[0];
      if (!u) {
        await db.from("wed_activity").insert({ action: "login_fail", entity: "auth", entity_id: uname, summary: "\u043D\u0435\u0432\u0434\u0430\u043B\u0430 \u0441\u043F\u0440\u043E\u0431\u0430 \u0432\u0445\u043E\u0434\u0443" });
        return json({ error: "\u041D\u0435\u0432\u0456\u0440\u043D\u0435 \u0456\u043C'\u044F \u0430\u0431\u043E \u043F\u0430\u0440\u043E\u043B\u044C" }, 401);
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
          db.from("wed_ai_usage").select("cost_usd,created_at").gte("created_at", new Date((/* @__PURE__ */ new Date()).getFullYear(), (/* @__PURE__ */ new Date()).getMonth(), 1).toISOString())
        ]);
        const paths = (items.data || []).map((i) => i.image_path).filter(Boolean);
        let urls = {};
        if (paths.length) {
          const { data } = await db.storage.from(BUCKET).createSignedUrls(paths, 60 * 60 * 24);
          urls = Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
        }
        return json({
          me,
          items: (items.data || []).map((i) => ({ ...i, image_url: i.image_path ? urls[i.image_path] || null : null })),
          guests: guests.data || [],
          settings,
          users: users.data || [],
          activity: activity.data || [],
          ai_spent: (usage.data || []).reduce((s, r) => s + Number(r.cost_usd), 0)
        });
      }
      case "save": {
        const table = body.table;
        if (!COLS[table]) return json({ error: "bad table" }, 400);
        const row = pick(table, body.row);
        if (table === "wed_settings") {
          await db.from("wed_settings").update({ ...row, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", 1);
          await log(uid, "update", "settings", "1", "\u043E\u043D\u043E\u0432\u0438\u0432(\u043B\u0430) \u043D\u0430\u043B\u0430\u0448\u0442\u0443\u0432\u0430\u043D\u043D\u044F \u0432\u0435\u0441\u0456\u043B\u043B\u044F");
          return json({ ok: true });
        }
        const label = table === "wed_guests" ? `\u0433\u043E\u0441\u0442\u044F \xAB${row.name ?? ""}\xBB` : `${KIND_UA[String(row.kind)] || "\u0437\u0430\u043F\u0438\u0441"} \xAB${row.title ?? ""}\xBB`;
        if (body.id) {
          const { data: old } = await db.from(table).select("*").eq("id", body.id).single();
          const { data: data2, error: error2 } = await db.from(table).update({ ...row, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", body.id).select("*").single();
          if (error2) throw error2;
          const changed = Object.keys(row).filter((k) => JSON.stringify(old?.[k]) !== JSON.stringify(row[k]));
          if (changed.length) {
            const name = table === "wed_guests" ? `\u0433\u043E\u0441\u0442\u044F \xAB${data2.name}\xBB` : `${KIND_UA[data2.kind] || "\u0437\u0430\u043F\u0438\u0441"} \xAB${data2.title}\xBB`;
            const what = changed.includes("status") ? ` \u2192 \u0441\u0442\u0430\u0442\u0443\u0441 \xAB${{ idea: "\u0406\u0434\u0435\u044F", contacted: "\u041D\u0430\u043F\u0438\u0441\u0430\u043B\u0438", offer: "\u0404 \u043F\u0440\u043E\u043F\u043E\u0437\u0438\u0446\u0456\u044F", shortlist: "\u0423 \u0444\u0456\u043D\u0430\u043B\u0456", chosen: "\u041E\u0431\u0440\u0430\u043B\u0438", rejected: "\u0412\u0456\u0434\u043C\u043E\u0432\u0430", planned: "\u041F\u0456\u0434 \u043F\u0438\u0442\u0430\u043D\u043D\u044F\u043C", invited: "\u0417\u0430\u043F\u0440\u043E\u0448\u0435\u043D\u043E", confirmed: "\u0411\u0443\u0434\u0435", maybe: "\u041C\u043E\u0436\u043B\u0438\u0432\u043E", declined: "\u041D\u0435 \u0431\u0443\u0434\u0435" }[data2.status] || data2.status}\xBB` : changed.includes("notes") ? " (\u043D\u043E\u0432\u0430 \u0432\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u044C/\u043D\u043E\u0442\u0430\u0442\u043A\u0430)" : "";
            await log(uid, row.archived ? "delete" : "update", table, body.id, `\u0437\u043C\u0456\u043D\u0438\u0432(\u043B\u0430) ${name}${what}`);
          }
          return json({ row: data2 });
        }
        const { data, error } = await db.from(table).insert({ ...row, created_by: uid, updated_by: uid }).select("*").single();
        if (error) throw error;
        await log(uid, "create", table, data.id, `\u0434\u043E\u0434\u0430\u0432(\u043B\u0430) ${label}`);
        return json({ row: data });
      }
      case "delete": {
        const table = body.table;
        if (!["wed_items", "wed_guests"].includes(table)) return json({ error: "bad table" }, 400);
        const { data: old } = await db.from(table).select("*").eq("id", body.id).single();
        if (table === "wed_items") {
          await db.from(table).update({ archived: true, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", body.id);
        } else {
          await db.from(table).delete().eq("id", body.id);
        }
        const name = table === "wed_guests" ? `\u0433\u043E\u0441\u0442\u044F \xAB${old?.name}\xBB` : `${KIND_UA[old?.kind] || "\u0437\u0430\u043F\u0438\u0441"} \xAB${old?.title}\xBB`;
        await log(uid, "delete", table, body.id, `\u0432\u0438\u0434\u0430\u043B\u0438\u0432(\u043B\u0430) ${name}`);
        return json({ ok: true });
      }
      case "restore": {
        await db.from("wed_items").update({ archived: false, updated_by: uid }).eq("id", body.id);
        const { data } = await db.from("wed_items").select("kind,title").eq("id", body.id).single();
        await log(uid, "update", "wed_items", body.id, `\u0432\u0456\u0434\u043D\u043E\u0432\u0438\u0432(\u043B\u0430) ${KIND_UA[data?.kind] || "\u0437\u0430\u043F\u0438\u0441"} \xAB${data?.title}\xBB`);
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
        if (!raw.trim()) return json({ error: "\u041D\u0435\u043C\u0430\u0454 \u0442\u0435\u043A\u0441\u0442\u0443 \u0443\u043C\u043E\u0432/\u0432\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0435\u0439" }, 400);
        const kind = item?.kind || body.kind || "venue";
        const txt = await claude(
          uid,
          "card",
          MODEL_SMART,
          cardSystem(settings),
          `\u0422\u0438\u043F: ${kind === "venue" ? "\u043B\u043E\u043A\u0430\u0446\u0456\u044F" : "\u043F\u0456\u0434\u0440\u044F\u0434\u043D\u0438\u043A"}
\u041D\u0430\u0437\u0432\u0430 (\u044F\u043A\u0449\u043E \u0432\u0456\u0434\u043E\u043C\u0430): ${item?.title || body.title || "\u2014"}
\u041F\u043E\u0441\u0438\u043B\u0430\u043D\u043D\u044F: ${item?.url || body.url || "\u2014"}

\u0412\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0456, \u0443\u043C\u043E\u0432\u0438, \u043B\u0438\u0441\u0442\u0443\u0432\u0430\u043D\u043D\u044F:
${raw}`,
          16e3,
          CARD_TOOL
        );
        const card = txt;
        let patch = { card, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (card.estimate?.total != null) patch.price_total = card.estimate.total;
        if (card.address && !item?.address) patch.address = card.address;
        if (card.contacts && !item?.contact) patch.contact = card.contacts;
        if (card.category && !item?.category) patch.category = card.category;
        if (card.address && !item?.lat) {
          const g = await geocodeSmart(card.address) || await geocode(`${card.address}, ${settings.city || ""}`);
          if (g) patch = { ...patch, lat: g.lat, lng: g.lng };
        }
        if (item) {
          const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
          await log(uid, "ai", "wed_items", item.id, `\u043E\u043D\u043E\u0432\u0438\u0432(\u043B\u0430) \u0428\u0406-\u043A\u0430\u0440\u0442\u043A\u0443 \xAB${item.title}\xBB`);
          return json({ row: data });
        }
        return json({ card, patch });
      }
      // ШІ: змінити картку промптом
      case "ai_locate": {
        const settings = await getSettings();
        const { data: item } = await db.from("wed_items").select("*").eq("id", body.id).single();
        const r = await locate(uid, item, settings);
        if (!r.found || !(r.address || r.lat && r.lng)) return json({ error: "\u041D\u0435 \u0437\u043D\u0430\u0439\u0448\u043E\u0432 \u0430\u0434\u0440\u0435\u0441\u0443 \u0432 \u0456\u043D\u0442\u0435\u0440\u043D\u0435\u0442\u0456. \u0412\u043F\u0438\u0448\u0438 \u0457\u0457 \u0432\u0440\u0443\u0447\u043D\u0443 \u0432 \xAB\u0420\u0435\u0434\u0430\u0433\u0443\u0432\u0430\u0442\u0438\xBB \u0430\u0431\u043E \u043F\u043E\u0441\u0442\u0430\u0432 \u0442\u043E\u0447\u043A\u0443 \u043D\u0430 \u043A\u0430\u0440\u0442\u0456." }, 404);
        let pt = r.address ? await geocodeSmart(r.address) : null;
        const inUA = (a, b) => a > 44 && a < 53 && b > 22 && b < 41;
        if ((!pt || pt.approx) && r.lat && r.lng && inUA(r.lat, r.lng)) pt = { lat: r.lat, lng: r.lng, approx: false };
        const patch = { address: r.address || item.address, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (pt) {
          patch.lat = pt.lat;
          patch.lng = pt.lng;
        }
        const links = [...item.links || []];
        if (r.source && !links.includes(r.source) && r.source !== item.url) links.push(r.source);
        patch.links = links;
        const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
        await log(uid, "ai", "wed_items", item.id, `\u0428\u0406 \u0437\u043D\u0430\u0439\u0448\u043E\u0432 \u0430\u0434\u0440\u0435\u0441\u0443 \xAB${item.title}\xBB: ${r.address || "\u043A\u043E\u043E\u0440\u0434\u0438\u043D\u0430\u0442\u0438"}`);
        return json({ row: data, located: !!pt, approx: !!pt?.approx, address: r.address, note: r.note, source: r.source });
      }
      case "ai_edit": {
        const settings = await getSettings();
        const { data: item } = await db.from("wed_items").select("*").eq("id", body.id).single();
        const txt = await claude(
          uid,
          "edit",
          MODEL_SMART,
          cardSystem(settings) + `

\u0422\u043E\u0431\u0456 \u0434\u0430\u0434\u0443\u0442\u044C \u043F\u043E\u0442\u043E\u0447\u043D\u0443 \u043A\u0430\u0440\u0442\u043A\u0443, \u043F\u0435\u0440\u0432\u0438\u043D\u043D\u0456 \u0432\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0456 \u0442\u0430 \u0456\u043D\u0441\u0442\u0440\u0443\u043A\u0446\u0456\u044E. \u041E\u043D\u043E\u0432\u0438 \u043A\u0430\u0440\u0442\u043A\u0443 \u0437\u0433\u0456\u0434\u043D\u043E \u0437 \u0456\u043D\u0441\u0442\u0440\u0443\u043A\u0446\u0456\u0454\u044E (\u043D\u043E\u0432\u0456 \u0444\u0430\u043A\u0442\u0438, \u0437\u043D\u0438\u0436\u043A\u0438, \u0437\u043C\u0456\u043D\u0438 \u043A\u0456\u043B\u044C\u043A\u043E\u0441\u0442\u0456 \u0433\u043E\u0441\u0442\u0435\u0439 \u0442\u043E\u0449\u043E), \u043F\u0435\u0440\u0435\u0440\u0430\u0445\u0443\u0439 estimate. \u041F\u043E\u0432\u0435\u0440\u043D\u0438 \u041F\u041E\u0412\u041D\u0423 \u043E\u043D\u043E\u0432\u043B\u0435\u043D\u0443 \u043A\u0430\u0440\u0442\u043A\u0443.`,
          `\u041F\u043E\u0442\u043E\u0447\u043D\u0430 \u043A\u0430\u0440\u0442\u043A\u0430:
${JSON.stringify(item.card || {}, null, 1)}

\u041F\u0435\u0440\u0432\u0438\u043D\u043D\u0456 \u0432\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0456:
${notesText(item.notes)}

\u0406\u041D\u0421\u0422\u0420\u0423\u041A\u0426\u0406\u042F \u0432\u0456\u0434 ${me.display_name}: ${body.prompt}`,
          16e3,
          CARD_TOOL
        );
        const card = txt;
        const notes = [...item.notes || [], { by: uid, by_name: me.display_name, at: (/* @__PURE__ */ new Date()).toISOString(), text: `\u270E ${body.prompt}`, prompt: true }];
        const patch = { card, notes, updated_by: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (card.estimate?.total != null) patch.price_total = card.estimate.total;
        const { data } = await db.from("wed_items").update(patch).eq("id", item.id).select("*").single();
        await log(uid, "ai", "wed_items", item.id, `\u0437\u043C\u0456\u043D\u0438\u0432(\u043B\u0430) \u043A\u0430\u0440\u0442\u043A\u0443 \xAB${item.title}\xBB \u043F\u0440\u043E\u043C\u043F\u0442\u043E\u043C: ${String(body.prompt).slice(0, 80)}`);
        return json({ row: data });
      }
      // ШІ: рілз/тікток → головна ідея
      case "ai_reel": {
        const { data: old } = body.id ? await db.from("wed_items").select("*").eq("id", body.id).single() : { data: null };
        const url = String(body.url ?? old?.url ?? "").trim();
        const extra = String(body.text || "").trim();
        const frames = (Array.isArray(body.frames) ? body.frames : []).filter((f) => typeof f === "string" && f.length < 6e5).slice(0, 8);
        const meta = url ? await fetchReelMeta(url) : {};
        if (meta.thumb && frames.length < 8) {
          try {
            const r2 = await fetch(meta.thumb);
            if (r2.ok && (r2.headers.get("content-type") || "").includes("image")) {
              const b = new Uint8Array(await r2.arrayBuffer());
              if (b.length < 15e5) {
                let bin = "";
                for (let i = 0; i < b.length; i += 32768) bin += String.fromCharCode(...b.subarray(i, i + 32768));
                frames.unshift(btoa(bin));
              }
            }
          } catch (_) {
          }
        }
        const prevNotes = old ? notesText(old.notes) : "";
        const source = [meta.title && `\u0417\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A: ${meta.title}`, meta.author && `\u0410\u0432\u0442\u043E\u0440: ${meta.author}`, meta.description && `\u041E\u043F\u0438\u0441: ${meta.description}`, prevNotes && `\u041F\u043E\u043F\u0435\u0440\u0435\u0434\u043D\u0456 \u043D\u043E\u0442\u0430\u0442\u043A\u0438:
${prevNotes}`, extra && `\u0412\u0456\u0434 \u043D\u0430\u0441: ${extra}`].filter(Boolean).join("\n");
        let r = { ok: false };
        if (source || frames.length) {
          const content = frames.map((f) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f } }));
          content.push({ type: "text", text: `\u041F\u043E\u0441\u0438\u043B\u0430\u043D\u043D\u044F: ${url || "\u2014"}
${source || "(\u043E\u043F\u0438\u0441\u0443 \u043D\u0435\u043C\u0430\u0454 \u2014 \u0441\u0443\u0434\u0438 \u0437 \u043A\u0430\u0434\u0440\u0456\u0432)"}${frames.length ? `

\u0412\u0438\u0449\u0435 ${frames.length} \u043A\u0430\u0434\u0440(\u0438) \u0437 \u0446\u044C\u043E\u0433\u043E \u0432\u0456\u0434\u0435\u043E \u043F\u043E \u043F\u043E\u0440\u044F\u0434\u043A\u0443.` : ""}` });
          r = await claude(
            uid,
            "reel",
            frames.length ? MODEL_SMART : MODEL_FAST,
            `\u0422\u0438 \u0434\u043E\u043F\u043E\u043C\u0430\u0433\u0430\u0454\u0448 \u0412\u0456\u043A\u0443\u0441\u0456 \u0439 \u041D\u0435\u0441\u0442\u043E\u0440\u0443 \u0437\u0431\u0438\u0440\u0430\u0442\u0438 \u0456\u0434\u0435\u0457 \u0434\u043B\u044F \u0432\u0435\u0441\u0456\u043B\u043B\u044F \u0437 \u0440\u0456\u043B\u0437\u0456\u0432/\u0442\u0456\u043A\u0442\u043E\u043A\u0456\u0432. \u0422\u043E\u0431\u0456 \u0434\u0430\u044E\u0442\u044C \u043A\u0430\u0434\u0440\u0438 \u0437 \u0432\u0456\u0434\u0435\u043E (\u044F\u043A\u0449\u043E \u0454), \u043E\u043F\u0438\u0441 \u0456 \u043D\u043E\u0442\u0430\u0442\u043A\u0438. \u0423\u0432\u0430\u0436\u043D\u043E \u0440\u043E\u0437\u0433\u043B\u044F\u043D\u044C \u043A\u0430\u0434\u0440\u0438: \u0449\u043E \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u043E, \u044F\u043A\u0438\u0439 \u0434\u0435\u043A\u043E\u0440, \u043F\u043E\u0437\u0430, \u043B\u043E\u043A\u0430\u0446\u0456\u044F, \u043F\u0440\u0438\u0439\u043E\u043C \u0437\u0439\u043E\u043C\u043A\u0438, \u0442\u0435\u043A\u0441\u0442 \u043D\u0430 \u0435\u043A\u0440\u0430\u043D\u0456. \u0412\u0438\u0437\u043D\u0430\u0447 \u0433\u043E\u043B\u043E\u0432\u043D\u0443 \u0432\u0435\u0441\u0456\u043B\u044C\u043D\u0443 \u0456\u0434\u0435\u044E. \u041D\u0435 \u0432\u0438\u0433\u0430\u0434\u0443\u0439 \u0442\u043E\u0433\u043E, \u0447\u043E\u0433\u043E \u043D\u0435 \u0432\u0438\u0434\u043D\u043E \u0456 \u043D\u0435 \u043D\u0430\u043F\u0438\u0441\u0430\u043D\u043E. \u042F\u043A\u0449\u043E \u0456\u0434\u0435\u044E \u0437\u0440\u043E\u0437\u0443\u043C\u0456\u0442\u0438 \u043D\u0435\u043C\u043E\u0436\u043B\u0438\u0432\u043E \u2014 ok=false. \u0412\u0456\u0434\u043F\u043E\u0432\u0456\u0434\u0430\u0439 \u0443\u043A\u0440\u0430\u0457\u043D\u0441\u044C\u043A\u043E\u044E \u0447\u0435\u0440\u0435\u0437 \u0456\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 save_idea. \u041F\u043E\u043B\u044F: ok; title \u2014 \u043A\u043E\u0440\u043E\u0442\u043A\u0430 \u043D\u0430\u0437\u0432\u0430 \u0456\u0434\u0435\u0457 \u0434\u043E 6 \u0441\u043B\u0456\u0432; idea \u2014 \u0433\u043E\u043B\u043E\u0432\u043D\u0430 \u0456\u0434\u0435\u044F 1-3 \u0440\u0435\u0447\u0435\u043D\u043D\u044F, \u043A\u043E\u043D\u043A\u0440\u0435\u0442\u043D\u043E (\u0449\u043E \u0441\u0430\u043C\u0435 \u0432\u0438\u0434\u043D\u043E); category \u2014 \u043E\u0434\u043D\u0435 \u0437: \u0414\u0435\u043A\u043E\u0440, \u0424\u043E\u0442\u043E/\u0432\u0456\u0434\u0435\u043E, \u0421\u0443\u043A\u043D\u044F \u0456 \u043E\u0431\u0440\u0430\u0437, \u0426\u0435\u0440\u0435\u043C\u043E\u043D\u0456\u044F, \u0411\u0430\u043D\u043A\u0435\u0442 \u0456 \u043C\u0435\u043D\u044E, \u0420\u043E\u0437\u0432\u0430\u0433\u0438, \u041C\u0443\u0437\u0438\u043A\u0430, \u0422\u043E\u0440\u0442, \u0417\u0430\u043F\u0440\u043E\u0448\u0435\u043D\u043D\u044F, \u041F\u043E\u0434\u0430\u0440\u0443\u043D\u043A\u0438 \u0433\u043E\u0441\u0442\u044F\u043C, \u041E\u0440\u0433\u0430\u043D\u0456\u0437\u0430\u0446\u0456\u044F, \u0406\u043D\u0448\u0435; how \u2014 \u044F\u043A \u0437\u0430\u0441\u0442\u043E\u0441\u0443\u0432\u0430\u0442\u0438 \u0443 \u043D\u0430\u0441, 1 \u0440\u0435\u0447\u0435\u043D\u043D\u044F; tags \u2014 2-4 \u0442\u0435\u0433\u0438.`,
            content,
            1500,
            REEL_TOOL
          ).catch((e) => ({ ok: false, err: e.message }));
        }
        const understood = r.ok !== false && !!r.idea;
        let image_path = old?.image_path || null;
        const firstUser = (Array.isArray(body.frames) ? body.frames : [])[0];
        if (typeof firstUser === "string" && !image_path) {
          const bytes = Uint8Array.from(atob(firstUser), (c) => c.charCodeAt(0));
          const path = `reels/${crypto.randomUUID()}.jpg`;
          const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg" });
          if (!up.error) image_path = path;
        }
        const notes = [...old?.notes || [], ...extra ? [{ by: uid, by_name: me.display_name, at: (/* @__PURE__ */ new Date()).toISOString(), text: extra }] : []];
        const row = {
          kind: "reel",
          url: url || null,
          image_path,
          notes,
          updated_by: uid,
          updated_at: (/* @__PURE__ */ new Date()).toISOString(),
          title: understood ? r.title || "\u0406\u0434\u0435\u044F" : old?.title || (extra ? extra.slice(0, 60) : "\u0420\u0456\u043B\u0437 \u0431\u0435\u0437 \u043E\u043F\u0438\u0441\u0443"),
          category: understood ? r.category || "\u0406\u043D\u0448\u0435" : old?.category || "\u0406\u043D\u0448\u0435",
          card: {
            ...old?.card || {},
            ...understood ? { idea: r.idea, how: r.how, pending: false } : { pending: true },
            thumb: old?.card?.thumb || meta.thumb || null,
            author: meta.author || old?.card?.author || null,
            source_text: (meta.description || meta.title || old?.card?.source_text || "").slice(0, 600),
            frames_seen: frames.length
          },
          tags: understood ? r.tags || [] : old?.tags || []
        };
        let data;
        if (old) {
          ({ data } = await db.from("wed_items").update(row).eq("id", old.id).select("*").single());
        } else {
          const ins = await db.from("wed_items").insert({ ...row, status: "idea", created_by: uid }).select("*").single();
          if (ins.error) throw ins.error;
          data = ins.data;
          await log(uid, "create", "wed_items", data.id, `\u0434\u043E\u0434\u0430\u0432(\u043B\u0430) \u0440\u0456\u043B\u0437 \xAB${data.title}\xBB`);
        }
        if (old && understood) await log(uid, "ai", "wed_items", old.id, `\u0428\u0406 \u0440\u043E\u0437\u0456\u0431\u0440\u0430\u0432 \u0440\u0456\u043B\u0437 \xAB${data.title}\xBB`);
        return json({ row: data, understood });
      }
      // ШІ: порівняння вибраних карток
      case "ai_compare": {
        const settings = await getSettings();
        const { data: items } = await db.from("wed_items").select("title,category,price_total,address,card,notes,status").in("id", body.ids || []);
        const txt = await claude(
          uid,
          "compare",
          MODEL_SMART,
          `\u0422\u0438 \u2014 \u043F\u0440\u0438\u0441\u043A\u0456\u043F\u043B\u0438\u0432\u0438\u0439 \u043F\u043E\u043C\u0456\u0447\u043D\u0438\u043A \u0437 \u043F\u043B\u0430\u043D\u0443\u0432\u0430\u043D\u043D\u044F \u0432\u0435\u0441\u0456\u043B\u043B\u044F (\u0434\u0430\u0442\u0430 ${settings.wedding_date}, \u0433\u043E\u0441\u0442\u0435\u0439 ~${settings.guests_est}, \u0431\u044E\u0434\u0436\u0435\u0442 ${settings.budget || "\u043D\u0435 \u0437\u0430\u0434\u0430\u043D\u043E"} ${settings.currency}). \u041F\u043E\u0440\u0456\u0432\u043D\u044F\u0439 \u0432\u0430\u0440\u0456\u0430\u043D\u0442\u0438 \u0442\u0456\u043B\u044C\u043A\u0438 \u0437\u0430 \u0444\u0430\u043A\u0442\u0430\u043C\u0438 \u0437 \u043A\u0430\u0440\u0442\u043E\u043A. \u0423\u043A\u0440\u0430\u0457\u043D\u0441\u044C\u043A\u043E\u044E, \u043A\u043E\u0440\u043E\u0442\u043A\u043E, \u0431\u0435\u0437 \u0432\u043E\u0434\u0438. \u0424\u043E\u0440\u043C\u0430\u0442 markdown:
**\u0412\u0438\u0441\u043D\u043E\u0432\u043E\u043A:** \u044F\u043A\u0438\u0439 \u0432\u0430\u0440\u0456\u0430\u043D\u0442 \u0456 \u0447\u043E\u043C\u0443 (1-2 \u0440\u0435\u0447\u0435\u043D\u043D\u044F)
**\u0426\u0456\u043D\u0430 \u0437\u0430 \u043D\u0430\u0448\u0456 \u0443\u043C\u043E\u0432\u0438:** \u0441\u043F\u0438\u0441\u043E\u043A
**\u041A\u043B\u044E\u0447\u043E\u0432\u0456 \u0432\u0456\u0434\u043C\u0456\u043D\u043D\u043E\u0441\u0442\u0456:** 3-6 \u043F\u0443\u043D\u043A\u0442\u0456\u0432
**\u0420\u0438\u0437\u0438\u043A\u0438/\u0449\u043E \u0443\u0442\u043E\u0447\u043D\u0438\u0442\u0438 \u043F\u0435\u0440\u0435\u0434 \u0432\u0438\u0431\u043E\u0440\u043E\u043C:** \u043F\u0443\u043D\u043A\u0442\u0438`,
          JSON.stringify((items || []).map((i) => ({ ...i, notes: notesText(i.notes).slice(0, 3e3) })), null, 1),
          1500
        );
        return json({ text: txt });
      }
      default:
        return json({ error: "unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: e.message || String(e) }, 500);
  }
});
