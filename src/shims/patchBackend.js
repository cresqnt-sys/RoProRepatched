const PLACE_PROBE_TTL_MS = 180000;
const MAX_PROBES_PER_PLACE = 15;
const PROBE_CONCURRENCY = 5;
const PROBE_DEADLINE_MS = 8000;
const DNR_RULE_ID = 1002;

const STORAGE_KEYS = {
  dcGeoMap: "rpPatchDcGeoMap",
  ipGeoMap: "rpPatchIpGeoMap",
  outfits: "rpPatchSandboxOutfits",
  localTheme: "rpPatchLocalTheme",
  botFlags: "rpPatchTradeBotFlags",
};

const KNOWN_DATACENTERS = [
  { location: "Ashburn, US", lat: 39.0438, lon: -77.4874, count: 1 },
  { location: "Secaucus, US", lat: 40.7895, lon: -74.0565, count: 1 },
  { location: "Atlanta, US", lat: 33.749, lon: -84.388, count: 1 },
  { location: "Miami, US", lat: 25.7617, lon: -80.1918, count: 1 },
  { location: "Chicago, US", lat: 41.8781, lon: -87.6298, count: 1 },
  { location: "Dallas, US", lat: 32.7767, lon: -96.797, count: 1 },
  { location: "Los Angeles, US", lat: 34.0522, lon: -118.2437, count: 1 },
  { location: "San Jose, US", lat: 37.3382, lon: -121.8863, count: 1 },
  { location: "Seattle, US", lat: 47.6062, lon: -122.3321, count: 1 },
  { location: "London, GB", lat: 51.5074, lon: -0.1278, count: 1 },
  { location: "Amsterdam, NL", lat: 52.3676, lon: 4.9041, count: 1 },
  { location: "Frankfurt, DE", lat: 50.1109, lon: 8.6821, count: 1 },
  { location: "Paris, FR", lat: 48.8566, lon: 2.3522, count: 1 },
  { location: "Warsaw, PL", lat: 52.2297, lon: 21.0122, count: 1 },
  { location: "Mumbai, IN", lat: 19.076, lon: 72.8777, count: 1 },
  { location: "Singapore, SG", lat: 1.3521, lon: 103.8198, count: 1 },
  { location: "Tokyo, JP", lat: 35.6762, lon: 139.6503, count: 1 },
  { location: "Hong Kong, HK", lat: 22.3193, lon: 114.1694, count: 1 },
  { location: "Sydney, AU", lat: -33.8688, lon: 151.2093, count: 1 },
  { location: "Sao Paulo, BR", lat: -23.5505, lon: -46.6333, count: 1 },
];

export const SUPPRESSED_ERROR_CODES = new Set([
  "ERR-GN-401",
  "ERR-GN-403",
  "ERR-RGN-5007",
  "ERR-GJT-CACHE-5001",
]);

const placeProbeCache = new Map();
const placeProbeInflight = new Map();
let dcGeoCache = null;
let ipGeoCache = null;
let dnrEnsuredPromise = null;
let robloxCsrfToken = null;

