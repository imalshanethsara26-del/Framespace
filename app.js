import { api, clearExpiredDownloads } from "./api.js";
import { GROUP_INVITE_URL, BOT_STATUS_POLL_MS } from "./config.js";

const DOWNLOAD_ERR_SI = "ඩවුන්ලෝඩ් දෝෂයක් නිසා queue එක cancel වුණා. නැවත try කරන්න.";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  tab: "movie",            // movie | tv
  page: 1,
  mode: "browse",          // browse | search
  query: "",
  pending: null,           // item being shared { title, type, season, episode, sourceUrl, posterUrl, quality, size }
  current: null,           // details context for back nav
};

const gridView = $("#grid-view");
const detailView = $("#detail-view");
const shareView = $("#share-view");
const wakeBanner = $("#wake-banner");
const toastEl = $("#toast");

let toastTimer = null;
function toast(msg, kind = "") {
  toastEl.textContent = msg;
  toastEl.className = "toast show " + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 4200);
}

function showWake(show) { wakeBanner.classList.toggle("hidden", !show); }
function onWake(info) {
  if (!info.last) showWake(true);
  else { showWake(false); }
}
/* ---------- WhatsApp bot status pill (polls every 15s, never throws) ---------- */
const botPill = $("#bot-status");
let lastStatusJson = null;

function renderBotStatus(json) {
  if (!botPill) return;
  const online = !!(json && json.whatsapp_online);
  const active = Number(json?.total_active_movies) || 0;
  const queue = Number(json?.queue_length ?? json?.queued) || 0;
  const uploading = Number(json?.uploading) || active; // uploading count falls back to active movies
  let html = '<span class="dot"></span>' + (online ? "Bot Online" : "Bot Offline");
  const bits = [];
  if (uploading > 0) bits.push("Uploading: " + uploading);
  if (queue > 0) bits.push("Queue: " + queue);
  if (bits.length) html += ' <span class="count">· ' + bits.join(" · ") + "</span>";
  botPill.classList.toggle("online", online);
  botPill.classList.toggle("offline", !online);
  botPill.innerHTML = html;
  botPill.title = json
    ? (online ? "WhatsApp bot is online" : "WhatsApp bot is not connected") + (bits.length ? " — " + bits.join(", ") : "")
    : "Status unavailable — bridge unreachable";
}

async function pollBotStatus() {
  const json = await api.fetchBotStatus();
  lastStatusJson = json;
  renderBotStatus(json);
}

setInterval(() => { pollBotStatus(); }, BOT_STATUS_POLL_MS);
pollBotStatus();

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- particle burst ---------- */
function burst(x, y) {
  const host = $("#burst");
  const colors = ["#25d366", "#8a6cff", "#ffc94d", "#ff5d6c"];
  for (let i = 0; i < 26; i++) {
    const s = document.createElement("span");
    s.className = "spark";
    const a = (Math.PI * 2 * i) / 26 + Math.random() * .5;
    const d = 60 + Math.random() * 110;
    s.style.cssText =
      "left:" + x + "px;top:" + y + "px;background:" + colors[i % colors.length] +
      ";--dx:" + Math.cos(a) * d + "px;--dy:" + Math.sin(a) * d + "px";
    host.appendChild(s);
    setTimeout(() => s.remove(), 950);
  }
}

/* ---------- tabs ---------- */
const glider = $(".tab-glider");
function moveGlider() {
  const active = $(".tab.active");
  glider.style.left = active.offsetLeft + "px";
  glider.style.width = active.offsetWidth + "px";
}
$$(".tab").forEach(t => t.addEventListener("click", () => {
  if (state.tab === t.dataset.tab) return;
  state.tab = t.dataset.tab;
  $$(".tab").forEach(x => x.classList.toggle("active", x === t));
  moveGlider();
  state.page = 1; state.mode = "browse";
  $("#search").value = "";
  goBrowse();
}));

/* ---------- search ---------- */
$("#search").addEventListener("keydown", async e => {
  if (e.key !== "Enter") return;
  const q = $("#search").value.trim();
  if (!q) { state.mode = "browse"; state.page = 1; goBrowse(); return; }
  state.mode = "search"; state.query = q;
  await renderSearch(q);
});

/* ---------- views ---------- */
function showView(name) {
  gridView.classList.toggle("hidden", name !== "grid");
  detailView.classList.toggle("hidden", name !== "detail");
  shareView.classList.toggle("hidden", name !== "share");
  window.scrollTo({ top: 0 });
}

