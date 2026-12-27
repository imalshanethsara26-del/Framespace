import { api, clearExpiredDownloads } from "./api.js";
import { GROUP_INVITE_URL, BOT_STATUS_POLL_MS } from "./config.js";

const DOWNLOAD_ERR_SI = "ඩවුන්ලෝඩ් දෝෂයක් නිසා queue එක cancel වුණා. නැවත try කරන්න.";
const BASE_TITLE = "FRAMEPLUSE";
const APP_BUILD = "fp-2026-12-27-purge-12h";
const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // උපරිම පැය 12

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const FINE_POINTER = matchMedia("(pointer: fine)").matches;
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  tab: "movie",
  page: 1,
  mode: "browse",
  query: "",
  favOnly: false,
  pending: null,
  current: null,
  hero: { index: 0, timer: null, items: [] },
  suggestToken: 0,
};

const gridView = $("#grid-view");
const detailView = $("#detail-view");
const shareView = $("#share-view");
const wakeBanner = $("#wake-banner");
const toastEl = $("#toast");
const searchEl = $("#search");
const suggestEl = $("#suggest");
const pbar = $("#pbar");

let toastTimer = null;
function toast(msg, kind = "") {
  toastEl.textContent = msg;
  toastEl.className = "toast show " + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 4200);
}
function showWake(show) { wakeBanner.classList.toggle("hidden", !show); }

let pbarTimer = null;
function progressStart() { clearTimeout(pbarTimer); pbar?.classList.remove("done"); pbar?.classList.add("on"); }
function progressDone() { pbar?.classList.remove("on"); pbar?.classList.add("done"); pbarTimer = setTimeout(() => pbar?.classList.remove("done"), 500); }
function track(p) { progressStart(); p.then(progressDone, progressDone); return p; }

/* ---------- full cache purge + 12h TTL ---------- */
const FAV_KEY = "fp_favs_v1";
const HIST_KEY = "fp_search_hist_v1";
const BUILD_KEY = "fp_build_v1";
const CACHE_META_KEY = "fp_cache_meta_v1";
const PRESERVE_KEYS = new Set([FAV_KEY, HIST_KEY, BUILD_KEY, CACHE_META_KEY]);

const readMap = k => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const writeMap = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

async function purgeAllBrowserCaches() {
  // 1) Service Worker CacheStorage drop
  try {
    if ("caches" in window) {
      const names = await caches.keys();
      await Promise.all(names.map(n => caches.delete(n)));
    }
  } catch {}

  // 2) sessionStorage drop (except meta)
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k && k !== CACHE_META_KEY) sessionStorage.removeItem(k);
    }
  } catch {}

  // 3) localStorage drop (keep only favorites, history, build, meta)
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && !PRESERVE_KEYS.has(k)) toRemove.push(k);
    }
    toRemove.forEach(k => localStorage.removeItem(k));
  } catch {}

  // 4) api.js internal clear hooks if available
  try { if (typeof api.clearCache === "function") api.clearCache(); } catch {}
  try { if (typeof api.resetCache === "function") api.resetCache(); } catch {}
  try { clearExpiredDownloads(); } catch {}
}

function dropExpiredCache(forcePurge = false) {
  const now = Date.now();
  let buildChanged = false;
  try {
    const prevBuild = localStorage.getItem(BUILD_KEY);
    if (prevBuild !== APP_BUILD) buildChanged = true;
    localStorage.setItem(BUILD_KEY, APP_BUILD);
  } catch {}

  if (forcePurge || buildChanged) {
    purgeAllBrowserCaches();
    writeMap(CACHE_META_KEY, { purgedAt: now });
    return;
  }

  const meta = readMap(CACHE_META_KEY);
  if (!meta.purgedAt || (now - Number(meta.purgedAt)) > CACHE_MAX_AGE_MS) {
    purgeAllBrowserCaches();
    writeMap(CACHE_META_KEY, { purgedAt: now });
  }
}

function callApiFresh(fn, ...args) {
  if (typeof fn !== "function") return Promise.resolve([]);
  try {
    return fn(...args, { force: true, bypassCache: true, cacheBust: APP_BUILD });
  } catch {
    return fn(...args);
  }
}

const isFav = url => !!readMap(FAV_KEY)[url];
function toggleFav(item) {
  const f = readMap(FAV_KEY);
  if (f[item.url]) { delete f[item.url]; toast("Favorites වලින් අයින් කළා", ""); }
  else { f[item.url] = { url: item.url, title: item.title, poster: item.poster, type: item.type, year: item.year || "" }; toast("❤️ Favorites වලට දැම්මා", "ok"); }
  writeMap(FAV_KEY, f);
  updateFavBadge();
  return !!f[item.url];
}
function updateFavBadge() {
  const n = Object.keys(readMap(FAV_KEY)).length;
  const c = $("#favcount");
  if (!c) return;
  c.textContent = n;
  c.classList.toggle("hidden", n === 0);
}