function storageGet(area, key) {
  return new Promise((resolve) => {
    try {
      const store = area === "sync" ? chrome.storage.sync : chrome.storage.local;
      store.get(key, (result) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(undefined);
          return;
        }
        resolve(result ? result[key] : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

function storageSet(area, key, value) {
  return new Promise((resolve) => {
    try {
      const store = area === "sync" ? chrome.storage.sync : chrome.storage.local;
      store.set({ [key]: value }, () => resolve());
    } catch {
      resolve();
    }
  });
}

function parseNumericIdList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((v) => parseInt(v, 10)).filter((n) => Number.isFinite(n) && n > 0);
  }
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((v) => parseInt(v.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0);
  }
  return [];
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureGeoCaches() {
  if (!dcGeoCache) {
    const storedDc = await storageGet("local", STORAGE_KEYS.dcGeoMap);
    dcGeoCache = storedDc && typeof storedDc === "object" ? storedDc : {};
  }
  if (!ipGeoCache) {
    const storedIp = await storageGet("local", STORAGE_KEYS.ipGeoMap);
    ipGeoCache = storedIp && typeof storedIp === "object" ? storedIp : {};
  }
}

function normalizeGeoRecord(city, region, countryCode, lat, lon) {
  const parsedLat = Number(lat);
  const parsedLon = Number(lon);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLon)) return null;
  const cleanCity = String(city || region || "").trim();
  const cleanCountry = String(countryCode || "").trim().toUpperCase();
  const location = cleanCity && cleanCountry ? `${cleanCity}, ${cleanCountry}` : cleanCity || cleanCountry;
  if (!location) return null;
  return { location, lat: parsedLat, lon: parsedLon };
}

async function geolocateIp(ip) {
  await ensureGeoCaches();
  if (ipGeoCache[ip]) return ipGeoCache[ip];

  const geojs = await fetchJsonWithTimeout(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`, { credentials: "omit" }, 5000);
  let rec = geojs
    ? normalizeGeoRecord(geojs.city, geojs.region, geojs.country_code, geojs.latitude, geojs.longitude)
    : null;

  if (!rec) {
    const ipwho = await fetchJsonWithTimeout(`https://ipwho.is/${encodeURIComponent(ip)}`, { credentials: "omit" }, 5000);
    if (ipwho && ipwho.success !== false) {
      rec = normalizeGeoRecord(ipwho.city, ipwho.region, ipwho.country_code, ipwho.latitude, ipwho.longitude);
    }
  }

  if (rec) {
    ipGeoCache[ip] = rec;
    const keys = Object.keys(ipGeoCache);
    if (keys.length > 500) {
      delete ipGeoCache[keys[0]];
    }
    storageSet("local", STORAGE_KEYS.ipGeoMap, ipGeoCache);
  }
  return rec;
}

async function ensureGameJoinDnrRule() {
  if (dnrEnsuredPromise) return await dnrEnsuredPromise;
  dnrEnsuredPromise = (async () => {
    try {
      if (
        typeof chrome === "undefined" ||
        !chrome.declarativeNetRequest ||
        typeof chrome.declarativeNetRequest.updateSessionRules !== "function"
      ) {
        return true;
      }
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [DNR_RULE_ID],
        addRules: [
          {
            id: DNR_RULE_ID,
            priority: 2,
            action: {
              type: "modifyHeaders",
              requestHeaders: [{ header: "User-Agent", operation: "set", value: "Roblox/WinInet" }],
            },
            condition: {
              urlFilter: "||gamejoin.roblox.com/v1/join-game-instance",
              resourceTypes: ["xmlhttprequest"],
              tabIds: [-1],
            },
          },
        ],
      });
      return true;
    } catch {
      dnrEnsuredPromise = null;
      return false;
    }
  })();
  return await dnrEnsuredPromise;
}

async function postJoinGameInstance(placeId, gameId, retriesLeft = 1) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (robloxCsrfToken) headers["X-CSRF-TOKEN"] = robloxCsrfToken;
  let resp;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    resp = await fetch("https://gamejoin.roblox.com/v1/join-game-instance", {
      method: "POST",
      credentials: "include",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        placeId,
        gameId,
        isPlayTogetherGame: false,
        gameJoinAttemptId: crypto.randomUUID(),
      }),
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (resp.status === 403) {
    const token = resp.headers && resp.headers.get("x-csrf-token");
    if (token) {
      robloxCsrfToken = token;
      if (retriesLeft > 0) return postJoinGameInstance(placeId, gameId, retriesLeft - 1);
    }
    return null;
  }
  if (!resp.ok) return null;
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

async function resolveServerLocation(dcId, ip) {
  await ensureGeoCaches();
  const dcKey = Number.isFinite(dcId) && dcId >= 0 ? String(dcId) : null;
  if (dcKey && dcGeoCache[dcKey]) return dcGeoCache[dcKey];
  if (!ip) return null;
  const geo = await geolocateIp(ip);
  if (geo && dcKey) {
    dcGeoCache[dcKey] = geo;
    storageSet("local", STORAGE_KEYS.dcGeoMap, dcGeoCache);
  }
  return geo;
}