function skeletonGrid(n = 12) {
  return '<div class="grid">' + Array.from({ length: n }, () =>
    '<div class="skel"><div class="sk-img"></div><div class="sk-line"></div><div class="sk-line" style="width:60%"></div></div>'
  ).join("") + "</div>";
}

function pagerHTML(page) {
  return '<div class="pager">' +
    '<button id="prev" ' + (page <= 1 ? "disabled" : "") + '>‹ Prev</button>' +
    '<span class="pnum">Page ' + page + '</span>' +
    '<button id="next">Next ›</button></div>';
}

function normalizeList(data) {
  // API shapes vary slightly between endpoints; handle common ones.
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.results)) return data.results;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.movies)) return data.movies;
  if (Array.isArray(data?.series)) return data.series;
  if (Array.isArray(data?.list)) return data.list;
  return [];
}

function cardHTML(item, type) {
  const url = item.url || item.link || item.href || "";
  const title = item.title || item.name || "Untitled";
  const poster = item.poster || item.image || item.thumbnail || "";
  const year = item.year || "";
  const imdb = item.imdb_rating || item.imdb || item.rating || "";
  return '<div class="card mag" data-url="' + esc(url) + '" data-type="' + type + '" data-title="' + esc(title) + '" data-poster="' + esc(poster) + '" data-year="' + esc(year) + '">' +
    (poster ? '<img loading="lazy" src="' + esc(poster) + '" alt="' + esc(title) + '" onerror="this.style.visibility=\'hidden\'">' : '<div style="aspect-ratio:2/3;display:flex;align-items:center;justify-content:center;background:var(--panel2)">🎬</div>') +
    '<div class="cmeta"><div class="ctitle">' + esc(title) + '</div>' +
    '<div class="csub">' + (year ? '<span class="cyear">' + esc(year) + '</span>' : '') + (imdb ? '<span class="badge-imdb">' + esc(imdb) + '</span>' : '') + '</div></div></div>';
}

function wireCards() {
  $$(".card", gridView).forEach(c => c.addEventListener("click", () => {
    openDetail({
      url: c.dataset.url, type: c.dataset.type, title: c.dataset.title,
      poster: c.dataset.poster, year: c.dataset.year
    });
  }));
}

async function goBrowse() {
  showView("grid");
  const type = state.tab;
  gridView.innerHTML = skeletonGrid();
  try {
    const data = type === "movie"
      ? await api.moviesLatestCached(state.page)
      : await api.tvLatestCached(state.page);
    showWake(false);
    const list = normalizeList(data);
    gridView.innerHTML =
      '<div class="grid">' + list.map(i => cardHTML(i, type)).join("") + "</div>" + pagerHTML(state.page);
    wireCards();
    $("#prev")?.addEventListener("click", () => { state.page--; goBrowse(); });
    $("#next")?.addEventListener("click", () => { state.page++; goBrowse(); });
  } catch (err) {
    showWake(false);
    gridView.innerHTML = '<div class="wake" style="animation:none">😔 Server එක ලඟා කරගන්න බැරි වුණා — ' + esc(err.message) + ' — නැවත උත්සාහ කරන්න (reload)</div>';
  }
}

async function renderSearch(q) {
  showView("grid");
  gridView.innerHTML = skeletonGrid(8);
  try {
    const data = state.tab === "movie"
      ? await api.searchMoviesCached(q)
      : await api.searchTvCached(q);
    showWake(false);
    let list = normalizeList(data);
    if ($("#searchAll").checked) {
      // quick "search all" toggle: query both endpoints and merge
      const other = state.tab === "movie"
        ? await api.searchTvCached(q, onWake).catch(() => [])
        : await api.searchMoviesCached(q, onWake).catch(() => []);
      const otherType = state.tab === "movie" ? "tv" : "movie";
      list = list.concat(normalizeList(other).map(i => ({ ...i, _t: otherType })));
    }
    const cards = list.map(i => cardHTML(i, i._t || state.tab)).join("");
    gridView.innerHTML = list.length
      ? '<div class="grid">' + cards + "</div>"
      : '<div class="wake" style="animation:none">🔍 "' + esc(q) + '" සඳහා ගැනු නැමු</div>';
    wireCards();
  } catch (err) {
    showWake(false);
    gridView.innerHTML = '<div class="wake" style="animation:none">😔 Search fail — ' + esc(err.message) + '</div>';
  }
}

