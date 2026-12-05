/* Наше весілля — Вікуся & Нестор */
(() => {
"use strict";
const CFG = window.WED_CONFIG;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtMoney = (n, cur) => n == null || n === "" || isNaN(+n) ? "—" : Math.round(+n).toLocaleString("uk-UA").replace(/,/g, " ") + " " + ({ UAH: "₴", USD: "$", EUR: "€" }[cur || S.settings.currency || "UAH"] || cur || "₴");
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("uk-UA", { day: "numeric", month: "short", year: "numeric" }) : "";
const ago = (d) => {
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return "щойно"; if (s < 3600) return Math.floor(s / 60) + " хв тому";
  if (s < 86400) return Math.floor(s / 3600) + " год тому"; if (s < 604800) return Math.floor(s / 86400) + " дн тому";
  return fmtDate(d);
};

// ---------- константи ----------
const STATUSES = [["idea", "Ідея"], ["contacted", "Написали"], ["offer", "Є пропозиція"], ["shortlist", "У фіналі"], ["chosen", "Обрали ✓"], ["rejected", "Відмова"]];
const ST = Object.fromEntries(STATUSES);
const GSTATUS = [["planned", "Під питанням"], ["invited", "Запрошено"], ["confirmed", "Буде ✓"], ["maybe", "Можливо"], ["declined", "Не буде"]];
const GST = Object.fromEntries(GSTATUS);
const VENUE_CATS = ["Ресторан", "Садиба/котедж", "Шатро/просто неба", "Банкетна зала", "Церква", "Фотолокація", "Проживання гостей", "Інше"];
const VENDOR_CATS = ["Фотограф", "Відеограф", "Ведучий", "Музика/DJ", "Декор і флористика", "Торт і солодке", "Кейтеринг", "Транспорт", "Сукня", "Костюм", "Обручки", "Макіяж і зачіска", "Поліграфія", "Інше"];
const IDEA_CATS = ["Декор", "Фото/відео", "Сукня і образ", "Церемонія", "Банкет і меню", "Розваги", "Музика", "Торт", "Запрошення", "Подарунки гостям", "Організація", "Інше"];
const KIND_ICON = { venue: "🏛️", vendor: "🤝", reel: "🎬", reference: "🖼️", wish: "💭", task: "✅" };

// ---------- стан ----------
const S = {
  token: localStorage.getItem("wed_token"), me: null, items: [], guests: [], settings: {}, users: [], activity: [], ai_spent: 0,
  tab: localStorage.getItem("wed_tab") || "home",
  sub: { venues: "list", vendors: "Усі", ideas: "reel", guests: "all", more: "budget" },
  q: "", compare: null, guestFilter: "",
};
const userById = (id) => S.users.find((u) => u.id === id);
const av = (id) => { const u = userById(id); return u ? `<span class="av" style="background:${esc(u.color)}">${esc(u.display_name[0])}</span>` : ""; };
const whoLine = (r) => {
  const c = userById(r.created_by), u = userById(r.updated_by);
  let s = `<span class="who">${av(r.created_by)}${esc(c?.display_name || "?")} · ${ago(r.created_at)}</span>`;
  if (r.updated_by && (r.updated_by !== r.created_by || new Date(r.updated_at) - new Date(r.created_at) > 60000))
    s += ` <span class="who">· змінив(ла) ${av(r.updated_by)}${esc(u?.display_name || "?")} ${ago(r.updated_at)}</span>`;
  return s;
};

// ---------- API ----------
async function api(action, payload = {}) {
  const res = await fetch(CFG.fnUrl, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: CFG.apikey, "x-wed-token": S.token || "" },
    body: JSON.stringify({ action, ...payload }),
  });
  const j = await res.json().catch(() => ({ error: "Сервер не відповів" }));
  if (res.status === 401 && j.error === "AUTH") { logout(); throw new Error("Увійди ще раз"); }
  if (!res.ok || j.error) throw new Error(j.error || res.status);
  return j;
}
let busyEl = null;
function busy(on, text = "Зачекай…") {
  if (on) { busyEl = document.createElement("div"); busyEl.className = "loading"; busyEl.innerHTML = `<div><div class="spin"></div>${esc(text)}</div>`; document.body.append(busyEl); }
  else { busyEl?.remove(); busyEl = null; }
}
function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("on"), 2600); }
async function run(fn, text) {
  busy(true, text);
  try { return await fn(); } catch (e) { toast("⚠️ " + e.message); throw e; } finally { busy(false); }
}
async function reload(quiet) {
  try {
    const d = await api("load");
    Object.assign(S, { me: d.me, items: d.items, guests: d.guests, settings: d.settings, users: d.users, activity: d.activity, ai_spent: d.ai_spent });
    if (!quiet || !$(".sheet-bg")) render();
  } catch (e) { if (!quiet) toast("⚠️ " + e.message); }
}
const save = (table, row, id) => api("save", { table, row, id });