/* ---------- bot status & dynamic tab title ---------- */
const botPill = $("#bot-status");
const dockBadge = $("#dock-badge");
let lastBotStatus = null;

function renderBotStatus(json) {
  lastBotStatus = json;
  if (!botPill) return;
  const online = !!(json && json.whatsapp_online);
  const active = Number(json?.total_active_movies) || 0;
  const queue = Number(json?.queue_length ?? json?.queued) || 0;
  const uploading = Number(json?.uploading) || active;
  const totalBusy = uploading + queue;
  const bits = [];
  if (uploading > 0) bits.push("Uploading: " + uploading);
  if (queue > 0) bits.push("Queue: " + queue);

  botPill.classList.toggle("online", online);
  botPill.classList.toggle("offline", !online);
  botPill.innerHTML = '<span class="dot"></span>' + (online ? "Bot Online" : "Bot Offline") +
    (bits.length ? ' <span class="count">· ' + bits.join(" · ") + "</span>" : "");

  if (dockBadge) {
    dockBadge.textContent = String(totalBusy);
    dockBadge.classList.toggle("hidden", totalBusy <= 0);
  }
  document.title = totalBusy > 0 ? `(${totalBusy}) Uploading… • ${BASE_TITLE}` : BASE_TITLE;
}
async function pollBotStatus() { renderBotStatus(await api.fetchBotStatus()); }
setInterval(pollBotStatus, BOT_STATUS_POLL_MS);
pollBotStatus();

$("#dock-phone")?.addEventListener("click", () => {
  const j = lastBotStatus;
  if (!j) return toast("📱 Bot status check කරමින්…", "");
  const q = Number(j.queue_length ?? j.queued) || 0;
  const u = Number(j.uploading ?? j.total_active_movies) || 0;
  toast(`📱 Bot ${j.whatsapp_online ? "Online" : "Offline"} · Uploading: ${u} · Queue: ${q}`, j.whatsapp_online ? "ok" : "err");
});

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- 3D jet -> phone launch & burst ---------- */
function burst(x, y) {
  if (REDUCED_MOTION) return;
  const host = $("#burst");
  if (!host) return;
  const colors = ["#00e676", "#ffc94d", "#ff2a55", "#ffffff"];
  for (let i = 0; i < 22; i++) {
    const s = document.createElement("span");
    s.className = "spark";
    const a = (Math.PI * 2 * i) / 22 + Math.random() * .5;
    const d = 50 + Math.random() * 100;
    s.style.cssText = `left:${x}px;top:${y}px;background:${colors[i % colors.length]};--dx:${Math.cos(a) * d}px;--dy:${Math.sin(a) * d}px`;
    host.appendChild(s);
    setTimeout(() => s.remove(), 880);
  }
}