/* ---------- detail ---------- */
async function openDetail(item) {
  showView("detail");
  detailView.innerHTML = skeletonGrid(3);
  try {
    if (item.type === "tv") {
      const s = (await api.seriesDetails(item.url)) || {};
      renderSeries(item, s);
    } else {
      const m = (await api.movieDetails(item.url)) || {};
      renderMovie(item, m);
    }
  } catch (err) {
    showWake(false);
    detailView.innerHTML = '<button class="back">‹ Back</button><div class="wake" style="animation:none">😔 Details fail — ' + esc(err.message) + '</div>';
    $(".back", detailView).addEventListener("click", goBrowse);
  }
}

function dlRows(list, kind) {
  // kind: "movie" | "episode" — each row opens the share flow
  return '<div class="dl-list">' + (list || []).map((d, i) => {
    const size = d.size || d.file_size || "";
    const big = parseGB(size) > 2;
    return '<div class="dl-row">' +
      '<span class="dl-q">' + esc(d.quality || d.label || "DL") + '</span>' +
      '<span class="dl-size ' + (big ? "warn" : "") + '">' + esc(size) + (big ? " ⚠️ 2GB+" : "") + '</span>' +
      '<button class="btn-send dl-go" data-i="' + i + '" data-kind="' + kind + '">Send to WhatsApp ➤</button>' +
      '</div>';
  }).join("") + "</div>";
}
function parseGB(size) {
  const m = /([\d.]+)\s*(gb|mb)/i.exec(String(size));
  if (!m) return 0;
  return parseFloat(m[1]) * (m[2].toLowerCase() === "gb" ? 1 : 1 / 1024);
}

/* Strictly guarded: every metadata field is optional — missing data never throws. */
function asArray(v) {
  if (Array.isArray(v)) return v;
  if (v == null) return [];
  return [v];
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
  const chips = asArray(m.genres).map(g => '<span class="chip">' + esc(typeof g === "object" ? (g.name ?? g) : g) + '</span>').join("");
  return '<div class="chips">' +
    (m.imdb_rating ? '<span class="chip gold">★ ' + esc(m.imdb_rating) + ' IMDb</span>' : "") +
    (m.year ? '<span class="chip">' + esc(m.year) + '</span>' : "") +
    (m.duration ? '<span class="chip">' + esc(m.duration) + '</span>' : "") +
    (m.country ? '<span class="chip">' + esc(m.country) + '</span>' : "") +
    (m.language ? '<span class="chip">' + esc(m.language) + '</span>' : "") +
    (m.imdb_id ? '<span class="chip">' + esc(m.imdb_id) + '</span>' : "") +
    '</div>' + (chips ? '<div class="chips">' + chips + '</div>' : "");
}
function renderMovie(item, m) {
  m = m || {};
  state.current = { ...item, details: m, type: "movie" };
  const story = m.story || m.description || m.synopsis || "";
  const cast = castHTML(m);
  detailView.innerHTML =
    '<button class="back">‹ Back</button>' +
    '<div class="detail">' +
      '<div class="dposter"><img src="' + esc(m.poster || item.poster) + '" alt=""></div>' +
      '<div>' +
        '<h2 class="dtitle">' + esc(m.title || item.title) + '</h2>' +
        '<div class="dsub">' + esc(m.director ? "Director: " + m.director : "") + '</div>' +
        detailMeta(m) +
        (story ? '<div class="story" id="storybox">' + esc(story) + '</div>' : "") +
        (cast ? '<div class="chips" style="margin-bottom:2px;font-size:12px;color:var(--dim)">CAST</div><div class="cast-list">' + cast + '</div>' : "") +
        '<div class="wa-warn">⚠️ 2GB-ට අඩු quality තෝරන්න (WhatsApp limit)</div>' +
        dlRows(asArray(m.downloads), "movie") +
      '</div></div>';
  $(".back", detailView).addEventListener("click", goBrowse);
  wireMovieSend(m);
}