// ---------- геокодування в браузері (сервери Supabase блокує Nominatim/Photon) ----------
async function nomi(q) {
  try { const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ua&accept-language=uk&q=${encodeURIComponent(q)}`); const j = await r.json(); return j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null; } catch (_) { return null; }
}
async function photonQ(q) {
  try { const r = await fetch(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`); const f = (await r.json()).features?.[0]; return f ? { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] } : null; } catch (_) { return null; }
}
async function geocodeSmart(addr) {
  const clean = addr.replace(/\b\d{5}\b/g, "").replace(/[ʼ’`]/g, "'").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/,\s*$/, "").trim();
  const parts = clean.split(",").map((x) => x.trim()).filter(Boolean);
  const isSet = (x) => /^(с\.|смт|м\.|село|місто|сел\.)\s*/i.test(x);
  const settlement = parts.find(isSet), oblast = parts.find((x) => /област/i.test(x));
  const street = parts.find((x) => /^(вул|вулиця|просп|пров|пл\.|бульв)/i.test(x));
  const num = parts.find((x) => /^\d+[а-яa-z/-]*\d*$/i.test(x));
  const strip = (x) => (x || "").replace(/^(с\.|смт|м\.|село|місто|сел\.)\s*/i, "");
  const tries = [clean, [street && street.replace(/^(вул\.?|вулиця)\s*/i, "") + (num ? " " + num : ""), strip(settlement) || S.settings.city].filter(Boolean).join(", ")];
  for (const q of tries) { const g = await nomi(q) || await photonQ(q); if (g) return { ...g, approx: false }; }
  const town = strip(settlement) || (!street ? parts[0] : null);
  if (town) { const g = await nomi([town, oblast].filter(Boolean).join(", ")) || await nomi(town) || await photonQ(town); if (g) return { ...g, approx: true }; }
  return null;
}

// ---------- вхід ----------
function logout() { localStorage.removeItem("wed_token"); S.token = null; renderLogin(); }
function renderLogin() {
  let who = localStorage.getItem("wed_last") || "";
  $("#app").innerHTML = `<div class="login"><div class="box">
    <div style="font-size:40px">💍</div><h1>Наше весілля</h1><p class="muted">Вікуся & Нестор</p>
    <div class="who-pick">
      <button data-u="вікуся" class="${who === "вікуся" ? "on" : ""}"><span class="em">👰‍♀️</span>Вікуся</button>
      <button data-u="нестор" class="${who === "нестор" ? "on" : ""}"><span class="em">🤵</span>Нестор</button>
    </div>
    <form id="lf" autocomplete="on"><input type="text" name="username" id="un" autocomplete="username" value="${esc(who)}" style="position:absolute;left:-9999px;width:1px;height:1px" tabindex="-1" aria-hidden="true">
    <input class="in" id="pw" name="password" type="password" placeholder="Пароль" autocomplete="current-password">
    <button class="btn rose block" id="go" type="submit" style="margin-top:10px">Увійти</button></form>
    <p class="muted small" id="err"></p></div></div>`;
  $$(".who-pick button").forEach((b) => b.onclick = (e) => { e.preventDefault(); who = b.dataset.u; $("#un").value = who; $$(".who-pick button").forEach((x) => x.classList.toggle("on", x === b)); $("#pw").focus(); });
  const go = async () => {
    if (!who) { $("#err").textContent = "Обери, хто входить"; return; }
    const gb = $("#go"); gb.disabled = true;
    try {
      const r = await api("login", { username: who, password: $("#pw").value });
      S.token = r.token; localStorage.setItem("wed_token", r.token); localStorage.setItem("wed_last", who);
      await reload();
    } catch (e) { const er = $("#err"); if (er) er.textContent = e.message; } finally { gb.disabled = false; }
  };
  $("#lf").onsubmit = (e) => { e.preventDefault(); go(); };
}

// ---------- каркас ----------
const TABS = [["home", "💒", "Головна"], ["venues", "🏛️", "Локації"], ["vendors", "🤝", "Підрядники"], ["ideas", "✨", "Ідеї"], ["guests", "👥", "Гості"], ["more", "☰", "Ще"]];
function render() {
  if (!S.token) return renderLogin();
  const scroll = window.scrollY;
  const t = S.tab;
  $("#app").innerHTML = `<header class="top" id="top"></header><main id="main"></main>
    <nav class="tabs">${TABS.map(([k, i, n]) => `<button data-tab="${k}" class="${k === t ? "on" : ""}"><span class="i">${i}</span>${n}</button>`).join("")}</nav>`;
  $$("nav.tabs button").forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; localStorage.setItem("wed_tab", S.tab); S.compare = null; S.q = ""; render(); window.scrollTo(0, 0); });
  ({ home: vHome, venues: vVenues, vendors: vVendors, ideas: vIdeas, guests: vGuests, more: vMore }[t] || vHome)();
  if (S._keepScroll) { window.scrollTo(0, scroll); S._keepScroll = false; }
}
function header(title, right = "", sub = "") {
  $("#top").innerHTML = `<div class="row between"><h2>${title}</h2><div class="row">${right}</div></div>${sub ? `<div class="sub">${sub}</div>` : ""}`;
}
const chips = (opts, cur, attr) => opts.map(([k, n]) => `<button class="chip ${k === cur ? "on" : ""}" data-${attr}="${esc(k)}">${esc(n)}</button>`).join("");

// ---------- ГОЛОВНА ----------
function vHome() {
  const st = S.settings, d = st.wedding_date ? Math.ceil((new Date(st.wedding_date + "T12:00:00") - new Date()) / 864e5) : null;
  header("Наше весілля", `<button class="btn sm ghost" id="h-set">⚙️</button>`);
  const g = guestStats(S.guests);
  const chosen = S.items.filter((i) => ["venue", "vendor"].includes(i.kind) && i.status === "chosen");
  const planned = chosen.reduce((s, i) => s + (+i.price_total || 0), 0);
  const venues = S.items.filter((i) => i.kind === "venue" && i.status !== "rejected");
  const tasks = S.items.filter((i) => i.kind === "task");
  const openTasks = tasks.filter((i) => !i.done).sort((a, b) => (a.due_date || "9") < (b.due_date || "9") ? -1 : 1);
  $("#main").innerHTML = `
    <div class="hero">${d != null ? `<div class="d">${d > 0 ? d : d === 0 ? "Сьогодні!" : "✓"}</div><div class="muted">${d > 0 ? "днів до весілля" : ""} · ${fmtDate(st.wedding_date)}</div>` : `<div class="muted">Дату ще не обрано</div>`}</div>
    <div class="grid2">
      <div class="stat tap" data-go="venues"><span class="muted small">Локації</span><b>${venues.length}</b><span class="small muted">${venues.filter((v) => v.status === "chosen").length ? "обрано ✓" : "у фіналі: " + venues.filter((v) => v.status === "shortlist").length}</span></div>
      <div class="stat tap" data-go="guests"><span class="muted small">Гості (людей)</span><b>${g.people}</b><span class="small muted">буде: ${g.confirmed} · оцінка ${st.guests_est || "—"}</span></div>
      <div class="stat tap" data-go="more" data-sub="budget"><span class="muted small">Обрано на суму</span><b style="font-size:21px">${fmtMoney(planned)}</b><span class="small muted">бюджет ${st.budget ? fmtMoney(st.budget) : "не задано"}</span></div>
      <div class="stat tap" data-go="ideas"><span class="muted small">Ідеї й референси</span><b>${S.items.filter((i) => ["reel", "reference", "wish"].includes(i.kind)).length}</b><span class="small muted">рілзів: ${S.items.filter((i) => i.kind === "reel").length}</span></div>
    </div>
    <div class="sec-title"><h3>Швидко додати</h3></div>
    <div class="row wrap">
      <button class="btn soft sm" data-add="venue">🏛️ Локацію</button><button class="btn soft sm" data-add="vendor">🤝 Підрядника</button>
      <button class="btn soft sm" data-add="reel">🎬 Рілз</button><button class="btn soft sm" data-add="guest">👥 Гостя</button>
      <button class="btn soft sm" data-add="task">✅ Задачу</button>
    </div>
    ${openTasks.length ? `<div class="sec-title"><h3>Найближчі справи</h3><button class="btn sm ghost" data-go="more" data-sub="tasks">Усі</button></div>
      <div class="card list-plain">${openTasks.slice(0, 5).map(taskRow).join("")}</div>` : ""}
    <div class="sec-title"><h3>Що змінилось</h3><button class="btn sm ghost" data-go="more" data-sub="log">Журнал</button></div>
    <div class="card list-plain">${S.activity.slice(0, 8).map(actRow).join("") || `<div class="muted">Поки порожньо</div>`}</div>`;
  bindCommon();
  $("#h-set").onclick = sheetSettings;
}
const actRow = (a) => { const u = userById(a.user_id); return `<div class="row" style="align-items:flex-start">${av(a.user_id)}<div class="grow"><b>${esc(u?.display_name || "")}</b> ${esc(a.summary)}<div class="tiny muted">${ago(a.created_at)}</div></div></div>`; };

function bindCommon() {
  $$("[data-go]").forEach((b) => b.onclick = () => { S.tab = b.dataset.go; if (b.dataset.sub) S.sub[S.tab] = b.dataset.sub; localStorage.setItem("wed_tab", S.tab); render(); window.scrollTo(0, 0); });
  $$("[data-add]").forEach((b) => b.onclick = () => {
    const k = b.dataset.add;
    if (k === "guest") return sheetGuest(null);
    if (k === "reel") return sheetReel();
    if (k === "task") return sheetSimple("task");
    if (k === "reference") return sheetReference();
    if (k === "wish") return sheetSimple("wish");
    sheetNewOffer(k);
  });
  $$("[data-item]").forEach((el) => el.onclick = (e) => { if (e.target.closest("[data-stop]")) return; openItem(el.dataset.item); });
  $$("[data-task]").forEach((el) => el.onchange = async () => {
    const it = S.items.find((i) => i.id === el.dataset.task);
    await save("wed_items", { kind: "task", title: it.title, done: el.checked }, it.id).catch((e) => toast(e.message));
    S._keepScroll = true; reload();
  });
}

// ---------- ЛОКАЦІЇ ----------
function itemCard(i, opts = {}) {
  const c = i.card || {};
  const sel = S.compare ? `<input type="checkbox" class="check" data-stop data-cmp="${i.id}" ${S.compare.has(i.id) ? "checked" : ""}>` : "";
  return `<div class="card tap" data-item="${i.id}"><div class="row" style="align-items:flex-start">${sel}
    ${i.image_url ? `<img class="thumb" src="${esc(i.image_url)}" alt="">` : ""}
    <div class="grow"><div class="row between" style="align-items:flex-start"><div class="item-title grow">${esc(i.title)}</div>${i.price_total != null ? `<div class="price">${fmtMoney(i.price_total, i.currency)}</div>` : ""}</div>
      <div class="row wrap" style="margin:4px 0"><span class="pill st-${i.status}">${ST[i.status] || i.status}</span>${i.category ? `<span class="small muted">${esc(i.category)}</span>` : ""}${i.rating ? `<span class="small" style="color:var(--gold)">${"★".repeat(i.rating)}</span>` : ""}${!i.lat && opts.map ? `<span class="tiny muted">· без точки на карті</span>` : ""}</div>
      ${c.summary ? `<div class="small" style="margin:4px 0">${esc(c.summary)}</div>` : !i.card ? `<div class="small muted">Картки ШІ ще немає</div>` : ""}
      ${i.address ? `<div class="small muted">📍 ${esc(i.address)}</div>` : ""}
      <div style="margin-top:6px">${whoLine(i)}</div></div></div></div>`;
}
function listToolbar(kind) {
  const cmp = S.compare;
  return cmp ? `<button class="btn sm ghost" id="cmp-cancel">Скасувати</button><button class="btn sm rose" id="cmp-go" ${cmp.size < 2 ? "disabled" : ""}>Порівняти (${cmp.size})</button>`
    : `<button class="btn sm ghost" id="cmp-start">⚖️</button><button class="btn sm rose" data-add="${kind}">＋ Додати</button>`;
}
function bindCompare(list) {
  $("#cmp-start") && ($("#cmp-start").onclick = () => { S.compare = new Set(); render(); toast("Познач 2+ варіанти для порівняння"); });
  $("#cmp-cancel") && ($("#cmp-cancel").onclick = () => { S.compare = null; render(); });
  $("#cmp-go") && ($("#cmp-go").onclick = () => sheetCompare(list.filter((i) => S.compare.has(i.id))));
  $$("[data-cmp]").forEach((c) => c.onchange = () => { c.checked ? S.compare.add(c.dataset.cmp) : S.compare.delete(c.dataset.cmp); S._keepScroll = true; render(); });
}
function filterQ(list) {
  const q = S.q.trim().toLowerCase();
  return q ? list.filter((i) => JSON.stringify([i.title, i.category, i.address, i.contact, i.card, i.tags]).toLowerCase().includes(q)) : list;
}
const statusOrder = (s) => ["chosen", "shortlist", "offer", "contacted", "idea", "rejected"].indexOf(s);

function vVenues() {
  const mode = S.sub.venues;
  header("Локації", listToolbar("venue"), chips([["list", "Список"], ["map", "🗺️ Карта"]], mode, "vm"));
  $$("[data-vm]").forEach((b) => b.onclick = () => { S.sub.venues = b.dataset.vm; render(); });
  const all = S.items.filter((i) => i.kind === "venue");
  if (mode === "map") { $("#main").innerHTML = `<div id="map"></div><p class="small muted">Показано локації й підрядників з адресою. Тисни на мітку → картка.</p>`; bindCommon(); bindCompare(all); return drawMap(); }
  const list = filterQ(all).sort((a, b) => statusOrder(a.status) - statusOrder(b.status));
  $("#main").innerHTML = `<input class="in search" id="q" placeholder="Пошук…" value="${esc(S.q)}">
    ${list.map((i) => itemCard(i, { map: true })).join("") || `<div class="empty"><div class="big">🏛️</div>Додай першу локацію: встав відповідь із месенджера — ШІ зробить картку з цінами й кошторисом</div>`}`;
  bindSearch(); bindCommon(); bindCompare(list);
}
function bindSearch() { const q = $("#q"); if (!q) return; q.oninput = () => { S.q = q.value; const p = q.selectionStart; render(); const n = $("#q"); n.focus(); n.setSelectionRange(p, p); }; }

let mapObj = null;
const pinIcon = (color = "#c9748b", em = "📍") => L.divIcon({ className: "", iconSize: [28, 28], iconAnchor: [14, 28], popupAnchor: [0, -26], html: `<div class="pin" style="background:${color}"><span>${em}</span></div>` });
function drawMap() {
  const pts = S.items.filter((i) => ["venue", "vendor"].includes(i.kind) && i.lat && i.lng && i.status !== "rejected");
  mapObj = L.map("map", { zoomControl: true }).setView([48.9226, 24.7111], 11);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(mapObj);
  const colors = { chosen: "#7d9a83", shortlist: "#c9748b", offer: "#b8955a", contacted: "#5b7fa6", idea: "#a89a9d" };
  pts.forEach((i) => {
    const icon = pinIcon(colors[i.status] || "#a89a9d", KIND_ICON[i.kind]);
    const m = L.marker([i.lat, i.lng], { icon }).addTo(mapObj);
    m.bindPopup(`<b>${esc(i.title)}</b><br><span class="pill st-${i.status}">${ST[i.status]}</span> ${i.price_total != null ? fmtMoney(i.price_total, i.currency) : ""}<br>${esc((i.card?.summary || "").slice(0, 140))}<br><button class="btn sm rose" style="margin-top:6px" data-open="${i.id}">Відкрити картку</button>`);
    m.on("popupopen", () => setTimeout(() => { const b = $(`[data-open="${i.id}"]`); if (b) b.onclick = () => openItem(i.id); }, 0));
  });
  if (pts.length) mapObj.fitBounds(L.latLngBounds(pts.map((i) => [i.lat, i.lng])).pad(0.25), { maxZoom: 14 });
  setTimeout(() => mapObj.invalidateSize(), 50);
}

// ---------- ПІДРЯДНИКИ ----------
function vVendors() {
  const cat = S.sub.vendors;
  const all = S.items.filter((i) => i.kind === "vendor");
  const cats = ["Усі", ...VENDOR_CATS.filter((c) => all.some((i) => i.category === c)), ...[...new Set(all.map((i) => i.category).filter((c) => c && !VENDOR_CATS.includes(c)))]];
  header("Підрядники", listToolbar("vendor"), chips(cats.map((c) => [c, c + (c !== "Усі" ? ` ${all.filter((i) => i.category === c).length}` : "")]), cat, "vc"));
  $$("[data-vc]").forEach((b) => b.onclick = () => { S.sub.vendors = b.dataset.vc; render(); });
  const list = filterQ(all.filter((i) => cat === "Усі" || i.category === cat)).sort((a, b) => (a.category || "").localeCompare(b.category || "") || statusOrder(a.status) - statusOrder(b.status));
  $("#main").innerHTML = `<input class="in search" id="q" placeholder="Пошук…" value="${esc(S.q)}">
    ${list.map((i) => itemCard(i)).join("") || `<div class="empty"><div class="big">🤝</div>Фотографи, ведучі, декор, торт — додавай варіанти й порівнюй</div>`}`;
  bindSearch(); bindCommon(); bindCompare(list);
}

// ---------- ІДЕЇ ----------
function vIdeas() {
  const sub = S.sub.ideas;
  const addKind = { reel: "reel", reference: "reference", wish: "wish" }[sub];
  header("Ідеї", `${sub === "reel" ? `<button class="btn sm ghost" id="copy-reels">📋</button>` : ""}<button class="btn sm rose" data-add="${addKind}">＋ Додати</button>`,
    chips([["reel", "🎬 Рілзи"], ["reference", "🖼️ Референси"], ["wish", "💭 Побажання"]], sub, "is"));
  $$("[data-is]").forEach((b) => b.onclick = () => { S.sub.ideas = b.dataset.is; render(); });
  const list = filterQ(S.items.filter((i) => i.kind === sub));
  const groups = {};
  list.forEach((i) => (groups[i.category || "Інше"] ||= []).push(i));
  const card = (i) => {
    const c = i.card || {};
    return `<div class="card tap" data-item="${i.id}"><div class="row" style="align-items:flex-start">
      ${i.image_url ? `<img class="thumb" src="${esc(i.image_url)}" alt="">` : c.thumb ? `<img class="thumb" src="${esc(c.thumb)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
      <div class="grow"><div class="item-title">${esc(i.title)}</div>
      ${c.idea ? `<div class="small" style="margin:3px 0">${esc(c.idea)}</div>` : sub === "reel" ? `<div class="small muted" style="margin:3px 0">Ідею ще не розібрано — відкрий і додай кадри</div>` : ""}
      ${i.url ? `<a class="btn ghost sm" data-stop href="${esc(i.url)}" target="_blank" rel="noopener" style="margin:4px 0;text-decoration:none">▶ Переглянути</a>` : ""}
      ${c.how ? `<div class="small muted">→ ${esc(c.how)}</div>` : ""}
      ${(i.notes || [])[0] && sub !== "reel" ? `<div class="small" style="margin:3px 0">${esc(i.notes[0].text)}</div>` : ""}
      <div class="row wrap" style="margin-top:6px">${(i.tags || []).map((t) => `<span class="pill st-idea">#${esc(t)}</span>`).join("")}${i.status === "chosen" ? `<span class="pill st-chosen">Беремо ✓</span>` : ""}</div>
      <div style="margin-top:6px">${whoLine(i)}</div></div></div></div>`;
  };
  const empty = { reel: "Встав посилання на рілз чи тікток — ШІ витягне головну ідею і розкладе по категоріях", reference: "Фото, скріни, посилання — все, що подобається", wish: "Що хочемо і чого точно не хочемо" }[sub];
  $("#main").innerHTML = `<input class="in search" id="q" placeholder="Пошук…" value="${esc(S.q)}">` +
    (Object.keys(groups).sort().map((g) => `<div class="sec-title"><h3>${esc(g)}</h3><span class="muted small">${groups[g].length}</span></div>${groups[g].map(card).join("")}`).join("") || `<div class="empty"><div class="big">✨</div>${empty}</div>`);
  bindSearch(); bindCommon();
  $("#copy-reels") && ($("#copy-reels").onclick = () => {
    const txt = Object.keys(groups).sort().map((g) => `${g}:\n` + groups[g].map((i) => `• ${i.title} — ${i.card?.idea || ""}${i.url ? " (" + i.url + ")" : ""}`).join("\n")).join("\n\n");
    navigator.clipboard.writeText(txt).then(() => toast("Список ідей скопійовано"));
  });
}

// ---------- ГОСТІ ----------
function guestStats(list) {
  const people = (g) => 1 + (+g.plus_ones || 0) + (+g.kids || 0);
  const live = list.filter((g) => g.status !== "declined");
  return { cards: list.length, people: live.reduce((s, g) => s + people(g), 0), confirmed: list.filter((g) => g.status === "confirmed").reduce((s, g) => s + people(g), 0), kids: live.reduce((s, g) => s + (+g.kids || 0), 0) };
}
function vGuests() {
  const side = S.sub.guests;
  header("Гості", `<button class="btn sm rose" data-add="guest">＋ Гість</button>`, chips([["all", "Усі"], ["bride", "👰‍♀️ Сторона Вікусі"], ["groom", "🤵 Сторона Нестора"]], side, "gs"));
  $$("[data-gs]").forEach((b) => b.onclick = () => { S.sub.guests = b.dataset.gs; render(); });
  let list = S.guests.filter((g) => side === "all" || g.side === side);
  const st = guestStats(list);
  const byStatus = GSTATUS.map(([k, n]) => [k, n, list.filter((g) => g.status === k).length]);
  if (S.guestFilter) list = list.filter((g) => g.status === S.guestFilter);
  const q = S.q.trim().toLowerCase();
  if (q) list = list.filter((g) => JSON.stringify([g.name, g.relation, g.group_name, g.notes, g.phone]).toLowerCase().includes(q));
  const groups = {};
  list.forEach((g) => (groups[(side === "all" ? (g.side === "bride" ? "Вікуся · " : "Нестор · ") : "") + (g.group_name || "Без групи")] ||= []).push(g));
  const sides = side === "all" ? `<div class="grid2" style="margin-bottom:10px">${["bride", "groom"].map((s) => { const x = guestStats(S.guests.filter((g) => g.side === s)); return `<div class="stat"><span class="muted small">${s === "bride" ? "👰‍♀️ Вікуся" : "🤵 Нестор"}</span><b>${x.people}</b><span class="small muted">буде: ${x.confirmed}</span></div>`; }).join("")}</div>` : "";
  $("#main").innerHTML = `${sides}
    <div class="card"><div class="row between"><div><b style="font-family:var(--serif);font-size:24px">${st.people}</b> <span class="muted small">людей (без відмов), з них дітей ${st.kids}</span></div><div class="small">Буде: <b>${st.confirmed}</b></div></div>
    <div class="row wrap" style="margin-top:8px">${byStatus.map(([k, n, c]) => `<button class="pill g-${k}" style="border:0;cursor:pointer;${S.guestFilter === k ? "outline:2px solid var(--ink)" : ""}" data-gf="${k}">${n}: ${c}</button>`).join("")}</div></div>
    <input class="in search" id="q" placeholder="Пошук гостя…" value="${esc(S.q)}">
    ${Object.keys(groups).sort().map((gname) => `<div class="sec-title"><h3>${esc(gname)}</h3><span class="muted small">${groups[gname].reduce((s, g) => s + 1 + (+g.plus_ones || 0) + (+g.kids || 0), 0)} ос.</span></div>
      <div class="card list-plain">${groups[gname].map((g) => `<div class="row tap" data-guest="${g.id}" style="cursor:pointer">
        <div class="grow"><b>${esc(g.name)}</b>${g.plus_ones > 0 ? ` <span class="small muted">+${g.plus_ones}</span>` : ""}${g.kids > 0 ? ` <span class="small muted">👶${g.kids}</span>` : ""}
        <div class="tiny muted">${esc([g.relation, g.table_no && "стіл " + g.table_no, g.phone].filter(Boolean).join(" · "))}</div>
        <div class="tiny">${whoLine(g)}</div></div>
        <button class="pill g-${g.status}" style="border:0;cursor:pointer" data-gst="${g.id}">${GST[g.status] || g.status}</button></div>`).join("")}</div>`).join("")
    || `<div class="empty"><div class="big">👥</div>Список гостей порожній</div>`}`;
  bindSearch(); bindCommon();
  $$("[data-gf]").forEach((b) => b.onclick = () => { S.guestFilter = S.guestFilter === b.dataset.gf ? "" : b.dataset.gf; render(); });
  $$("[data-guest]").forEach((r) => r.onclick = (e) => { if (e.target.closest("[data-gst]")) return; sheetGuest(S.guests.find((g) => g.id === r.dataset.guest)); });
  $$("[data-gst]").forEach((b) => b.onclick = async () => {
    const g = S.guests.find((x) => x.id === b.dataset.gst);
    const order = GSTATUS.map((x) => x[0]); const next = order[(order.indexOf(g.status) + 1) % order.length];
    b.className = `pill g-${next}`; b.textContent = GST[next];
    try { await save("wed_guests", { name: g.name, status: next }, g.id); S._keepScroll = true; reload(true); } catch (e) { toast(e.message); }
  });
}

// ---------- ЩЕ ----------
function vMore() {
  const sub = S.sub.more;
  header("Ще", `<button class="btn sm ghost" id="logout">Вийти</button>`, chips([["budget", "💰 Бюджет"], ["tasks", "✅ Справи"], ["log", "🕘 Журнал"], ["settings", "⚙️ Налаштування"]], sub, "ms"));
  $$("[data-ms]").forEach((b) => b.onclick = () => { S.sub.more = b.dataset.ms; render(); });
  $("#logout").onclick = () => confirm("Вийти з акаунта?") && logout();
  if (sub === "budget") vBudget();
  if (sub === "tasks") vTasks();
  if (sub === "log") { $("#main").innerHTML = `<div class="card list-plain">${S.activity.map(actRow).join("") || "<div class='muted'>Порожньо</div>"}</div><p class="tiny muted">Показано останні 150 змін.</p>`; }
  if (sub === "settings") vSettingsInline();
  bindCommon();
}
function vBudget() {
  const st = S.settings;
  const priced = S.items.filter((i) => ["venue", "vendor"].includes(i.kind) && i.status !== "rejected");
  const chosen = priced.filter((i) => i.status === "chosen");
  const sum = (a) => a.reduce((s, i) => s + (+i.price_total || 0), 0);
  const byCat = {};
  priced.forEach((i) => { const k = (i.kind === "venue" ? "Локація" : i.category || "Інше"); (byCat[k] ||= []).push(i); });
  const total = sum(chosen), budget = +st.budget || 0;
  // мінімальна оцінка: найдешевший варіант у кожній категорії, де ще не обрано
  let forecast = 0;
  Object.values(byCat).forEach((arr) => { const ch = arr.filter((i) => i.status === "chosen"); if (ch.length) forecast += sum(ch); else { const p = arr.map((i) => +i.price_total).filter((x) => x > 0); if (p.length) forecast += Math.min(...p); } });
  $("#main").innerHTML = `<div class="card"><div class="row between"><span class="muted small">Обрано (підтверджені варіанти)</span><span class="price">${fmtMoney(total)}</span></div>
    ${budget ? `<div class="bar" style="margin:8px 0"><i style="width:${Math.min(100, total / budget * 100)}%;${total > budget ? "background:var(--red)" : ""}"></i></div><div class="row between small"><span>Бюджет ${fmtMoney(budget)}</span><span>${total > budget ? "перевищено на " + fmtMoney(total - budget) : "лишається " + fmtMoney(budget - total)}</span></div>` : `<p class="small muted">Задай бюджет у «Налаштуваннях», щоб бачити залишок.</p>`}
    <div class="row between small" style="margin-top:8px"><span class="muted">Прогноз: обране + найдешевший варіант там, де ще не вирішили</span><b>${fmtMoney(forecast)}</b></div></div>
    ${Object.keys(byCat).sort().map((k) => `<div class="sec-title"><h3>${esc(k)}</h3><span class="small muted">${byCat[k].length} вар.</span></div><div class="card list-plain">${byCat[k].sort((a, b) => statusOrder(a.status) - statusOrder(b.status)).map((i) => `<div class="row tap" data-item="${i.id}" style="cursor:pointer"><span class="grow">${esc(i.title)} <span class="pill st-${i.status}">${ST[i.status]}</span></span><b>${fmtMoney(i.price_total, i.currency)}</b></div>`).join("")}</div>`).join("") || `<div class="empty">Ціни з'являться, коли додаси локації/підрядників з умовами</div>`}
    <p class="tiny muted">ШІ цього місяця: $${(S.ai_spent || 0).toFixed(2)} з $5 ліміту.</p>`;
}
const taskRow = (t) => `<div class="row"><input type="checkbox" class="check" data-task="${t.id}" ${t.done ? "checked" : ""}><div class="grow tap" data-item="${t.id}" style="cursor:pointer;${t.done ? "text-decoration:line-through;color:var(--muted)" : ""}">${esc(t.title)}<div class="tiny muted">${t.due_date ? "до " + fmtDate(t.due_date) + " · " : ""}${esc(t.category || "")} ${av(t.created_by)}</div></div></div>`;
function vTasks() {
  const tasks = S.items.filter((i) => i.kind === "task").sort((a, b) => (a.done - b.done) || ((a.due_date || "9") < (b.due_date || "9") ? -1 : 1));
  $("#main").innerHTML = `<div class="row between" style="margin-bottom:10px"><span class="muted small">${tasks.filter((t) => !t.done).length} відкритих</span><button class="btn sm rose" data-add="task">＋ Справа</button></div>
    <div class="card list-plain">${tasks.map(taskRow).join("") || `<div class="muted">Справ поки немає</div>`}</div>`;
}
function settingsForm(st) {
  return `<label class="f">Дата весілля</label><input class="in" type="date" id="s-date" value="${esc(st.wedding_date || "")}">
    <label class="f">Місто (для пошуку адрес)</label><input class="in" id="s-city" value="${esc(st.city || "")}">
    <div class="grid2"><div><label class="f">Орієнтовно гостей</label><input class="in" type="number" id="s-guests" value="${esc(st.guests_est || "")}"></div>
    <div><label class="f">Валюта</label><select class="in" id="s-cur">${["UAH", "USD", "EUR"].map((c) => `<option ${c === st.currency ? "selected" : ""}>${c}</option>`).join("")}</select></div></div>
    <label class="f">Загальний бюджет</label><input class="in" type="number" id="s-budget" value="${esc(st.budget || "")}">
    <label class="f">Нотатки</label><textarea class="in" id="s-notes">${esc(st.notes || "")}</textarea>
    <p class="tiny muted">Кількість гостей і дата підставляються в кошториси ШІ.</p>
    <button class="btn rose block" id="s-save">Зберегти</button>`;
}
async function saveSettings(done) {
  const row = { wedding_date: $("#s-date").value || null, city: $("#s-city").value, guests_est: +$("#s-guests").value || null, budget: +$("#s-budget").value || 0, currency: $("#s-cur").value, notes: $("#s-notes").value };
  await run(() => save("wed_settings", row)); toast("Збережено"); done && done(); reload();
}
function vSettingsInline() {
  $("#main").innerHTML = `<div class="card">${settingsForm(S.settings)}</div><p class="small muted" style="text-align:center">Ти увійшов(ла) як <b>${esc(S.me?.display_name)}</b></p>`;
  $("#s-save").onclick = () => saveSettings();
}
function sheetSettings() { const sh = sheet("Налаштування", settingsForm(S.settings)); $("#s-save", sh.el).onclick = () => saveSettings(sh.close); }

// ---------- шторка ----------
function sheet(title, html, onClose) {
  const bg = document.createElement("div"); bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet"><div class="grab"></div><div class="hd"><h3 class="grow">${title}</h3><button class="x">×</button></div><div class="body">${html}</div></div>`;
  $("#sheet-root").append(bg);
  document.body.style.overflow = "hidden";
  const close = () => { bg.remove(); if (!$(".sheet-bg")) document.body.style.overflow = ""; onClose && onClose(); };
  $(".x", bg).onclick = close;
  bg.onclick = (e) => { if (e.target === bg) close(); };
  return { el: bg, close, body: $(".body", bg) };
}
const sel = (id, opts, cur) => `<select class="in" id="${id}">${opts.map((o) => `<option ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;

// нова локація / підрядник
function sheetNewOffer(kind) {
  const cats = kind === "venue" ? VENUE_CATS : VENDOR_CATS;
  const sh = sheet(kind === "venue" ? "Нова локація" : "Новий підрядник", `
    <label class="f">Назва *</label><input class="in" id="n-title" placeholder="${kind === "venue" ? "Ресторан «…»" : "Фотограф Олена"}">
    <label class="f">Категорія</label>${sel("n-cat", ["", ...cats], "")}
    <label class="f">Відповідь / умови / прайс — встав текст як є</label>
    <textarea class="in" id="n-text" style="min-height:150px" placeholder="Скопіюй їхню відповідь з Instagram/Viber/сайту: ціни, що входить, умови…"></textarea>
    <label class="f">Адреса</label><input class="in" id="n-addr" placeholder="Можна лишити порожнім — ШІ візьме з тексту">
    <div class="grid2"><div><label class="f">Посилання (сайт/Instagram)</label><input class="in" id="n-url" placeholder="https://"></div><div><label class="f">Контакт</label><input class="in" id="n-contact" placeholder="+380… / @нік"></div></div>
    <label class="row" style="margin:14px 0"><input type="checkbox" class="check" id="n-ai" checked> <span>Зробити картку ШІ (ціни, кошторис на наших гостей, плюси/мінуси)</span></label>
    <button class="btn rose block" id="n-save">Зберегти</button>`);
  $("#n-save", sh.el).onclick = async () => {
    const title = $("#n-title").value.trim(); if (!title) return toast("Вкажи назву");
    const text = $("#n-text").value.trim();
    const row = { kind, title, category: $("#n-cat").value || null, address: $("#n-addr").value.trim() || null, url: $("#n-url").value.trim() || null, contact: $("#n-contact").value.trim() || null, status: text ? "offer" : "idea",
      notes: text ? [{ by: S.me.id, by_name: S.me.display_name, at: new Date().toISOString(), text }] : [] };
    await run(async () => {
      const r = await save("wed_items", row);
      if (row.address) { const g = await geocodeSmart(geoQ(row.address)); if (g) await save("wed_items", { kind, title, lat: g.lat, lng: g.lng }, r.row.id); }
      sh.close();
      if (text && $("#n-ai").checked) {
        busy(false); busy(true, "ШІ складає картку… ~20 с");
        try { await api("ai_card", { id: r.row.id }); }
        catch (e) { toast("Локацію збережено, але картку ШІ не зроблено: " + e.message + ". Натисни «↻ ШІ» в картці."); }
      }
      await locateItem(r.row.id, true);
      await reload(); openItem(r.row.id);
    }, "Зберігаю…");
  };
}
async function locateItem(id, quiet) {
  const d = await api("load").catch(() => null); const it = d?.items.find((x) => x.id === id);
  if (it && it.lat) return;
  if (it && it.address) { const g = await geocodeSmart(it.address); if (g && !g.approx) { await save("wed_items", { kind: it.kind, title: it.title, lat: g.lat, lng: g.lng }, id); toast("📍 Точку на карті поставлено за адресою"); return; } }
  busy(false); busy(true, "ШІ шукає адресу в Instagram і Google… ~30 с");
  try {
    const r = await api("ai_locate", { id });
    let ok = r.located, approx = r.approx;
    if ((!ok || approx) && r.address) { const g = await geocodeSmart(r.address); if (g && (!ok || !g.approx)) { await save("wed_items", { kind: r.row.kind, title: r.row.title, lat: g.lat, lng: g.lng }, id); ok = true; approx = g.approx; } }
    toast(ok ? `📍 ${approx ? "Приблизно (центр населеного пункту) — уточни точку в «Редагувати»" : "Знайдено"}: ${r.address}` : `Адреса: ${r.address || "—"}, але точку не визначено — постав вручну в «Редагувати»`);
  }
  catch (e) { if (!quiet) toast(e.message); else toast("Адресу автоматично не знайдено — додай у «Редагувати»"); }
  finally { busy(false); }
}
const geoQ = (a) => S.settings.city && !a.toLowerCase().includes(S.settings.city.toLowerCase()) ? `${a}, ${S.settings.city}` : a;

// картка запису
function renderAICard(c, cur) {
  if (!c) return "";
  const list = (arr, cls = "") => arr?.length ? `<ul class="${cls}">${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
  const e = c.estimate || {};
  return `<div class="ai">
    ${c.summary ? `<p style="margin:0 0 6px">${esc(c.summary)}</p>` : ""}
    ${e.total != null ? `<h4>Кошторис для нас</h4><div class="price">${fmtMoney(e.total, e.currency || cur)}</div>${list(e.breakdown)}${e.assumptions?.length ? `<div class="small muted" style="margin-top:4px">Припущення:</div>${list(e.assumptions)}` : ""}` : ""}
    ${c.prices?.length ? `<h4>Ціни</h4><table class="ptable">${c.prices.map((p) => `<tr><td>${esc(p.name)}${p.note ? `<div class="tiny muted">${esc(p.note)}</div>` : ""}</td><td>${p.amount != null ? fmtMoney(p.amount, cur) : "—"} <span class="tiny muted">${esc(p.unit || "")}</span></td></tr>`).join("")}</table>` : ""}
    ${c.capacity ? `<h4>Місткість / обсяг</h4>${esc(c.capacity)}` : ""}
    ${c.deposit ? `<h4>Передоплата</h4>${esc(c.deposit)}` : ""}
    ${c.included?.length ? `<h4>Входить</h4>${list(c.included)}` : ""}
    ${c.not_included?.length ? `<h4>Окремо</h4>${list(c.not_included)}` : ""}
    ${c.conditions?.length ? `<h4>Умови</h4>${list(c.conditions)}` : ""}
    ${c.pros?.length ? `<h4>Плюси</h4>${list(c.pros, "pros")}` : ""}
    ${c.cons?.length ? `<h4>Мінуси / ризики</h4>${list(c.cons, "cons")}` : ""}
    ${c.questions?.length ? `<h4>Уточнити</h4>${list(c.questions, "q")}` : ""}
  </div>`;
}
function openItem(id) {
  const i = S.items.find((x) => x.id === id); if (!i) return;
  if (i.kind === "task" || i.kind === "wish") return sheetSimple(i.kind, i);
  if (i.kind === "reference") return sheetReference(i);
  const isOffer = ["venue", "vendor"].includes(i.kind);
  const c = i.card || {};
  const links = [i.url, ...(i.links || [])].filter(Boolean);
  const sh = sheet(`${KIND_ICON[i.kind]} ${esc(i.title)}`, `
    <div class="row wrap" style="margin-bottom:10px">${STATUSES.map(([k, n]) => `<button class="chip ${i.status === k ? "on" : ""}" data-st="${k}">${i.kind === "reel" && k === "chosen" ? "Беремо ✓" : n}</button>`).join("")}</div>
    ${isOffer ? `<div class="row between"><div><span class="muted small">${esc(i.category || "")}</span><div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" class="${(i.rating || 0) >= n ? "on" : ""}">★</button>`).join("")}</div></div>${i.price_total != null ? `<div class="price">${fmtMoney(i.price_total, i.currency)}</div>` : ""}</div>` : ""}
    <dl class="kv" style="margin:10px 0">
      ${i.address ? `<dt>Адреса</dt><dd>📍 ${esc(i.address)}</dd>` : ""}
      ${i.contact ? `<dt>Контакт</dt><dd>${esc(i.contact)}</dd>` : ""}
      ${links.length ? `<dt>Сторінки</dt><dd>${links.map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener">${esc(l.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40))}</a>`).join("<br>")}</dd>` : ""}
    </dl>
    ${i.lat ? `<div class="minimap" id="mm"></div>` : isOffer ? `<button class="btn soft block" id="i-loc" style="margin:6px 0">📍 Знайти адресу через ШІ (Instagram, Google)</button>` : ""}
    ${i.kind === "reel" ? `${i.image_url ? `<img src="${esc(i.image_url)}" style="width:100%;max-height:360px;object-fit:cover;border-radius:14px;margin-bottom:8px">` : ""}
      ${i.url ? `<a class="btn rose block" href="${esc(i.url)}" target="_blank" rel="noopener" style="text-decoration:none;margin-bottom:8px">▶ Переглянути рілз</a>` : ""}
      <button class="btn soft block" id="rl-again" style="margin-bottom:10px">📸 Додати кадри й розібрати ще раз</button>
      <div class="ai"><h4>Головна ідея</h4>${esc(c.idea || "ще не розібрано")}${c.how ? `<h4>Як застосувати</h4>${esc(c.how)}` : ""}${c.source_text ? `<h4>Опис з рілза</h4><div class="small muted">${esc(c.source_text)}</div>` : ""}</div>` : ""}
    ${isOffer ? (i.card ? `<div class="sec-title"><h3>Картка ШІ</h3></div>${renderAICard(c, i.currency)}` : `<div class="note">Картки ще немає. Додай відповідь/умови нижче і натисни «Додати й оновити картку».</div>`) : ""}
    ${isOffer ? `<div class="sec-title"><h3>Змінити картку промптом</h3></div>
      <textarea class="in" id="p-text" style="min-height:64px" placeholder="Напр.: «перерахуй на 80 гостей», «вони дали знижку 10% на будні», «додай що корковий збір 0»"></textarea>
      <button class="btn soft block" id="p-go" style="margin-top:8px">✨ Оновити через ШІ</button>` : ""}
    <div class="sec-title"><h3>${isOffer ? "Відповіді й умови" : "Нотатки"}</h3><span class="small muted">${(i.notes || []).length}</span></div>
    <div class="stack">${(i.notes || []).map((n) => `<div class="note ${n.prompt ? "prompt" : ""}">${esc(n.text)}<div class="tiny muted" style="margin-top:4px">${av(n.by)} ${esc(n.by_name || "")} · ${ago(n.at)}</div></div>`).join("") || `<div class="small muted">Порожньо</div>`}</div>
    <textarea class="in" id="r-text" style="margin-top:10px;min-height:80px" placeholder="${isOffer ? "Нова відповідь від них / уточнення умов" : "Нотатка"}"></textarea>
    <div class="row" style="margin-top:8px"><button class="btn ghost grow" id="r-add">Додати</button>${isOffer ? `<button class="btn rose grow" id="r-add-ai">Додати й оновити картку</button>` : ""}</div>
    <div style="margin:16px 0 8px">${whoLine(i)}</div>
    <div class="row"><button class="btn ghost grow" id="i-edit">✏️ Редагувати</button>${isOffer && (i.notes || []).length ? `<button class="btn ghost" id="i-regen" title="Перерахувати картку з усіх відповідей">↻ ШІ</button>` : ""}<button class="btn danger" id="i-del">🗑</button></div>`);
  const el = sh.el;
  if (i.lat) setTimeout(() => {
    const m = L.map($("#mm", el), { zoomControl: false, attributionControl: false }).setView([i.lat, i.lng], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png").addTo(m); L.marker([i.lat, i.lng], { icon: pinIcon("#c9748b", KIND_ICON[i.kind]) }).addTo(m);
    m.on("click", () => window.open(`https://www.google.com/maps/search/?api=1&query=${i.lat},${i.lng}`, "_blank"));
  }, 60);
  const refresh = async () => { await reload(true); sh.close(); openItem(i.id); };
  $$("[data-st]", el).forEach((b) => b.onclick = async () => { await run(() => save("wed_items", { kind: i.kind, title: i.title, status: b.dataset.st }, i.id)); refresh(); });
  $$("[data-star]", el).forEach((b) => b.onclick = async () => { const r = +b.dataset.star === i.rating ? null : +b.dataset.star; await run(() => save("wed_items", { kind: i.kind, title: i.title, rating: r }, i.id)); refresh(); });
  const addNote = async (ai) => {
    const t = $("#r-text", el).value.trim(); if (!t) return toast("Порожньо");
    const notes = [...(i.notes || []), { by: S.me.id, by_name: S.me.display_name, at: new Date().toISOString(), text: t }];
    await run(async () => {
      await save("wed_items", { kind: i.kind, title: i.title, notes, ...(isOffer && i.status === "idea" ? { status: "offer" } : {}) }, i.id);
      if (ai) { busy(false); busy(true, "ШІ оновлює картку… ~20 с"); await api("ai_card", { id: i.id }); }
    }, "Зберігаю…");
    refresh();
  };
  $("#r-add", el).onclick = () => addNote(false);
  $("#r-add-ai", el) && ($("#r-add-ai", el).onclick = () => addNote(true));
  $("#i-regen", el) && ($("#i-regen", el).onclick = async () => { await run(() => api("ai_card", { id: i.id }), "ШІ перераховує картку…"); refresh(); });
  $("#p-go", el) && ($("#p-go", el).onclick = async () => {
    const p = $("#p-text", el).value.trim(); if (!p) return toast("Напиши, що змінити");
    if (!i.card) { await run(async () => { await save("wed_items", { kind: i.kind, title: i.title, notes: [...(i.notes || []), { by: S.me.id, by_name: S.me.display_name, at: new Date().toISOString(), text: p }] }, i.id); await api("ai_card", { id: i.id }); }, "ШІ складає картку…"); return refresh(); }
    await run(() => api("ai_edit", { id: i.id, prompt: p }), "ШІ оновлює картку…"); refresh();
  });
  $("#i-edit", el).onclick = () => { sh.close(); sheetEdit(i); };
  $("#rl-again", el) && ($("#rl-again", el).onclick = () => { sh.close(); sheetReel(i); });
  $("#i-loc", el) && ($("#i-loc", el).onclick = async () => { await locateItem(i.id); refresh(); });
  $("#i-del", el).onclick = async () => { if (!confirm(`Видалити «${i.title}»?`)) return; await run(() => api("delete", { table: "wed_items", id: i.id })); sh.close(); reload(); toast("Видалено"); };
}

function sheetEdit(i) {
  const cats = i.kind === "venue" ? VENUE_CATS : i.kind === "vendor" ? VENDOR_CATS : IDEA_CATS;
  const sh = sheet("Редагувати", `
    <label class="f">Назва</label><input class="in" id="e-title" value="${esc(i.title)}">
    <label class="f">Категорія</label>${sel("e-cat", [...new Set(["", ...cats, i.category || ""])], i.category || "")}
    <label class="f">Адреса</label><div class="row"><input class="in grow" id="e-addr" value="${esc(i.address || "")}"><button class="btn ghost sm" id="e-geo">📍 Знайти</button></div>
    <button class="btn soft sm" id="e-ai-loc" style="margin-top:6px">🔎 ШІ: знайти адресу в Instagram / Google</button>
    <div class="small muted" id="e-geo-r">${i.lat ? `Точка: ${(+i.lat).toFixed(5)}, ${(+i.lng).toFixed(5)}` : "Точки на карті немає"}</div>
    <div class="minimap" id="e-map" style="margin-top:8px"></div><p class="tiny muted">Можна тицьнути на карту, щоб поставити точку вручну.</p>
    <label class="f">Головне посилання</label><input class="in" id="e-url" value="${esc(i.url || "")}">
    <label class="f">Інші сторінки (по одній в рядку)</label><textarea class="in" id="e-links" style="min-height:60px">${esc((i.links || []).join("\n"))}</textarea>
    <label class="f">Контакт</label><input class="in" id="e-contact" value="${esc(i.contact || "")}">
    <div class="grid2"><div><label class="f">Ціна / кошторис</label><input class="in" type="number" id="e-price" value="${esc(i.price_total ?? "")}"></div>
    <div><label class="f">Валюта</label>${sel("e-cur", ["UAH", "USD", "EUR"], i.currency || "UAH")}</div></div>
    <label class="f">Теги (через кому)</label><input class="in" id="e-tags" value="${esc((i.tags || []).join(", "))}">
    <button class="btn rose block" id="e-save" style="margin-top:14px">Зберегти</button>`);
  let lat = i.lat, lng = i.lng, mk = null;
  const m = L.map($("#e-map", sh.el)).setView(lat ? [lat, lng] : [48.9226, 24.7111], lat ? 14 : 10);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png").addTo(m);
  const setPt = (a, b) => { lat = a; lng = b; mk ? mk.setLatLng([a, b]) : (mk = L.marker([a, b], { icon: pinIcon() }).addTo(m)); $("#e-geo-r").textContent = `Точка: ${a.toFixed(5)}, ${b.toFixed(5)}`; };
  if (lat) setPt(+lat, +lng);
  m.on("click", (e) => setPt(e.latlng.lat, e.latlng.lng));
  setTimeout(() => m.invalidateSize(), 80);
  $("#e-geo").onclick = async () => {
    const a = $("#e-addr").value.trim(); if (!a) return;
    const g = await run(() => geocodeSmart(geoQ(a)), "Шукаю адресу…");
    if (g) { setPt(g.lat, g.lng); m.setView([g.lat, g.lng], g.approx ? 13 : 16); toast(g.approx ? "Знайшов лише населений пункт — уточни точку тапом по карті" : "Знайдено"); } else toast("Не знайшов — постав точку вручну на карті");
  };
  $("#e-ai-loc").onclick = async () => {
    await save("wed_items", { kind: i.kind, title: $("#e-title").value.trim() || i.title, url: $("#e-url").value.trim() || null }, i.id).catch(() => {});
    busy(true, "ШІ шукає адресу… ~30 с");
    try { const r = await api("ai_locate", { id: i.id }); $("#e-addr").value = r.address || ""; let g = r.located ? { lat: r.row.lat, lng: r.row.lng } : null;
      if (!g || r.approx) g = await geocodeSmart(r.address) || g;
      if (g) { setPt(g.lat, g.lng); m.setView([g.lat, g.lng], 15); } toast(`Знайдено: ${r.address}${g ? "" : " — точку постав тапом"}`); }
    catch (e) { toast(e.message); } finally { busy(false); }
  };
  $("#e-save").onclick = async () => {
    const row = { kind: i.kind, title: $("#e-title").value.trim() || i.title, category: $("#e-cat").value || null, address: $("#e-addr").value.trim() || null, lat, lng,
      url: $("#e-url").value.trim() || null, links: $("#e-links").value.split("\n").map((s) => s.trim()).filter(Boolean), contact: $("#e-contact").value.trim() || null,
      price_total: $("#e-price").value === "" ? null : +$("#e-price").value, currency: $("#e-cur").value, tags: $("#e-tags").value.split(",").map((s) => s.trim()).filter(Boolean) };
    await run(() => save("wed_items", row, i.id)); sh.close(); await reload(); openItem(i.id);
  };
}

// порівняння
function sheetCompare(items) {
  const rows = [
    ["Статус", (i) => `<span class="pill st-${i.status}">${ST[i.status]}</span>`],
    ["Кошторис", (i) => `<b>${fmtMoney(i.price_total, i.currency)}</b>`],
    ["Категорія", (i) => esc(i.category || "—")],
    ["Оцінка", (i) => i.rating ? "★".repeat(i.rating) : "—"],
    ["Місткість", (i) => esc(i.card?.capacity || "—")],
    ["Передоплата", (i) => esc(i.card?.deposit || "—")],
    ["Входить", (i) => ul(i.card?.included)],
    ["Окремо", (i) => ul(i.card?.not_included)],
    ["Умови", (i) => ul(i.card?.conditions)],
    ["Плюси", (i) => ul(i.card?.pros)],
    ["Мінуси", (i) => ul(i.card?.cons)],
    ["Адреса", (i) => esc(i.address || "—")],
  ];
  function ul(a) { return a?.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "—"; }
  const sh = sheet("Порівняння", `<div class="cmp"><table><tr><th></th>${items.map((i) => `<th><a href="#" data-o="${i.id}">${esc(i.title)}</a></th>`).join("")}</tr>
    ${rows.map(([n, f]) => `<tr><td>${n}</td>${items.map((i) => `<td>${f(i)}</td>`).join("")}</tr>`).join("")}</table></div>
    <button class="btn rose block" id="c-ai" style="margin-top:14px">✨ Висновок ШІ</button><div id="c-out" class="md card" style="margin-top:10px;display:none"></div>`);
  $$("[data-o]", sh.el).forEach((a) => a.onclick = (e) => { e.preventDefault(); openItem(a.dataset.o); });
  $("#c-ai", sh.el).onclick = async () => {
    const r = await run(() => api("ai_compare", { ids: items.map((i) => i.id) }), "ШІ порівнює…");
    const o = $("#c-out", sh.el); o.style.display = "block"; o.innerHTML = md(r.text);
  };
}
function md(t) {
  return esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").split(/\n/).map((l) => /^\s*[-•*]\s+/.test(l) ? `<li>${l.replace(/^\s*[-•*]\s+/, "")}</li>` : l.trim() ? `<p>${l}</p>` : "").join("").replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);
}

// рілз: кадри знімаємо в браузері (з запису екрана або скрінів), ШІ їх розглядає
const toB64 = (canvas, q = 0.8) => canvas.toDataURL("image/jpeg", q).split(",")[1];
function drawScaled(src, w, h, max = 640) {
  const k = Math.min(1, max / Math.max(w, h)); const c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext("2d").drawImage(src, 0, 0, c.width, c.height); return c;
}
async function videoFrames(file, n) {
  const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = URL.createObjectURL(file);
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error("Не вдалося відкрити відео")); v.load(); });
  const d = isFinite(v.duration) && v.duration > 0 ? v.duration : 10, out = [];
  for (let i = 0; i < n; i++) {
    v.currentTime = Math.min(d - 0.05, d * (i + 0.5) / n);
    await new Promise((r) => { v.onseeked = r; setTimeout(r, 2500); });
    out.push(toB64(drawScaled(v, v.videoWidth, v.videoHeight)));
  }
  URL.revokeObjectURL(v.src); return out;
}
async function filesToFrames(files) {
  const list = [...files]; const vids = list.filter((f) => f.type.startsWith("video")), imgs = list.filter((f) => f.type.startsWith("image"));
  const out = [];
  for (const f of imgs.slice(0, 8)) { const b = await createImageBitmap(f); out.push(toB64(drawScaled(b, b.width, b.height, 768))); }
  const left = 8 - out.length;
  for (const f of vids) { if (out.length >= 8) break; out.push(...await videoFrames(f, Math.max(2, Math.min(6, Math.floor(left / vids.length))))); }
  return out.slice(0, 8);
}
function sheetReel(i) {
  const sh = sheet(i ? "🎬 Розібрати рілз ще раз" : "🎬 Рілз / ТікТок", `
    <label class="f">Посилання</label><input class="in" id="rl-url" value="${esc(i?.url || "")}" placeholder="https://www.instagram.com/reel/… або tiktok.com/…" inputmode="url">
    <label class="f">Що в рілзі (необов'язково)</label><textarea class="in" id="rl-text" placeholder="Напр.: ідея пози для фото біля води на заході сонця"></textarea>
    <label class="f">📸 Запис екрана або скріни з рілза — ШІ розгляне кадри</label>
    <input class="in" type="file" id="rl-files" accept="video/*,image/*" multiple>
    <p class="tiny muted">Instagram не пускає ШІ до своїх відео. Щоб ШІ «подивився» рілз: зроби запис екрана, поки рілз грає (або 2–4 скріни), і додай сюди. TikTok обкладинку ШІ бачить і без цього. Посилання зберігається завжди — рілз можна відкрити з картки.</p>
    <button class="btn rose block" id="rl-go">✨ Зберегти ${i ? "і розібрати" : "ідею"}</button>`);
  if (!i) setTimeout(async () => { try { const t = await navigator.clipboard?.readText?.(); if (t && /instagram|tiktok|youtu/.test(t)) $("#rl-url", sh.el).value = t.trim(); } catch (_) {} }, 100);
  $("#rl-go", sh.el).onclick = async () => {
    const url = $("#rl-url", sh.el).value.trim(), text = $("#rl-text", sh.el).value.trim(), files = $("#rl-files", sh.el).files;
    if (!url && !text && !files.length) return toast("Встав посилання");
    try {
      const r = await run(async () => {
        let frames = [];
        if (files.length) { busy(false); busy(true, "Знімаю кадри з відео…"); frames = await filesToFrames(files); }
        busy(false); busy(true, frames.length ? `ШІ розглядає ${frames.length} кадр(ів)…` : "ШІ читає опис…");
        return api("ai_reel", { id: i?.id, url, text, frames });
      }, "Зберігаю…");
      sh.close(); S.tab = "ideas"; S.sub.ideas = "reel"; await reload();
      toast(r.understood ? "✨ Ідею збережено" : "Рілз збережено з посиланням. Ідею ШІ не розібрав — додай запис екрана або скріни: картка → «📸 Розібрати ще раз»");
    } catch (_) {}
  };
}