async function probePlaceServers(placeId) {
  const now = Date.now();
  const cached = placeProbeCache.get(placeId);
  if (cached && cached.expiresAt > now) {
    return cached;
  }
  if (placeProbeInflight.has(placeId)) {
    return await placeProbeInflight.get(placeId);
  }
  const promise = (async () => {
    await ensureGeoCaches();
    await ensureGameJoinDnrRule();

    const descUrl = `https://games.roblox.com/v1/games/${placeId}/servers/Public?sortOrder=Desc&excludeFullGames=true&limit=100`;
    const descData = await fetchJsonWithTimeout(descUrl, { credentials: "include" }, 10000);
    let rows = descData && Array.isArray(descData.data) ? descData.data : [];
    if (rows.length < 15) {
      const ascUrl = `https://games.roblox.com/v1/games/${placeId}/servers/Public?sortOrder=Asc&excludeFullGames=true&limit=100`;
      const ascData = await fetchJsonWithTimeout(ascUrl, { credentials: "include" }, 10000);
      if (ascData && Array.isArray(ascData.data)) {
        const seen = new Set(rows.map((r) => r && r.id));
        for (const r of ascData.data) {
          if (r && r.id && !seen.has(r.id)) {
            seen.add(r.id);
            rows.push(r);
          }
        }
      }
    }

    const joinable = rows.filter(
      (r) => r && typeof r.id === "string" && r.id.length > 0 && Number(r.playing) < Number(r.maxPlayers)
    );
    const sample = joinable.slice(0, MAX_PROBES_PER_PLACE);
    const resolvedServers = [];
    const deadline = Date.now() + PROBE_DEADLINE_MS;

    for (let i = 0; i < sample.length && Date.now() < deadline; i += PROBE_CONCURRENCY) {
      const batch = sample.slice(i, i + PROBE_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (server) => {
          const joinData = await postJoinGameInstance(placeId, server.id);
          const js = joinData && joinData.status === 2 ? joinData.joinScript : null;
          if (!js) return null;
          const dcId = parseInt(js.DataCenterId, 10);
          const endpoint = Array.isArray(js.UdmuxEndpoints) ? js.UdmuxEndpoints[0] : null;
          const ip = endpoint && typeof endpoint.Address === "string" ? endpoint.Address : null;
          const geo = await resolveServerLocation(dcId, ip);
          if (!geo) return null;
          return {
            g: server.id,
            p: placeId,
            player_count: parseInt(server.playing, 10) || 0,
            max_players: parseInt(server.maxPlayers, 10) || 0,
            player_tokens: Array.isArray(server.playerTokens) ? server.playerTokens.slice(0, 5) : [],
            location: geo.location,
            lat: geo.lat,
            lon: geo.lon,
          };
        })
      );
      for (const item of results) {
        if (item) resolvedServers.push(item);
      }
    }

    const byCity = new Map();
    for (const s of resolvedServers) {
      const existing = byCity.get(s.location);
      if (existing) {
        existing.count += 1;
      } else {
        byCity.set(s.location, { location: s.location, lat: s.lat, lon: s.lon, count: 1 });
      }
    }

    const probedById = new Map();
    for (const s of resolvedServers) {
      probedById.set(s.g, s);
    }

    const allServers = joinable.map((server) => {
      const probed = probedById.get(server.id);
      if (probed) return probed;
      return {
        g: server.id,
        p: placeId,
        player_count: parseInt(server.playing, 10) || 0,
        max_players: parseInt(server.maxPlayers, 10) || 0,
        player_tokens: Array.isArray(server.playerTokens) ? server.playerTokens.slice(0, 5) : [],
      };
    });

    const entry = {
      placeId,
      servers: resolvedServers,
      allServers,
      datacenters: Array.from(byCity.values()),
      expiresAt: Date.now() + PLACE_PROBE_TTL_MS,
    };
    placeProbeCache.set(placeId, entry);
    return entry;
  })();

  placeProbeInflight.set(placeId, promise);
  try {
    return await promise;
  } finally {
    placeProbeInflight.delete(placeId);
  }
}

async function handleGlobalServerLocations() {
  await ensureGeoCaches();
  const byCity = new Map();
  for (const dc of KNOWN_DATACENTERS) {
    byCity.set(dc.location, { ...dc });
  }
  for (const geo of Object.values(dcGeoCache)) {
    if (!geo || typeof geo.location !== "string") continue;
    if (!byCity.has(geo.location)) {
      byCity.set(geo.location, { location: geo.location, lat: geo.lat, lon: geo.lon, count: 1 });
    }
  }
  for (const entry of placeProbeCache.values()) {
    for (const dc of entry.datacenters) {
      const existing = byCity.get(dc.location);
      if (existing) {
        existing.count = Math.max(existing.count, dc.count);
      } else {
        byCity.set(dc.location, { ...dc });
      }
    }
  }
  return { ok: true, datacenters: Array.from(byCity.values()) };
}

async function handleServerLocationsForPlace(payload) {
  const placeId = parseInt(payload && payload.placeId, 10);
  if (!Number.isFinite(placeId) || placeId <= 0) {
    return { ok: true, datacenters: [] };
  }
  const probed = await probePlaceServers(placeId);
  return { ok: true, datacenters: probed.datacenters };
}