function renderSeries(item, s) {
  s = s || {};
  state.current = { ...item, details: s, type: "tv" };
  const seasons = s.seasons || s.episodes_by_season || {};
  const seasonEntries = Array.isArray(seasons)
    ? seasons.map((sn, i) => {
        const o = (sn && typeof sn === "object") ? sn : { episodes: sn };
        return [o.season ?? o.name ?? o.title ?? (i + 1), asArray(o.episodes)];
      })
    : Object.entries(seasons || {}).map(([k, v]) => [k, asArray(v && typeof v === "object" ? (v.episodes ?? v) : v)]);
  const normEp = ep => (ep && typeof ep === "object") ? ep : { url: ep };
  const meta = s.description || s.story || "";
  detailView.innerHTML =
    '<button class="back">‹ Back</button>' +
    '<div class="detail">' +
      '<div class="dposter"><img src="' + esc(s.poster || item.poster) + '" alt=""></div>' +
      '<div>' +
        '<h2 class="dtitle">' + esc(s.title || item.title) + '</h2>' +
        detailMeta(s) +
        (meta ? '<div class="story">' + esc(meta) + '</div>' : "") +
        '<div class="wa-warn">⚠️ 2GB-ට අඩු quality තෝරන්න (WhatsApp limit)</div>' +
        seasonEntries.map(([name, eps], si) =>
          '<div class="season" data-si="' + si + '">' +
            '<button class="season-head">Season ' + esc(name) + ' <span class="arr">▸</span></button>' +
            '<div class="episodes">' + (eps || []).map(rawEp => {
              const ep = normEp(rawEp);
              return '<div class="ep" data-epurl="' + esc(ep.url || ep.link || "") + '" data-epnum="' + esc(ep.episode || ep.ep || "") + '" data-eptitle="' + esc(ep.title || "") + '" data-epdate="' + esc(ep.date || "") + '">' +
                '<span><span class="epnum">E' + esc(ep.episode || ep.ep || "?") + '</span>' + esc(ep.title || "") + '</span>' +
                '<span class="epdate">' + esc(ep.date || "") + '</span></div>';
            }).join("") +
            '</div></div>').join("") +
      '</div></div>';

  $(".back", detailView).addEventListener("click", goBrowse);
  $$(".season-head", detailView).forEach(b => b.addEventListener("click", () => b.parentElement.classList.toggle("open")));
  // Episode click -> resolve ONLY that episode's downloads
  $$(".ep", detailView).forEach(ep => ep.addEventListener("click", async () => {
    ep.style.opacity = ".5";
    try {
      const d = await api.episodeDownloads(ep.dataset.epurl);
      ep.style.opacity = "";
      openEpisodeDownloads(s, ep, d);
    } catch (err) {
      ep.style.opacity = "";
      toast("Episode load fail: " + err.message, "err");
    }
  }));
}

function openEpisodeDownloads(s, ep, d) {
  state.pending = {
    title: s.title || state.current.title,
    type: "tv",
    season: ep.closest(".season")?.querySelector(".season-head")?.textContent.replace("Season", "").trim() || "",
    episode: ep.dataset.epnum,
    sourceUrl: ep.dataset.epurl,
    posterUrl: s.poster || state.current.poster,
  };
  showView("detail");
  const panel = document.createElement("div");
  panel.className = "share-card";
  panel.innerHTML =
    '<h2>E' + esc(ep.dataset.epnum) + ' — ' + esc(ep.dataset.eptitle || ep.dataset.epnum) + '</h2>' +
    '<div class="share-sub">' + esc(ep.dataset.epdate) + '</div>' +
    '<div class="wa-warn">⚠️ 2GB-ට අඩු quality තෝරන්න (WhatsApp limit)</div>' +
    dlRows(d.downloads || d.links || [], "episode");
  detailView.appendChild(panel);
  panel.scrollIntoView({ behavior: "smooth" });
  state.pending._epDownloads = d.downloads || d.links || [];
  wireSendButtons(panel);
}

function wireMovieSend(m) {
  wireSendButtons(detailView);
}
function wireSendButtons(scope) {
  $$(".dl-go", scope).forEach(b => b.addEventListener("click", e => {
    const row = b.closest(".dl-row");
    const list = state.current?.details?.downloads || (state.pending ? [] : []);
    // resolve the actual download entry from the row index
    const dlList = row.parentElement.querySelectorAll(".dl-row");
    const idx = [...dlList].indexOf(row);
    let dl = null;
    if (state.pending && state.pending._epDownloads) dl = state.pending._epDownloads[idx];
    else if (state.current?.details?.downloads) dl = state.current.details.downloads[idx];
    const quality = row.querySelector(".dl-q").textContent;
    const size = row.querySelector(".dl-size").textContent.replace(" ⚠️ 2GB+", "").trim();
    if (state.current?.type === "tv" && state.pending) {
      openShare({ ...state.pending, quality, size, _dl: dl });
    } else {
      openShare({
        title: state.current?.details?.title || state.current?.title,
        type: "movie",
        sourceUrl: state.current?.url,
        posterUrl: state.current?.details?.poster || state.current?.poster,
        quality, size, _dl: dl
      });
    }
    burst(e.clientX, e.clientY);
  }));
}