// референс (фото/посилання)
async function compress(file) {
  const img = await createImageBitmap(file); const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = img.width * k; c.height = img.height * k;
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
}
function sheetReference(i) {
  const sh = sheet(i ? "🖼️ Референс" : "🖼️ Новий референс", `
    ${i?.image_url ? `<img src="${esc(i.image_url)}" style="width:100%;border-radius:14px;margin-bottom:8px">` : ""}
    <label class="f">Назва</label><input class="in" id="rf-title" value="${esc(i?.title || "")}" placeholder="Напр.: Букет нареченої півонії">
    <label class="f">Категорія</label>${sel("rf-cat", IDEA_CATS, i?.category || "Декор")}
    <label class="f">${i?.image_path ? "Замінити фото" : "Фото / скрін"}</label><input class="in" type="file" accept="image/*" id="rf-file">
    <label class="f">Посилання</label><input class="in" id="rf-url" value="${esc(i?.url || "")}" placeholder="Pinterest, Instagram…">
    <label class="f">Коментар</label><textarea class="in" id="rf-note">${esc(i?.notes?.[0]?.text || "")}</textarea>
    ${i ? `<label class="row" style="margin:12px 0"><input type="checkbox" class="check" id="rf-ch" ${i.status === "chosen" ? "checked" : ""}> Беремо</label>` : ""}
    ${i ? `<div style="margin:10px 0">${whoLine(i)}</div>` : ""}
    <div class="row" style="margin-top:12px"><button class="btn rose grow" id="rf-save">Зберегти</button>${i ? `<button class="btn danger" id="rf-del">🗑</button>` : ""}</div>`);
  $("#rf-save", sh.el).onclick = async () => {
    const title = $("#rf-title", sh.el).value.trim() || "Референс";
    await run(async () => {
      let image_path = i?.image_path || null;
      const f = $("#rf-file", sh.el).files[0];
      if (f) {
        const blob = await compress(f).catch(() => f);
        const u = await api("upload_url", { ext: "jpg" });
        const put = await fetch(u.signedUrl, { method: "PUT", headers: { "content-type": "image/jpeg", "x-upsert": "false" }, body: blob });
        if (!put.ok) throw new Error("Фото не завантажилось (" + put.status + ")");
        image_path = u.path;
      }
      const note = $("#rf-note", sh.el).value.trim();
      const notes = note ? [{ by: i?.notes?.[0]?.by || S.me.id, by_name: i?.notes?.[0]?.by_name || S.me.display_name, at: i?.notes?.[0]?.at || new Date().toISOString(), text: note }] : [];
      await save("wed_items", { kind: "reference", title, category: $("#rf-cat", sh.el).value, url: $("#rf-url", sh.el).value.trim() || null, image_path, notes, ...(i ? { status: $("#rf-ch", sh.el).checked ? "chosen" : "idea" } : {}) }, i?.id);
    }, "Зберігаю…");
    sh.close(); reload();
  };
  i && ($("#rf-del", sh.el).onclick = async () => { if (!confirm("Видалити?")) return; await run(() => api("delete", { table: "wed_items", id: i.id })); sh.close(); reload(); });
}