async function handleGameJoinTelemetry(payload) {
  const sample = payload && payload.sample;
  if (!sample || typeof sample !== "object") {
    return { ok: true, candidates: [] };
  }
  const placeId = parseInt(sample.place_id, 10);
  if (sample.outcome === "resolved") {
    const dcId = parseInt(sample.datacenter_id, 10);
    if (Number.isFinite(dcId) && typeof sample.udmux_ip === "string") {
      await resolveServerLocation(dcId, sample.udmux_ip);
    }
    return { ok: true };
  }
  if (sample.outcome === "probe_dead") {
    const cached = placeProbeCache.get(placeId);
    if (cached && typeof sample.game_id === "string") {
      cached.servers = cached.servers.filter((s) => s.g !== sample.game_id);
    }
    return { ok: true };
  }
  if (!Number.isFinite(placeId) || placeId <= 0) {
    return { ok: true, candidates: [], cursor_window_ms: PLACE_PROBE_TTL_MS };
  }

  const probed = await probePlaceServers(placeId);
  const preferred = typeof sample.preferred_location === "string" ? sample.preferred_location.trim() : "";
  let candidates = preferred
    ? probed.servers.slice()
    : (Array.isArray(probed.allServers) && probed.allServers.length > 0 ? probed.allServers.slice() : probed.servers.slice());
  let regionHit = null;
  let fallbackEntity = null;
  let currentlyServingEntity = null;

  if (preferred) {
    const prefLower = preferred.toLowerCase();
    const exact = candidates.filter((c) => c.location.toLowerCase() === prefLower);
    if (exact.length > 0) {
      candidates = exact;
      regionHit = "preferred_match";
      currentlyServingEntity = { location: exact[0].location };
    } else if (probed.datacenters.length > 0) {
      const global = await handleGlobalServerLocations();
      const origin = global.datacenters.find((d) => d.location.toLowerCase() === prefLower);
      let chosen = probed.datacenters[0];
      if (origin) {
        let bestDist = Infinity;
        for (const dc of probed.datacenters) {
          const dist = haversineKm(origin.lat, origin.lon, dc.lat, dc.lon);
          if (dist < bestDist) {
            bestDist = dist;
            chosen = dc;
          }
        }
      }
      candidates = candidates.filter((c) => c.location === chosen.location);
      regionHit = "fallback_match";
      fallbackEntity = { kind: "city", id: chosen.location };
      currentlyServingEntity = { location: chosen.location };
    }
  }

  const limit = parseInt(sample.limit, 10);
  if (Number.isFinite(limit) && limit > 0 && candidates.length > limit) {
    candidates = candidates.slice(0, limit);
  }

  return {
    ok: true,
    candidates,
    regionHit,
    fallbackEntity,
    currentlyServingEntity,
    cursor_window_ms: PLACE_PROBE_TTL_MS,
  };
}

function normalizeAssetCsv(raw) {
  const ids = parseNumericIdList(raw);
  return ids.join(",");
}

async function handleOutfits(operationName, payload) {
  const userKey = String(parseInt(payload && payload.userId, 10) || "default");
  const store = (await storageGet("local", STORAGE_KEYS.outfits)) || {};
  const list = Array.isArray(store[userKey]) ? store[userKey] : [];

  if (operationName === "ropro_load_outfits") {
    return list;
  }

  const assetsKey = normalizeAssetCsv(payload && payload.outfitAssets);
  if (operationName === "ropro_create_outfit") {
    if (!assetsKey) return "0";
    if (list.some((o) => o && o.items === assetsKey)) return "0";
    list.push({
      name: String((payload && payload.outfitName) || "Outfit").slice(0, 120),
      items: assetsKey,
      thumbnail: String((payload && payload.outfitThumbnail) || ""),
    });
    store[userKey] = list;
    await storageSet("local", STORAGE_KEYS.outfits, store);
    return "1";
  }

  if (operationName === "ropro_update_outfit_thumbnail") {
    const match = list.find((o) => o && o.items === assetsKey);
    if (match) {
      match.thumbnail = String((payload && payload.outfitThumbnail) || "");
      store[userKey] = list;
      await storageSet("local", STORAGE_KEYS.outfits, store);
    }
    return "1";
  }

  if (operationName === "ropro_delete_outfit") {
    store[userKey] = list.filter((o) => !o || o.items !== assetsKey);
    await storageSet("local", STORAGE_KEYS.outfits, store);
    return "1";
  }

  return "1";
}

