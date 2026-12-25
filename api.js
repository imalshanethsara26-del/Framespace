import {
  API_BASE_URL, BOT_SEND_URL, BOT_STATUS_URL, BOT_API_KEY, GROUP_JID,
  CATALOG_CACHE_TTL_MS, DOWNLOAD_CACHE_TTL_MS, TV_DOWNLOAD_CACHE_TTL_MS
} from "./config.js";

/* ================= STATUS UI ================= */
function setStatus(text) {
  const el = document.getElementById("req-status");
  if (!el) return;
  if (text) { el.textContent = text; el.classList.add("show"); }
  else { el.textContent = ""; el.classList.remove("show"); }
}
function setWake(show) {
  const b = document.getElementById("wake-banner");
  if (b) b.classList.toggle("hidden", !show);
}

/* ================= localStorage cache (two buckets) ================= */
const CAT_KEY = "sara_catalog_cache_v1";
const DL_KEY = "sara_download_cache_v1";

function readBucket(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; }
  catch { return {}; }
}
function writeBucket(key, bucket) {
  try {
    const now = Date.now();
    for (const k of Object.keys(bucket)) {
      if (!bucket[k] || bucket[k].expiresAt < now) delete bucket[k];
    }
    localStorage.setItem(key, JSON.stringify(bucket));
  } catch { /* storage full / private mode: cache is best-effort */ }
}

export function cacheGet(key) {
  const entry = readBucket(CAT_KEY)[key];
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.value;
}
export function cacheSet(key, value, ttl = CATALOG_CACHE_TTL_MS) {
  const bucket = readBucket(CAT_KEY);
  bucket[key] = { value, expiresAt: Date.now() + ttl };
  writeBucket(CAT_KEY, bucket);
}
export function downloadCacheGet(key) {
  const entry = readBucket(DL_KEY)[key];
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.value;
}
export function downloadCacheSet(key, value, ttl = DOWNLOAD_CACHE_TTL_MS) {
  const bucket = readBucket(DL_KEY);
  bucket[key] = { value, expiresAt: Date.now() + ttl };
  writeBucket(DL_KEY, bucket);
}
/** Drop one download-link entry so the next fetch resolves a fresh link. */
export function downloadCacheInvalidate(key) {
  const bucket = readBucket(DL_KEY);
  if (key in bucket) { delete bucket[key]; writeBucket(DL_KEY, bucket); }
}
export function clearExpiredDownloads() {
  writeBucket(DL_KEY, readBucket(DL_KEY));
}

/* ================= REQUEST LAYER =================
   - Single client queue, MAX 2 concurrent to API_BASE_URL
   - In-flight dedup by METHOD:URL(:body)
   - 30s AbortController timeout, <=2 retries w/ 1.5s / 3s backoff
     on 502/503/504 or network/timeout errors
=================================================== */
const MAX_CONCURRENT = 2;
const REQUEST_TIMEOUT_MS = 30000;
const RETRY_DELAYS_MS = [1500, 3000];

let activeCount = 0;
const waitQueue = []; // { resolve } — each waiter is one queued request slot
let queuedCount = 0;  // requests currently waiting (for Queue #N display)
let pendingCount = 0; // queued + in-flight (drives the status pill)

function releaseSlot() {
  activeCount--;
  const next = waitQueue.shift();
  if (next) { activeCount++; next.resolve(); }
  updateStatus();
}
function acquireSlot() {
  if (activeCount < MAX_CONCURRENT) {
    activeCount++;
    return Promise.resolve();
  }
  queuedCount++;
  updateStatus();
  return new Promise(resolve => {
    waitQueue.push({ resolve: () => { queuedCount--; resolve(); } });
  });
}

function updateStatus() {
  if (pendingCount === 0) { setStatus(null); setWake(false); return; }
  // latest label is set by the request itself; position shown by acquireSlot
}

/* ---- in-flight deduplication ---- */
const inflight = new Map(); // "METHOD:URL[:body]" -> Promise(json)