// справа / побажання
function sheetSimple(kind, i) {
  const isTask = kind === "task";
  const sh = sheet(isTask ? (i ? "Справа" : "Нова справа") : (i ? "Побажання" : "Нове побажання"), `
    <label class="f">${isTask ? "Що зробити" : "Побажання"}</label><input class="in" id="s-title" value="${esc(i?.title || "")}" placeholder="${isTask ? "Забронювати ресторан" : "Хочемо живу музику на церемонії"}">
    <label class="f">${isTask ? "Розділ" : "Категорія"}</label>${sel("s-cat", isTask ? ["", "Локація", "Підрядники", "Гості", "Документи/РАЦС", "Образи", "Декор", "Фінанси", "Інше"] : ["Хочемо", "Не хочемо", ...IDEA_CATS], i?.category || (isTask ? "" : "Хочемо"))}
    ${isTask ? `<label class="f">Термін</label><input class="in" type="date" id="s-due" value="${esc(i?.due_date || "")}">` : ""}
    <label class="f">Деталі</label><textarea class="in" id="s-note">${esc(i?.notes?.[0]?.text || "")}</textarea>
    ${i ? `<div style="margin:10px 0">${whoLine(i)}</div>` : ""}
    <div class="row" style="margin-top:12px"><button class="btn rose grow" id="s-save2">Зберегти</button>${i ? `<button class="btn danger" id="s-del">🗑</button>` : ""}</div>`);
  $("#s-save2", sh.el).onclick = async () => {
    const title = $("#s-title", sh.el).value.trim(); if (!title) return toast("Порожньо");
    const note = $("#s-note", sh.el).value.trim();
    const row = { kind, title, category: $("#s-cat", sh.el).value || null, notes: note ? [{ by: i?.notes?.[0]?.by || S.me.id, by_name: i?.notes?.[0]?.by_name || S.me.display_name, at: i?.notes?.[0]?.at || new Date().toISOString(), text: note }] : [] };
    if (isTask) row.due_date = $("#s-due", sh.el).value || null;
    await run(() => save("wed_items", row, i?.id)); sh.close(); reload();
  };
  i && ($("#s-del", sh.el).onclick = async () => { if (!confirm("Видалити?")) return; await run(() => api("delete", { table: "wed_items", id: i.id })); sh.close(); reload(); });
}