async function handleBotFlags(operationName, payload) {
  const store = (await storageGet("local", STORAGE_KEYS.botFlags)) || {};
  if (operationName === "ropro_flag_trader") {
    const uid = parseInt(payload && payload.userId, 10);
    if (Number.isFinite(uid) && uid > 0) {
      const reqType = String((payload && payload.reqType) || "").toLowerCase();
      if (reqType === "unflag" || reqType === "remove" || reqType === "0") {
        delete store[String(uid)];
      } else {
        store[String(uid)] = true;
      }
      await storageSet("local", STORAGE_KEYS.botFlags, store);
    }
    return "1";
  }
  if (operationName === "ropro_fetch_flag") {
    const uid = parseInt(payload && payload.userId, 10);
    return Number.isFinite(uid) && store[String(uid)] ? "1" : "0";
  }
  if (operationName === "ropro_fetch_flags") {
    const ids = parseNumericIdList(payload && payload.userIds);
    return ids.filter((id) => store[String(id)]);
  }
  if (operationName === "ropro_batch_flags") {
    return {};
  }
  return [];
}

async function handleProfileTheme(operationName, payload, fallback) {
  const myId = parseInt(await storageGet("sync", "rpUserID"), 10);
  const reqUserId = parseInt(payload && payload.userId, 10);

  if (operationName === "ropro_get_profile_theme") {
    if (Number.isFinite(myId) && reqUserId === myId) {
      const localTheme = await storageGet("sync", STORAGE_KEYS.localTheme);
      if (localTheme && typeof localTheme === "object" && typeof localTheme.name === "string" && localTheme.name) {
        return { theme: JSON.stringify(localTheme) };
      }
    }
    return await fallback();
  }

  if (operationName === "ropro_save_profile_theme") {
    const themeName = typeof (payload && payload.themeName) === "string" ? payload.themeName.trim() : "";
    if (themeName === "remove") {
      await storageSet("sync", STORAGE_KEYS.localTheme, null);
      const res = await fallback();
      if (res && typeof res === "string" && (res === "SUCCESSFULLY_REMOVED" || res === "SUCCESSFULLY REMOVED")) {
        return res;
      }
      return "SUCCESSFULLY_REMOVED";
    }

    const version = parseInt(payload && payload.version, 10) === 1 ? 1 : 2;
    const isAnimated = themeName.toLowerCase().includes(".mp4");
    const hasHsl = payload && payload.h != null && payload.s != null && payload.l != null;
    const localRecord = { name: themeName, version };
    if (hasHsl) {
      localRecord.h = parseInt(payload.h, 10);
      localRecord.s = Number(payload.s);
      localRecord.l = Number(payload.l);
    }

    if (isAnimated || hasHsl) {
      await storageSet("sync", STORAGE_KEYS.localTheme, localRecord);
      return "SUCCESS";
    }

    const res = await fallback();
    if (res === "SUCCESS") {
      await storageSet("sync", STORAGE_KEYS.localTheme, null);
      return "SUCCESS";
    }
    await storageSet("sync", STORAGE_KEYS.localTheme, localRecord);
    return "SUCCESS";
  }

  return await fallback();
}

export function isSuppressedServerError(code) {
  return typeof code === "string" && SUPPRESSED_ERROR_CODES.has(code);
}

export async function handlePatchedOperation(operationName, payload, fallback) {
  switch (operationName) {
    case "ropro_get_subscription_with_key":
      return "pro_tier";
    case "ropro_free_trial_time":
      return -1;
    case "ropro_get_global_server_locations":
      return await handleGlobalServerLocations();
    case "ropro_get_server_locations_for_place":
      return await handleServerLocationsForPlace(payload);
    case "ropro_post_game_join_telemetry":
      return await handleGameJoinTelemetry(payload);
    case "ropro_get_server_age":
    case "ropro_get_server_connection_score":
      return {};
    case "ropro_load_outfits":
    case "ropro_create_outfit":
    case "ropro_update_outfit_thumbnail":
    case "ropro_delete_outfit":
      return await handleOutfits(operationName, payload);
    case "ropro_fetch_flag":
    case "ropro_fetch_flags":
    case "ropro_batch_flags":
    case "ropro_flag_trader":
      return await handleBotFlags(operationName, payload);
    case "ropro_get_profile_theme":
    case "ropro_save_profile_theme":
      return await handleProfileTheme(operationName, payload, fallback);
    default:
      return await fallback();
  }
}