function dedupKey(method, url, body) {
  return method + ":" + url + (body ? ":" + body : "");
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

/* One attempt through the queue. Throws on non-retryable failures. */
function attempt(method, url, body, label, timeoutMs) {
  return acquireSlot().then(() => runAttempt(method, url, body, label, timeoutMs));
}

async function runAttempt(method, url, body, label, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("timeout"), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "ngrok-skip-browser-warning": "true",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(BOT_API_KEY ? { "Authorization": "Bearer " + BOT_API_KEY } : {})
      },
      ...(body ? { body } : {}),
      signal: ctrl.signal
    });
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      const err = new Error("HTTP " + res.status);
      err.retryable = true;
      throw err;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } catch (err) {
    if (err.name === "AbortError" || String(err).includes("timeout")) {
      const e = new Error("timeout");
      e.retryable = true;
      throw e;
    }
    if (err instanceof TypeError) err.retryable = true; // network error
    throw err;
  } finally {
    clearTimeout(timer);
    releaseSlot();
  }
}

/**
 * Queue + dedup + retry wrapper for requests to API_BASE_URL.
 * label: status-pill text, e.g. "Searching..."
 * onWake: called on retryable failures (shows the waking banner while retrying)
 */
function requestThroughQueue(method, url, { body, label = "Loading...", timeoutMs = REQUEST_TIMEOUT_MS, onWake } = {}) {
  const key = dedupKey(method, url, body);
  if (inflight.has(key)) return inflight.get(key);

  pendingCount++;
  setStatus(label);

  const p = (async () => {
    for (let attemptNo = 0; ; attemptNo++) {
      try {
        return await attempt(method, url, body, label, timeoutMs);
      } catch (err) {
        const canRetry = attemptNo < RETRY_DELAYS_MS.length && (err.retryable === true);
        if (canRetry) {
          const waitMs = RETRY_DELAYS_MS[attemptNo];
          if (onWake) onWake({ attempt: attemptNo, last: false, err });
          setWake(true);
          await delay(waitMs);
          continue;
        }
        if (onWake) onWake({ attempt: attemptNo, last: true, err });
        throw err;
      }
    }
  })();

  inflight.set(key, p);
  const cleanup = () => {
    inflight.delete(key);
    pendingCount--;
    if (pendingCount === 0) { setStatus(null); setWake(false); }
    else updateStatus();
  };
  p.then(cleanup, cleanup);
  return p;
}

function apiGet(url, opts = {}) {
  return requestThroughQueue("GET", url, opts);
}

/* ================= API endpoints (cache-first) ================= */
function headers() {
  return {
    "ngrok-skip-browser-warning": "true",
    ...(BOT_API_KEY ? { "Authorization": "Bearer " + BOT_API_KEY } : {})
  };
}