// гість
function sheetGuest(g) {
  const sideDefault = g?.side || (S.sub.guests !== "all" ? S.sub.guests : (S.me?.username === "вікуся" ? "bride" : "groom"));
  const groups = [...new Set(S.guests.map((x) => x.group_name).filter(Boolean))];
  const sh = sheet(g ? "Гість" : "Новий гість", `
    <div class="row" style="margin-bottom:4px">${[["bride", "👰‍♀️ Сторона Вікусі"], ["groom", "🤵 Сторона Нестора"]].map(([k, n]) => `<button class="chip ${k === sideDefault ? "on" : ""}" data-side="${k}">${n}</button>`).join("")}</div>
    <label class="f">Ім'я *</label><input class="in" id="g-name" value="${esc(g?.name || "")}" placeholder="Тітка Оля / Сім'я Петренків">
    <div class="grid2"><div><label class="f">Хто це</label><input class="in" id="g-rel" value="${esc(g?.relation || "")}" placeholder="тітка, друг…"></div>
      <div><label class="f">Група</label><input class="in" id="g-grp" list="grp-list" value="${esc(g?.group_name || "")}" placeholder="Родина, Друзі, Робота"><datalist id="grp-list">${groups.map((x) => `<option value="${esc(x)}">`).join("")}</datalist></div></div>
    <div class="grid2"><div><label class="f">+ дорослих з ним</label><input class="in" type="number" min="0" id="g-plus" value="${g?.plus_ones || 0}"></div>
      <div><label class="f">Дітей</label><input class="in" type="number" min="0" id="g-kids" value="${g?.kids || 0}"></div></div>
    <label class="f">Статус</label><div class="row wrap">${GSTATUS.map(([k, n]) => `<button class="chip ${k === (g?.status || "planned") ? "on" : ""}" data-gs2="${k}">${n}</button>`).join("")}</div>
    <div class="grid2"><div><label class="f">Телефон</label><input class="in" id="g-phone" value="${esc(g?.phone || "")}" inputmode="tel"></div>
      <div><label class="f">Стіл</label><input class="in" id="g-table" value="${esc(g?.table_no || "")}"></div></div>
    <label class="f">Нотатки (алергії, трансфер, ночівля…)</label><textarea class="in" id="g-notes" style="min-height:60px">${esc(g?.notes || "")}</textarea>
    ${g ? `<div style="margin:10px 0">${whoLine(g)}</div>` : ""}
    <div class="row" style="margin-top:12px"><button class="btn rose grow" id="g-save">Зберегти</button>${g ? `<button class="btn danger" id="g-del">🗑</button>` : ""}</div>
    ${!g ? `<button class="btn ghost block" id="g-save-more" style="margin-top:8px">Зберегти і додати ще</button>` : ""}`);
  let side = sideDefault, status = g?.status || "planned";
  $$("[data-side]", sh.el).forEach((b) => b.onclick = () => { side = b.dataset.side; $$("[data-side]", sh.el).forEach((x) => x.classList.toggle("on", x === b)); });
  $$("[data-gs2]", sh.el).forEach((b) => b.onclick = () => { status = b.dataset.gs2; $$("[data-gs2]", sh.el).forEach((x) => x.classList.toggle("on", x === b)); });
  const doSave = async (more) => {
    const name = $("#g-name", sh.el).value.trim(); if (!name) return toast("Вкажи ім'я");
    const row = { side, name, relation: $("#g-rel", sh.el).value.trim() || null, group_name: $("#g-grp", sh.el).value.trim() || null, plus_ones: +$("#g-plus", sh.el).value || 0, kids: +$("#g-kids", sh.el).value || 0,
      status, phone: $("#g-phone", sh.el).value.trim() || null, table_no: $("#g-table", sh.el).value.trim() || null, notes: $("#g-notes", sh.el).value.trim() || null };
    await run(() => save("wed_guests", row, g?.id));
    if (more) { ["#g-name", "#g-rel", "#g-phone", "#g-notes", "#g-table"].forEach((s) => $(s, sh.el).value = ""); $("#g-plus", sh.el).value = 0; $("#g-kids", sh.el).value = 0; $("#g-name", sh.el).focus(); toast(`${name} додано`); S._keepScroll = true; reload(true); }
    else { sh.close(); S._keepScroll = true; reload(); }
  };
  $("#g-save", sh.el).onclick = () => doSave(false);
  $("#g-save-more", sh.el) && ($("#g-save-more", sh.el).onclick = () => doSave(true));
  g && ($("#g-del", sh.el).onclick = async () => { if (!confirm(`Видалити ${g.name}?`)) return; await run(() => api("delete", { table: "wed_guests", id: g.id })); sh.close(); reload(); });
}

// ---------- старт ----------
if (S.token) { $("#app").innerHTML = `<div class="loading"><div><div class="spin"></div>Завантажую…</div></div>`; reload(); } else renderLogin();
const idle = () => S.token && document.visibilityState === "visible" && !$(".sheet-bg") && !(S.tab === "venues" && S.sub.venues === "map") && !(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName));
setInterval(() => { if (idle()) { S._keepScroll = true; reload(true); } }, 30000);
document.addEventListener("visibilitychange", () => { if (idle()) { S._keepScroll = true; reload(true); } });
})();