/* ---------- share flow ---------- */
function openShare(p) {
  state.pending = { ...state.pending, ...p, ...{ _epDownloads: p._dl ? [p._dl] : (state.pending?._epDownloads || []) } };
  showView("share");
  const j = state.pending;
  shareView.innerHTML =
    '<div class="share-card">' +
      '<h2>📤 Share to WhatsApp</h2>' +
      '<div class="share-sub">' + esc(j.title) + (j.type === "tv" ? ' — S' + esc(j.season || "?") + ' E' + esc(j.episode || "?") : "") + (j.quality ? ' — ' + esc(j.quality) + ' (' + esc(j.size || "") + ')' : "") + '</div>' +

      '<div class="gate"><span class="wa-ico">💬</span><div>' +
        '<b>Group එකට join වීම අනිවාර්යයි</b>' +
        '<a href="' + esc(GROUP_INVITE_URL) + '" target="_blank" rel="noopener">Join the group ➤</a>' +
        '<button class="copy-btn" id="copyinvite">copy link</button></div></div>' +

      '<label>Quality</label><div class="sel-line" id="qsel">' +
        (j.quality ? '<span class="chip sel">' + esc(j.quality) + '</span>' : '') +
      '</div>' +

      '<label>කැමති නම් ඔයාගේ WhatsApp number එක දාන්න — එතකොට group එකේ ඔයාව tag කරනවා</label>' +
      '<input id="tagnum" inputmode="numeric" placeholder="07XXXXXXXX (optional)" maxlength="12">' +

      '<button class="share-big" id="sendbtn">🚀 Send to WhatsApp Group</button>' +
      '<div class="cooldown hidden" id="cooldown"></div>' +
      '<button class="back" style="margin-top:14px">‹ Back</button>' +
    '</div>';

  $(".back", shareView).addEventListener("click", () => showView("detail") || (state.current ? null : goBrowse()));
  $("#copyinvite").addEventListener("click", () => {
    navigator.clipboard?.writeText(GROUP_INVITE_URL);
    toast("Link copied ✓", "ok");
  });
  $("#sendbtn").addEventListener("click", submitShare);
}

function normalizeSLNumber(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("0") && d.length === 10) return "94" + d.slice(1);
  if (d.startsWith("94") && d.length === 11) return d;
  if (d.startsWith("947") && d.length === 12) return d;
  return d; // pass through; bot may validate
}