export const api = {
  moviesLatest: (page) => apiGet(API_BASE_URL + "/latest?page=" + encodeURIComponent(page), { label: "Loading movies..." }),
  tvLatest: (page) => apiGet(API_BASE_URL + "/tv/latest?page=" + encodeURIComponent(page), { label: "Loading TV series..." }),
  searchMovies: (q) => apiGet(API_BASE_URL + "/search?q=" + encodeURIComponent(q), { label: "Searching..." }),
  searchTv: (q) => apiGet(API_BASE_URL + "/tv/search?q=" + encodeURIComponent(q), { label: "Searching..." }),

  // Catalog + details cached 7d; downloads separately with a strict 6h TTL.
  async moviesLatestCached(page) {
    const key = "ml:" + page;
    const hit = cacheGet(key);
    if (hit) return hit; // cache-first: no network call when fresh
    const data = await apiGet(API_BASE_URL + "/latest?page=" + encodeURIComponent(page), { label: "Loading movies... (waking server)" });
    cacheSet(key, data);
    return data;
  },
  async tvLatestCached(page) {
    const key = "tvl:" + page;
    const hit = cacheGet(key);
    if (hit) return hit;
    const data = await apiGet(API_BASE_URL + "/tv/latest?page=" + encodeURIComponent(page), { label: "Loading TV series... (waking server)" });
    cacheSet(key, data);
    return data;
  },
  async searchMoviesCached(q) {
    const key = "sm:" + q.toLowerCase();
    const hit = cacheGet(key);
    if (hit) return hit;
    const data = await apiGet(API_BASE_URL + "/search?q=" + encodeURIComponent(q), { label: "Searching..." });
    cacheSet(key, data, 60 * 60 * 1000);
    return data;
  },
  async searchTvCached(q) {
    const key = "stv:" + q.toLowerCase();
    const hit = cacheGet(key);
    if (hit) return hit;
    const data = await apiGet(API_BASE_URL + "/tv/search?q=" + encodeURIComponent(q), { label: "Searching..." });
    cacheSet(key, data, 60 * 60 * 1000);
    return data;
  },

  // Movie details + downloads: metadata cached 7d, download links cached 8h.
  async movieDetails(url, { force = false } = {}) {
    const enc = encodeURIComponent(url);
    const dlKey = "mdl:" + url;
    const metaKey = "mmeta:" + url;
    if (force) downloadCacheInvalidate(dlKey);
    const cachedDl = downloadCacheGet(dlKey);
    const cachedMeta = cacheGet(metaKey);
    if (cachedDl && cachedMeta) return cachedDl; // 8h-fresh downloads + metadata
    const data = await apiGet(API_BASE_URL + "/dl?url=" + enc, { label: "Loading details..." });
    cacheSet(metaKey, { title: data.title, poster: data.poster, imdb_rating: data.imdb_rating, story: data.story });
    downloadCacheSet(dlKey, data);
    return data;
  },

  // TV series metadata only — never caches episode download links. 7d TTL.
  async seriesDetails(url) {
    const key = "sd:" + url;
    const hit = cacheGet(key);
    if (hit) return hit;
    const data = await apiGet(API_BASE_URL + "/tv?url=" + encodeURIComponent(url), { label: "Loading details..." });
    cacheSet(key, data);
    return data;
  },

  // Per-episode downloads — ONLY called when the user taps one episode.
  // Strict 30-minute TTL; expired links are never reused.
  async episodeDownloads(url, { force = false } = {}) {
    const key = "edl:" + url;
    if (force) downloadCacheInvalidate(key);
    const hit = downloadCacheGet(key);
    if (hit) return hit;
    const data = await apiGet(API_BASE_URL + "/tv/dl?url=" + encodeURIComponent(url), { label: "Resolving episode links..." });
    downloadCacheSet(key, data, TV_DOWNLOAD_CACHE_TTL_MS);
    return data;
  },

  /* ---------- Bot status (separate origin, not throttled by the API queue) ---------- */
  async fetchBotStatus() {
    try {
      const res = await fetch(BOT_STATUS_URL, { headers: { "ngrok-skip-browser-warning": "true" } });
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      return json;
    } catch {
      return null; // offline / network error — UI shows "Bot Offline"
    }
  },

  /* ---------- Bot bridge (separate origin, not throttled by the API queue) ---------- */
  async sendToBot(payload) {
    const body = { ...payload, groupJid: GROUP_JID };
    let res;
    try {
      res = await fetch(BOT_SEND_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "ngrok-skip-browser-warning": "true",
          ...(BOT_API_KEY ? { "Authorization": "Bearer " + BOT_API_KEY } : {})
        },
        body: JSON.stringify(body)
      });
    } catch (err) {
      // network / DNS / CORS / cold-start failure on the ngrok tunnel
      return { status: 0, json: { message_si: "⚠️ Bot bridge එකට සම්බන්ධ වෙන්න බැරි වුණා — පොඩි වෙලාවක් පස්සේ උත්සාහ කරන්න." } };
    }
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON error body */ }
    return { status: res.status, json };
  }
};
