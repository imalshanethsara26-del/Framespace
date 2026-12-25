/**
 * SARA MOVIE HUB — central configuration.
 * ----------------------------------------------------------
 * KEEP THIS FILE OUT OF PUBLIC COMMITS if you add real keys.
 * In production, prefer injecting values via env vars / a
 * build step instead of committing secrets here.
 */
export const API_BASE_URL = "https://cinesubz-api-gjty.onrender.com";

export const BOT_SEND_URL = "https://thicket-headboard-wind.ngrok-free.dev/api/bot/send-movie";

export const BOT_STATUS_URL = "https://thicket-headboard-wind.ngrok-free.dev/api/bot/status";
/** How often to poll the bot status pill (ms). */
export const BOT_STATUS_POLL_MS = 15 * 1000;

export const GROUP_JID = "120363415702929363@g.us";

export const GROUP_INVITE_URL = "https://chat.whatsapp.com/FQxiJvLCvetAFPWT6oYJ8c?s=cl&p=a&iam=2";

/** Optional shared-secret the bot bridge may require. Leave "" if unused. */
export const BOT_API_KEY = "";

/** Catalog/posters/details cache: 7 days. */
export const CATALOG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Resolved download links only: 8 hours (28800000 ms). */
export const DOWNLOAD_CACHE_TTL_MS = 8 * 60 * 60 * 1000;

/** TV series episode download links: same 8-hour rule. */
export const TV_DOWNLOAD_CACHE_TTL_MS = 8 * 60 * 60 * 1000;