async function submitShare() {
  const btn = $("#sendbtn");
  btn.disabled = true;
  const j = state.pending;
  const tagRaw = $("#tagnum").value.trim();
  const payload = {
    title: j.title,
    type: j.type,
    season: j.type === "tv" ? String(j.season || "") : undefined,
    episode: j.type === "tv" ? String(j.episode || "") : undefined,
    quality: j.quality || "",
    sourceUrl: j.sourceUrl,
    tagNumber: normalizeSLNumber(tagRaw),
    posterUrl: j.posterUrl || "",
  };
  try {
    // Fresh link before send: the cached download link may be stale (8-hour
  // TTL for both movies and TV). Drop the cache entry and re-resolve, picking
    // the entry matching the selected quality.
    if (j.sourceUrl) {
    try {
      const fresh = j.type === "tv"
        ? await api.episodeDownloads(j.sourceUrl, { force: true })
        : await api.movieDetails(j.sourceUrl, { force: true });
      const pool = Array.isArray(fresh?.downloads) ? fresh.downloads : (Array.isArray(fresh) ? fresh : []);
      const chosen = pool.find(d => d && (d.quality || d.label) === j.quality) || pool[0] || null;
      if (chosen) state.pending = { ...j, _epDownloads: [chosen], _dl: chosen };
    } catch (e) {
      btn.disabled = false;
      $("#cooldown").classList.add("hidden");
      state.pending = null;
      toast(DOWNLOAD_ERR_SI, "err");
      return;
    }
  }
  const { status, json } = await api.sendToBot(payload);
    if (status === 202 || (json && (json.queue_position || json.position))) {
      const pos = json?.queue_position ?? json?.position ?? "?";
      toast("🎉 Queue #" + pos + " ට වැටුණා — group එකේ receipt එක බලන්න", "ok");
      burst(innerWidth / 2, innerHeight - 80);
      setTimeout(() => showView("detail") || (state.current ? null : goBrowse()), 1400);
    } else if (status === 429) {
      const wait = json?.retry_after_sec ?? 60;
      const msg = json?.message_si || json?.message || "Rate limit reached";
      toast(msg, "err");
      countdown(wait);
    } else if (status === 409) {
      toast(json?.message_si || json?.message || "Duplicate — පොඩි වෙලාවකින් උත්ස කරන්න (cooldown)", "err");
    } else if (isDownloadFailure(json)) {
      // Bot reported a download/resolve failure — cancel, don't keep queued.
      cancelFailedSend();
      toast(json?.message_si || json?.message || DOWNLOAD_ERR_SI, "err");
    } else {
      cancelFailedSend();
      toast(json?.message_si || json?.message || ("Send failed (HTTP " + status + ") — " + DOWNLOAD_ERR_SI), "err");
    }
  } catch (err) {
    // Network-level failure (tunnel down, timeout, CORS) — treated as cancel.
    cancelFailedSend();
    toast("⚠️ Bot bridge එකට සම්බන්ධ වෙන්න බැරි වුණා (" + err.message + ") — " + DOWNLOAD_ERR_SI, "err");
  } finally { btn.disabled = false; }
}

function isDownloadFailure(json) {
  if (!json) return false;
  if (json.error && /download|resolve|link/i.test(String(json.error))) return true;
  if (json.status && /fail|error/i.test(String(json.status)) && /download|resolve/i.test(String(json.message || ""))) return true;
  return false;
}

function cancelFailedSend() {
  // Drop the pending item so it is NOT kept in an active/queued state, and
  // clear the local cooldown lock so the user can immediately re-try.
  state.pending = null;
  const cd = $("#cooldown");
  if (cd) { cd.classList.add("hidden"); cd.textContent = ""; }
  const btn = $("#sendbtn");
  if (btn) btn.disabled = false;
}

function countdown(sec) {
  const el = $("#cooldown");
  if (!el) return;
  el.classList.remove("hidden");
  let left = sec;
  const tick = () => {
    el.textContent = "⏳ " + Math.ceil(left) + "s වෙලාවකට පසු retry කරන්න";
    if (left <= 0) { el.textContent = "✅ Retry කරන්න පුළුවාන්"; return; }
    left -= 1; setTimeout(tick, 1000);
  };
  tick();
}

/* ---------- magnetic hover ---------- */
document.addEventListener("mousemove", e => {
  $$(".card.mag").forEach(c => {
    const r = c.getBoundingClientRect();
    const on = e.clientX > r.left - 8 && e.clientX < r.right + 8 && e.clientY > r.top - 8 && e.clientY < r.bottom + 8;
    if (!on) return;
    const cx = (e.clientX - r.left - r.width / 2) / r.width;
    const cy = (e.clientY - r.top - r.height / 2) / r.height;
    c.style.transform = "translateY(-6px) scale(1.03) rotateY(" + cx * 6 + "deg) rotateX(" + -cy * 6 + "deg)";
  });
}, { passive: true });
document.addEventListener("mouseout", () => $$(".card.mag").forEach(c => { c.style.transform = ""; }));

/* ---------- footer modals ---------- */
$$(".flink").forEach(b => b.addEventListener("click", () => {
  $("#modal-" + b.dataset.modal)?.classList.remove("hidden");
}));
$$(".modal").forEach(mo => {
  mo.addEventListener("click", e => {
    if (e.target === mo || e.target.closest("[data-close]")) mo.classList.add("hidden");
  });
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") $$(".modal").forEach(mo => mo.classList.add("hidden"));
});

/* ---------- init ---------- */
clearExpiredDownloads();
window.addEventListener("resize", moveGlider);
moveGlider();
goBrowse();
if (document.fonts?.ready) document.fonts.ready.then(moveGlider);