function launchJetToPhone(fromEl) {
  if (REDUCED_MOTION) return;
  const dock = $("#dock-phone");
  const r1 = fromEl?.getBoundingClientRect();
  const r2 = dock?.getBoundingClientRect();
  const startX = r1 ? r1.left + r1.width / 2 : innerWidth / 2;
  const startY = r1 ? r1.top + r1.height / 2 : innerHeight - 90;
  const endX = r2 ? r2.left + r2.width / 2 : innerWidth - 40;
  const endY = r2 ? r2.top + r2.height / 2 : innerHeight - 40;
  const dx = endX - startX;
  const dy = endY - startY;

  const trail = document.createElement("div");
  trail.className = "jet-trail";
  trail.style.left = (startX - 5) + "px";
  trail.style.top = (startY - 5) + "px";
  document.body.appendChild(trail);

  const jet = document.createElement("div");
  jet.className = "jet-fly";
  jet.textContent = "✈️";
  jet.style.left = (startX - 14) + "px";
  jet.style.top = (startY - 14) + "px";
  document.body.appendChild(jet);

  requestAnimationFrame(() => {
    trail.style.transform = `translate3d(${dx * 0.72}px, ${dy * 0.72}px, 0) scale(2.2)`;
    trail.style.opacity = "0";
    jet.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(.62) rotate(28deg)`;
    jet.style.opacity = "0.15";
  });
  burst(startX, startY);
  setTimeout(() => {
    jet.remove();
    trail.remove();
    dock?.classList.add("pulse");
    setTimeout(() => dock?.classList.remove("pulse"), 360);
  }, 860);
}

/* ---------- tabs & search ---------- */
const glider = $(".tab-glider");
function moveGlider() {
  const active = $(".tab.active");
  if (active && glider) { glider.style.left = active.offsetLeft + "px"; glider.style.width = active.offsetWidth + "px"; }
}
$$(".tab").forEach(t => t.addEventListener("click", () => {
  if (state.tab === t.dataset.tab) return;
  state.tab = t.dataset.tab;
  state.favOnly = false;
  $("#favtoggle")?.classList.remove("on");
  $$(".tab").forEach(x => x.classList.toggle("active", x === t));
  moveGlider();
  state.page = 1; state.mode = "browse";
  searchEl.value = ""; hideSuggest(); syncClearBtn();
  goBrowse();
}));

$("#favtoggle")?.addEventListener("click", () => {
  state.favOnly = !state.favOnly;
  $("#favtoggle").classList.toggle("on", state.favOnly);
  if (state.favOnly) renderFavorites();
  else goBrowse();
});
updateFavBadge();

function renderFavorites() {
  state.mode = "browse";
  showView("grid");
  const favs = Object.values(readMap(FAV_KEY)).filter(f => f.type === state.tab);
  gridView.innerHTML = favs.length
    ? '<div class="grid">' + favs.map(f => cardHTML(f, f.type)).join("") + "</div>"
    : '<div class="emptybox"><div class="e-ico">🫥</div><div>තවම favorites වලට දාලා නෑ.</div></div>';
}

const getHist = () => { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch { return []; } };
function pushHist(q) { writeMap(HIST_KEY, [q, ...getHist().filter(x => x !== q)].slice(0, 8)); }
function syncClearBtn() { $("#clearq")?.classList.toggle("hidden", !searchEl.value); }

let suggestTimer = null;
searchEl.addEventListener("input", () => {
  syncClearBtn();
  const q = searchEl.value.trim();
  clearTimeout(suggestTimer);
  if (q.length < 2) { q.length === 0 ? showHistory() : hideSuggest(); return; }
  suggestTimer = setTimeout(() => liveSuggest(q), 300);
});
searchEl.addEventListener("focus", () => { if (!searchEl.value.trim()) showHistory(); });
searchEl.addEventListener("keydown", async e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { moveSuggestActive(e.key === "ArrowDown" ? 1 : -1); e.preventDefault(); return; }
  if (e.key === "Escape") { hideSuggest(); return; }
  if (e.key !== "Enter") return;
  const active = $(".sg-item.active", suggestEl);
  if (active) { active.click(); return; }
  runSearchFromInput();
});
document.addEventListener("click", e => { if (!e.target.closest(".searchbox")) hideSuggest(); });
$("#clearq")?.addEventListener("click", () => { searchEl.value = ""; syncClearBtn(); hideSuggest(); state.mode = "browse"; state.page = 1; goBrowse(); searchEl.focus(); });

function hideSuggest() { suggestEl?.classList.add("hidden"); if (suggestEl) suggestEl.innerHTML = ""; state.suggestToken++; }
function showHistory() {
  const h = getHist();
  if (!h.length || !suggestEl) return hideSuggest();
  suggestEl.innerHTML = '<div class="sg-head">Recent searches</div>' + h.map(q =>
    '<button class="sg-item" data-q="' + esc(q) + '"><span class="sg-thumb">🕘</span><span class="sg-t"><b>' + esc(q) + '</b></span></button>'
  ).join("");
  suggestEl.classList.remove("hidden");
  $$(".sg-item", suggestEl).forEach(b => b.addEventListener("click", () => { searchEl.value = b.dataset.q; syncClearBtn(); runSearchFromInput(); }));
}
async function liveSuggest(q) {
  const token = ++state.suggestToken;
  try {
    const fn = state.tab === "movie" ? api.searchMoviesCached : api.searchTvCached;
    const data = await callApiFresh(fn, q);
    if (token !== state.suggestToken || !suggestEl) return;
    const list = normalizeList(data).slice(0, 7);
    suggestEl.innerHTML = list.length
      ? '<div class="sg-head">Quick results</div>' + list.map((it, i) => {
          const t = it.title || it.name || "Untitled";
          const p = it.poster || it.image || it.thumbnail || "";
          const y = it.year || "";
          const r = it.imdb_rating || it.imdb || it.rating || "";
          return '<button class="sg-item" data-i="' + i + '">' +
            (p ? '<img loading="lazy" src="' + esc(p) + '" alt="" onerror="this.remove()">' : '<span class="sg-thumb">🎬</span>') +
            '<span class="sg-t"><b>' + esc(t) + '</b><span>' + esc([y, r ? "★ " + r : ""].filter(Boolean).join(" · ")) + '</span></span>' +
            '<span class="sg-type">' + (state.tab === "movie" ? "MOVIE" : "TV") + '</span></button>';
        }).join("")
      : '<div class="sg-head">No quick matches — Enter ඔබලා full search කරන්න</div>';
    suggestEl.classList.remove("hidden");
    $$(".sg-item", suggestEl).forEach(b => b.addEventListener("click", () => { searchEl.value = q; syncClearBtn(); runSearchFromInput(); }));
  } catch {}
}
function moveSuggestActive(dir) {
  const items = $$(".sg-item", suggestEl);
  if (!items.length) return;
  const cur = items.indexOf($(".sg-item.active", suggestEl));
  const next = (cur + dir + items.length) % items.length;
  items.forEach((b, i) => b.classList.toggle("active", i === next));
}
function runSearchFromInput() {
  const q = searchEl.value.trim();
  hideSuggest();
  if (!q) { state.mode = "browse"; state.page = 1; goBrowse(); return; }
  pushHist(q);
  state.mode = "search"; state.query = q;
  renderSearch(q);
}

/* ---------- views & cards ---------- */
function showView(name) {
  gridView.classList.toggle("hidden", name !== "grid");
  detailView.classList.toggle("hidden", name !== "detail");
  shareView.classList.toggle("hidden", name !== "share");
  window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? "auto" : "smooth" });
}
function reelLoaderHTML(label = "Loading...") { return '<div class="reel-loader"><div class="reel-ring"></div><div>' + esc(label) + '</div></div>'; }
function skeletonGrid(n = 12) {
  return reelLoaderHTML("Loading catalog...") + '<div class="grid">' + Array.from({ length: n }, () =>
    '<div class="skel"><div class="sk-img"></div><div class="sk-line"></div></div>'
  ).join("") + "</div>";
}
function pagerHTML(page) {
  return '<div class="pager"><button id="prev" ' + (page <= 1 ? "disabled" : "") + '>‹ Prev</button><span class="pnum">Page ' + page + '</span><button id="next">Next ›</button></div>';
}
function normalizeList(data) {
  if (Array.isArray(data)) return data;
  for (const k of ["results", "data", "movies", "series", "list"]) if (Array.isArray(data?.[k])) return data[k];
  return [];
}
const HEART_SVG = '<svg viewBox="0 0 24 24"><path d="M19 14c1.5-1.4 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3.4 1-4.5 2.5C10.9 4 9.3 3 7.5 3A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.1 3 5.5l7 7z"/></svg>';

function cardHTML(item, type) {
  const url = item.url || item.link || item.href || "";
  const title = item.title || item.name || "Untitled";
  const poster = item.poster || item.image || item.thumbnail || "";
  const year = item.year || "";
  const imdb = item.imdb_rating || item.imdb || item.rating || "";
  const initial = esc((title.trim()[0] || "🎬").toUpperCase());
  return '<div class="card" data-url="' + esc(url) + '" data-type="' + type + '" data-title="' + esc(title) + '" data-poster="' + esc(poster) + '" data-year="' + esc(year) + '">' +
    '<button class="fav' + (isFav(url) ? " on" : "") + '" aria-label="favorite">' + HEART_SVG + '</button>' +
    '<div class="thumb"><span class="ph">' + initial + '</span>' +
    (poster ? '<img loading="lazy" decoding="async" src="' + esc(poster) + '" alt="' + esc(title) + '" onerror="this.remove()">' : '') +
    '</div><div class="cmeta"><div class="ctitle">' + esc(title) + '</div>' +
    '<div class="csub">' + (year ? '<span class="cyear">' + esc(year) + '</span>' : '') +
    (imdb ? '<span class="badge-imdb">' + esc(imdb) + '</span>' : '') +
    '</div></div></div>';
}

gridView.addEventListener("click", e => {
  const card = e.target.closest(".card");
  if (!card) return;
  const favBtn = e.target.closest(".fav");
  if (favBtn) {
    e.stopPropagation();
    const on = toggleFav({ url: card.dataset.url, title: card.dataset.title, poster: card.dataset.poster, type: card.dataset.type, year: card.dataset.year });
    favBtn.classList.toggle("on", on);
    if (state.favOnly) renderFavorites();
    return;
  }
  openDetail({ url: card.dataset.url, type: card.dataset.type, title: card.dataset.title, poster: card.dataset.poster, year: card.dataset.year });
});

/* ---------- hero & browse ---------- */
function destroyHero() { clearInterval(state.hero.timer); state.hero.timer = null; }
function buildHero(items) {
  destroyHero();
  const picks = items.filter(i => i.poster || i.image || i.thumbnail).slice(0, 6);
  if (!picks.length) return "";
  state.hero.items = picks; state.hero.index = 0;
  return '<div class="hero" id="hero">' +
    picks.map((it, i) => '<div class="hero-slide' + (i === 0 ? " on" : "") + '" data-url="' + esc(it.url || it.link || "") + '" data-title="' + esc(it.title || "") + '" data-poster="' + esc(it.poster || it.image || "") + '">' +
      '<img class="h-bg" src="' + esc(it.poster || it.image || "") + '" alt="" ' + (i > 0 ? 'loading="lazy"' : "") + ' onerror="this.parentElement.style.display=\'none\'">' +
      '<div class="h-shade"></div><div class="h-body"><span class="h-kick">Featured</span><h2>' + esc(it.title || "") + '</h2>' +
      '<div class="h-meta">' + (it.year ? '<span>' + esc(it.year) + '</span>' : '') + (it.imdb_rating ? '<span class="gold">★ ' + esc(it.imdb_rating) + '</span>' : '') + '</div>' +
      '<button class="hero-cta">View details →</button></div></div>').join("") +
    '<div class="hero-dots">' + picks.map((_, i) => '<i data-i="' + i + '"' + (i === 0 ? ' class="on"' : "") + '></i>').join("") + '</div></div>';
}
function heroGo(i) {
  const slides = $$(".hero-slide", gridView), dots = $$(".hero-dots i", gridView);
  if (!slides.length) return;
  state.hero.index = (i + slides.length) % slides.length;
  slides.forEach((s, k) => s.classList.toggle("on", k === state.hero.index));
  dots.forEach((d, k) => d.classList.toggle("on", k === state.hero.index));
}
function wireHero() {
  const hero = $("#hero", gridView);
  if (!hero) return;
  $$(".hero-dots i", hero).forEach(d => d.addEventListener("click", e => { e.stopPropagation(); heroGo(Number(d.dataset.i)); }));
  $$(".hero-slide", hero).forEach(s => s.addEventListener("click", () => openDetail({ url: s.dataset.url, type: state.tab, title: s.dataset.title, poster: s.dataset.poster, year: "" })));
  if (!REDUCED_MOTION) state.hero.timer = setInterval(() => heroGo(state.hero.index + 1), 5000);
}

async function goBrowse() {
  destroyHero(); showView("grid"); gridView.innerHTML = skeletonGrid();
  const type = state.tab;
  try {
    const fn = type === "movie" ? api.moviesLatestCached : api.tvLatestCached;
    const data = await track(callApiFresh(fn, state.page));
    showWake(false);
    const list = normalizeList(data);
    gridView.innerHTML = (state.page === 1 ? buildHero(list) : "") + '<div class="grid">' + list.map(i => cardHTML(i, type)).join("") + '</div>' + pagerHTML(state.page);
    wireHero();
    $("#prev")?.addEventListener("click", () => { state.page--; goBrowse(); });
    $("#next")?.addEventListener("click", () => { state.page++; goBrowse(); });
  } catch (err) {
    showWake(false);
    gridView.innerHTML = '<div class="errbox"><div class="e-ico">😔</div><div>' + esc(err.message) + '</div><button class="retry-btn" id="retry">🔄 Retry</button></div>';
    $("#retry")?.addEventListener("click", goBrowse);
  }
}

async function renderSearch(q) {
  destroyHero(); showView("grid"); gridView.innerHTML = skeletonGrid(8);
  try {
    const fn = state.tab === "movie" ? api.searchMoviesCached : api.searchTvCached;
    const data = await track(callApiFresh(fn, q));
    showWake(false);
    let list = normalizeList(data);
    if ($("#searchAll")?.checked) {
      const otherFn = state.tab === "movie" ? api.searchTvCached : api.searchMoviesCached;
      const other = await callApiFresh(otherFn, q).catch(() => []);
      const otherType = state.tab === "movie" ? "tv" : "movie";
      list = list.concat(normalizeList(other).map(i => ({ ...i, _t: otherType })));
    }
    gridView.innerHTML = list.length
      ? '<div class="grid">' + list.map(i => cardHTML(i, i._t || state.tab)).join("") + '</div>'
      : '<div class="emptybox"><div class="e-ico">🔍</div><div>"' + esc(q) + '" සඳහා results නෑ</div></div>';
  } catch (err) {
    showWake(false);
    gridView.innerHTML = '<div class="errbox"><div class="e-ico">😔</div><div>' + esc(err.message) + '</div></div>';
  }
}

/* ---------- detail (NO download links exposed or copyable) ---------- */
async function openDetail(item) {
  showView("detail");
  detailView.innerHTML = '<button class="back">‹ Back</button>' + reelLoaderHTML("Loading details...");
  $(".back", detailView)?.addEventListener("click", () => (state.mode === "search" ? renderSearch(state.query) : goBrowse()));
  try {
    if (item.type === "tv") renderSeries(item, (await track(api.seriesDetails(item.url))) || {});
    else renderMovie(item, (await track(api.movieDetails(item.url))) || {});
  } catch (err) {
    showWake(false);
    detailView.innerHTML = '<button class="back">‹ Back</button><div class="errbox"><div>' + esc(err.message) + '</div></div>';
    $(".back", detailView)?.addEventListener("click", () => (state.mode === "search" ? renderSearch(state.query) : goBrowse()));
  }
}

function parseGB(size) {
  const m = /([\d.]+)\s*(gb|mb|tb)/i.exec(String(size));
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2].toLowerCase() === "gb" ? v : m[2].toLowerCase() === "tb" ? v * 1024 : v / 1024;
}
function dlSort(a, b) { return parseGB(b.size || b.file_size || "") - parseGB(a.size || a.file_size || ""); }
const asArray = v => Array.isArray(v) ? v : v == null ? [] : [v];

function formatSeriesTitle(baseTitle, season, episode) {
  const cleanBase = String(baseTitle || "").trim();
  const s = String(season || "").trim();
  const e = String(episode || "").trim();
  if (!s && !e) return cleanBase;
  const tag = `${s ? `S${s.padStart(2, "0")}` : ""}${e ? `E${e.padStart(2, "0")}` : ""}`;
  return cleanBase.includes(tag) ? cleanBase : `${cleanBase} - ${tag}`;
}

function dlRows(list, kind) {
  return '<div class="dl-list">' + (list || []).map((d, i) => {
    const size = d.size || d.file_size || "";
    const gb = parseGB(size);
    const badge = gb > 2 ? ' <span class="chip" style="color:var(--danger);border-color:var(--danger)">2GB+</span>'
      : gb >= 1.5 ? ' <span class="chip gold">Heavy</span>'
      : size ? ' <span class="chip" style="color:var(--wa);border-color:rgba(0,230,118,.4)">Safe</span>' : "";
    return '<div class="dl-row">' +
      '<span class="dl-q">' + esc(d.quality || d.label || "DL") + '</span>' +
      '<span class="dl-size ' + (gb > 2 ? "warn" : "") + '">' + esc(size) + badge + '</span>' +
      '<div class="dl-actions"><button class="btn-send dl-go" data-i="' + i + '" data-kind="' + kind + '">Send to WhatsApp ➤</button></div></div>';
  }).join("") + "</div>";
}

function castHTML(m) {
  return asArray(m?.cast).map(c => {
    const o = (c && typeof c === "object") ? c : { name: c };
    const name = o.name ?? o.actor ?? o.character ?? "";
    const role = o.role ?? o.character ?? o.as ?? "";
    return '<span class="cast"><b>' + esc(name) + '</b>' + (role && role !== name ? " — " + esc(role) : "") + '</span>';
  }).join("");
}

function detailMeta(m) {
  m = m || {};
  const genres = asArray(m.genres).map(g => '<span class="chip">' + esc(typeof g === "object" ? (g.name ?? g) : g) + '</span>').join("");
  return '<div class="chips">' +
    (m.imdb_rating ? '<span class="chip gold">★ ' + esc(m.imdb_rating) + ' IMDb</span>' : "") +
    (m.year ? '<span class="chip">' + esc(m.year) + '</span>' : "") +
    (m.duration ? '<span class="chip">' + esc(m.duration) + '</span>' : "") +
    (m.language ? '<span class="chip">' + esc(m.language) + '</span>' : "") +
    '</div>' + (genres ? '<div class="chips">' + genres + '</div>' : "");
}

function wireStoryToggle() {
  const box = $("#storybox", detailView);
  const btn = $("#storymore", detailView);
  if (!box || !btn) return;
  btn.addEventListener("click", () => {
    const clamped = box.classList.toggle("clamped");
    btn.textContent = clamped ? "Read full story" : "Show less";
  });
}

function renderMovie(item, m) {
  m = m || {};
  const dlList = asArray(m.downloads).slice().sort(dlSort);
  state.current = { ...item, details: m, type: "movie", dlList };
  state.pending = null;
  const story = m.story || m.description || m.synopsis || "";
  const cast = castHTML(m);
  detailView.innerHTML =
    '<button class="back">‹ Back</button><div class="detail">' +
      '<div class="dposter"><img src="' + esc(m.poster || item.poster) + '" alt="" onerror="this.style.visibility=\'hidden\'">' +
      '<button class="dfav' + (isFav(item.url) ? " on" : "") + '" aria-label="favorite">' + HEART_SVG + '</button></div>' +
      '<div><h2 class="dtitle">' + esc(m.title || item.title) + '</h2>' +
      '<div class="dsub">' + esc(m.director ? "Director: " + m.director : "") + '</div>' +
      detailMeta(m) +
      (story ? '<div class="story clamped" id="storybox">' + esc(story) + '</div><button class="smore" id="storymore">Read full story</button>' : '') +
      (cast ? '<div class="dl-head">CAST</div><div class="cast-list">' + cast + '</div>' : '') +
      '<div class="wa-warn">⚠️ 2GB-ට අඩු quality තෝරන්න (WhatsApp limit)</div>' +
      '<div class="dl-head">⬇ Qualities · ' + dlList.length + '</div>' + dlRows(dlList, "movie") + '</div></div>';
  $(".back", detailView).addEventListener("click", () => (state.mode === "search" ? renderSearch(state.query) : goBrowse()));
  $(".dfav", detailView).addEventListener("click", e => e.currentTarget.classList.toggle("on", toggleFav(item)));
  wireStoryToggle();
  wireSendButtons(detailView);
}

function renderSeries(item, s) {
  s = s || {};
  state.current = { ...item, details: s, type: "tv", dlList: [] };
  state.pending = null;
  const seasons = s.seasons || s.episodes_by_season || {};
  const entries = Array.isArray(seasons)
    ? seasons.map((sn, i) => [sn?.season ?? sn?.name ?? (i + 1), asArray(sn?.episodes)])
    : Object.entries(seasons || {}).map(([k, v]) => [k, asArray(v?.episodes ?? v)]);
  const meta = s.description || s.story || "";
  detailView.innerHTML =
    '<button class="back">‹ Back</button><div class="detail">' +
      '<div class="dposter"><img src="' + esc(s.poster || item.poster) + '" alt="" onerror="this.style.visibility=\'hidden\'">' +
      '<button class="dfav' + (isFav(item.url) ? " on" : "") + '" aria-label="favorite">' + HEART_SVG + '</button></div>' +
      '<div><h2 class="dtitle">' + esc(s.title || item.title) + '</h2>' + detailMeta(s) +
      (meta ? '<div class="story clamped" id="storybox">' + esc(meta) + '</div><button class="smore" id="storymore">Read full story</button>' : '') +
      '<div class="wa-warn">⚠️ 2GB-ට අඩු quality තෝරන්න (WhatsApp limit)</div>' +
      entries.map(([name, eps], si) => '<div class="season" data-si="' + si + '"><button class="season-head">Season ' + esc(name) + ' <span class="arr">▸</span></button><div class="episodes">' +
        (eps || []).map(ep => '<div class="ep" data-epurl="' + esc(ep?.url || ep?.link || "") + '" data-epnum="' + esc(ep?.episode || ep?.ep || "") + '" data-eptitle="' + esc(ep?.title || "") + '" data-epdate="' + esc(ep?.date || "") + '"><span><span class="epnum">E' + esc(ep?.episode || ep?.ep || "?") + '</span>' + esc(ep?.title || "") + '</span><span class="epdate">' + esc(ep?.date || "") + '</span></div>').join("") +
        '</div></div>').join("") + '</div></div>';
  $(".back", detailView).addEventListener("click", () => (state.mode === "search" ? renderSearch(state.query) : goBrowse()));
  $(".dfav", detailView).addEventListener("click", e => e.currentTarget.classList.toggle("on", toggleFav(item)));
  wireStoryToggle();
  $$(".season-head", detailView).forEach(b => b.addEventListener("click", () => b.parentElement.classList.toggle("open")));
  $$(".ep", detailView).forEach(ep => ep.addEventListener("click", async () => {
    ep.style.opacity = ".5";
    try {
      const d = await track(api.episodeDownloads(ep.dataset.epurl));
      ep.style.opacity = "";
      openEpisodeDownloads(s, ep, d);
    } catch (err) { ep.style.opacity = ""; toast("Episode load fail: " + err.message, "err"); }
  }));
}

function openEpisodeDownloads(s, ep, d) {
  const epDl = asArray(d.downloads || d.links).slice().sort(dlSort);
  const seasonTxt = ep.closest(".season")?.querySelector(".season-head")?.textContent.replace("Season", "").trim() || "";
  state.pending = { title: s.title || state.current.title, type: "tv", season: seasonTxt, episode: ep.dataset.epnum, sourceUrl: ep.dataset.epurl, posterUrl: s.poster || state.current.poster, _epDownloads: epDl };
  const panel = document.createElement("div");
  panel.className = "share-card";
  panel.innerHTML = '<h2>E' + esc(ep.dataset.epnum) + ' — ' + esc(ep.dataset.eptitle || ep.dataset.epnum) + '</h2><div class="dl-head">⬇ Qualities · ' + epDl.length + '</div>' + dlRows(epDl, "episode");
  detailView.appendChild(panel);
  panel.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "nearest" });
  wireSendButtons(panel);
}

function wireSendButtons(scope) {
  $$(".dl-go", scope).forEach(b => b.addEventListener("click", () => {
    const kind = b.dataset.kind;
    const row = b.closest(".dl-row");
    const quality = row.querySelector(".dl-q").textContent;
    const size = row.querySelector(".dl-size").textContent.replace(/\s*(Safe|Heavy|2GB\+|⚠️).*$/g, "").trim();
    if (kind === "episode" && state.pending) openShare({ ...state.pending, quality, size });
    else openShare({ title: state.current?.details?.title || state.current?.title, type: "movie", sourceUrl: state.current?.url, posterUrl: state.current?.details?.poster || state.current?.poster, quality, size });
  }));
}

function openShare(p) {
  state.pending = { ...state.pending, ...p };
  showView("share");
  const j = state.pending;
  const displayTitle = j.type === "tv" ? formatSeriesTitle(j.title, j.season, j.episode) : j.title;
  shareView.innerHTML = '<div class="share-card"><h2>📤 Share to WhatsApp</h2><div class="share-sub">' + esc(displayTitle) + (j.quality ? ' — ' + esc(j.quality) : '') + '</div>' +
    '<div class="gate"><span class="wa-ico">💬</span><div><b>Group එකට join වීම අනිවාර්යයි</b><a href="' + esc(GROUP_INVITE_URL) + '" target="_blank" rel="noopener">Join the group ➤</a> <button class="copy-btn" id="copyinvite">copy link</button></div></div>' +
    '<label>WhatsApp number (optional)</label><input id="tagnum" inputmode="numeric" placeholder="07XXXXXXXX" maxlength="12">' +
    '<button class="share-big" id="sendbtn">🚀 Send to WhatsApp Group</button><div class="cooldown hidden" id="cooldown"></div><button class="back" style="margin-top:14px">‹ Back</button></div>';
  $(".back", shareView).addEventListener("click", () => showView("detail"));
  $("#copyinvite")?.addEventListener("click", () => { navigator.clipboard?.writeText(GROUP_INVITE_URL); toast("Link copied ✓", "ok"); });
  $("#sendbtn")?.addEventListener("click", submitShare);
}

function normalizeSLNumber(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("0") && d.length === 10) return "94" + d.slice(1);
  return d;
}

async function submitShare() {
  const btn = $("#sendbtn");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const j = state.pending;
  if (!j) { btn.disabled = false; return; }
  launchJetToPhone(btn);
  const finalTitle = j.type === "tv" ? formatSeriesTitle(j.title, j.season, j.episode) : j.title;
  const payload = {
    title: finalTitle,
    type: j.type,
    quality: j.quality || "",
    sourceUrl: j.sourceUrl,
    tagNumber: normalizeSLNumber($("#tagnum")?.value.trim()),
    posterUrl: j.posterUrl || "",
  };
  try {
    if (j.sourceUrl) {
      if (j.type === "tv") await track(api.episodeDownloads(j.sourceUrl, { force: true }));
      else await track(api.movieDetails(j.sourceUrl, { force: true }));
    }
    const { status, json } = await api.sendToBot(payload);
    if (status === 202 || json?.queue_position || json?.position) {
      toast("🎉 Queue #" + (json?.queue_position ?? json?.position ?? "?") + " ට වැටුණා", "ok");
      setTimeout(() => showView("detail"), 1200);
    } else if (status === 429) {
      toast(json?.message_si || "Rate limit reached", "err");
    } else {
      toast(json?.message_si || DOWNLOAD_ERR_SI, "err");
    }
  } catch (err) {
    toast("⚠️ " + err.message, "err");
  } finally {
    const cur = $("#sendbtn");
    if (cur) cur.disabled = false;
  }
}

if (FINE_POINTER && !REDUCED_MOTION) {
  let mx = 0, my = 0, dirty = false;
  document.addEventListener("mousemove", e => { mx = e.clientX; my = e.clientY; dirty = true; }, { passive: true });
  (function loop() {
    if (dirty) {
      dirty = false;
      $$(".card").forEach(c => {
        const r = c.getBoundingClientRect();
        const on = mx > r.left - 8 && mx < r.right + 8 && my > r.top - 8 && my < r.bottom + 8;
        if (!on) { if (c.style.transform) c.style.transform = ""; return; }
        c.style.transform = `translate3d(0,-5px,0) rotateY(${(((mx - r.left - r.width / 2) / r.width) * 5).toFixed(2)}deg) rotateX(${(-((my - r.top - r.height / 2) / r.height) * 5).toFixed(2)}deg)`;
      });
    }
    requestAnimationFrame(loop);
  })();
}

const totop = $("#totop");
let scrollTick = false;
window.addEventListener("scroll", () => {
  if (!totop || scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(() => { totop.classList.toggle("hidden", window.scrollY < 500); scrollTick = false; });
}, { passive: true });
totop?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? "auto" : "smooth" }));

document.addEventListener("keydown", e => {
  if (e.key === "/" && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "")) { e.preventDefault(); searchEl.focus(); }
  if (e.key === "Escape") { hideSuggest(); $$(".modal").forEach(mo => mo.classList.add("hidden")); }
});
$$(".flink").forEach(b => b.addEventListener("click", () => $("#modal-" + b.dataset.modal)?.classList.remove("hidden")));
$$(".modal").forEach(mo => mo.addEventListener("click", e => { if (e.target === mo || e.target.closest("[data-close]")) mo.classList.add("hidden"); }));

dropExpiredCache(false);
setInterval(() => dropExpiredCache(false), 30 * 60 * 1000);
window.addEventListener("resize", moveGlider);
moveGlider();
goBrowse();
if (document.fonts?.ready) document.fonts.ready.then(moveGlider);
