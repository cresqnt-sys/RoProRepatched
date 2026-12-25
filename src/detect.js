import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { patches } from "./patches.js";

export const ROPRO_EXTENSION_ID = "adbacgifemdbhdkfppmeilbgppmhaobf";

export function isRoProDirectory(dir) {
  return readRoProManifest(dir) !== null;
}

export function detectDefaultBrowser() {
  if (process.platform === "win32") return detectWindowsDefaultBrowser();
  if (process.platform === "darwin") return detectMacDefaultBrowser();
  if (process.platform === "linux") return detectLinuxDefaultBrowser();
  return null;
}

export function detectExtensionFolders(defaultBrowser = detectDefaultBrowser()) {
  const candidates = [];
  const seenPaths = new Set();
  const scannedUserDataDirs = new Set();

  const addCandidate = (candidate) => {
    const fullPath = resolve(candidate.path);
    const key = pathKey(fullPath);
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    candidates.push({ ...candidate, path: fullPath });
  };

  if (defaultBrowser && defaultBrowser.chromium) {
    for (const userDataDir of defaultBrowser.userDataDirs) {
      const key = pathKey(resolve(userDataDir));
      if (scannedUserDataDirs.has(key)) continue;
      scannedUserDataDirs.add(key);
      for (const match of findRoProInUserData(userDataDir, defaultBrowser.name, true)) {
        addCandidate(match);
      }
    }
  }

  for (const relative of [".", ".."]) {
    const dir = resolve(relative);
    const manifest = readRoProManifest(dir);
    if (manifest) {
      addCandidate({
        path: dir,
        version: typeof manifest.version === "string" ? manifest.version : null,
        kind: "local",
        browser: null,
        profile: null,
        isDefaultBrowser: false,
      });
    }
  }

  for (const browser of getKnownBrowsers()) {
    if (!browser.chromium) continue;
    for (const userDataDir of browser.userDataDirs) {
      if (!userDataDir || !isDirectory(userDataDir)) continue;
      const key = pathKey(resolve(userDataDir));
      if (scannedUserDataDirs.has(key)) continue;
      scannedUserDataDirs.add(key);
      for (const match of findRoProInUserData(userDataDir, browser.name, false)) {
        addCandidate(match);
      }
    }
  }

  return { defaultBrowser, candidates };
}

function findRoProInUserData(userDataDir, browserName, isDefaultBrowser) {
  if (!userDataDir || !isDirectory(userDataDir)) return [];

  const localState = readJson(join(userDataDir, "Local State"));
  const lastUsed = localState?.profile?.last_used ?? null;
  const infoCache = localState?.profile?.info_cache ?? {};
  const profiles = listProfiles(userDataDir, lastUsed, infoCache);

  const unpacked = [];
  const installed = [];
  const seen = new Set();

  for (const profile of profiles) {
    const fromPrefs = findRoProFromPreferences(profile.dir);
    for (const entry of fromPrefs) {
      const fullPath = resolve(entry.path);
      const key = pathKey(fullPath);
      if (seen.has(key)) continue;
      seen.add(key);
      const item = {
        path: fullPath,
        version: entry.version,
        kind: entry.kind,
        browser: browserName,
        profile: profile.label,
        isDefaultBrowser,
      };
      if (entry.kind === "unpacked") unpacked.push(item);
      else installed.push(item);
    }

    const storeMatch = findRoProInExtensionsDir(join(profile.dir, "Extensions", ROPRO_EXTENSION_ID));
    if (storeMatch) {
      const fullPath = resolve(storeMatch.path);
      const key = pathKey(fullPath);
      if (!seen.has(key)) {
        seen.add(key);
        installed.push({
          path: fullPath,
          version: storeMatch.version,
          kind: "installed",
          browser: browserName,
          profile: profile.label,
          isDefaultBrowser,
        });
      }
    }
  }

  return [...unpacked, ...installed];
}

function listProfiles(userDataDir, lastUsed, infoCache) {
  if (
    isDirectory(join(userDataDir, "Extensions")) ||
    existsSync(join(userDataDir, "Preferences")) ||
    existsSync(join(userDataDir, "Secure Preferences"))
  ) {
    return [{ key: "Default", label: "Default", dir: userDataDir }];
  }

  let entries = [];
  try {
    entries = readdirSync(userDataDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const profiles = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (name === "System Profile" || name === "Guest Profile") continue;
    const dir = join(userDataDir, name);
    const hasProfileData =
      name === "Default" ||
      name.startsWith("Profile ") ||
      Object.prototype.hasOwnProperty.call(infoCache, name) ||
      isDirectory(join(dir, "Extensions")) ||
      existsSync(join(dir, "Preferences")) ||
      existsSync(join(dir, "Secure Preferences"));
    if (!hasProfileData) continue;

    const cachedName = infoCache[name]?.name;
    const isGenericName = !cachedName || cachedName === name || /^(you|your chrome|person \d+)$/i.test(cachedName);
    const label = isGenericName ? name : `${cachedName} / ${name}`;
    profiles.push({ key: name, label, dir });
  }

  profiles.sort((a, b) => {
    if (a.key === lastUsed && b.key !== lastUsed) return -1;
    if (b.key === lastUsed && a.key !== lastUsed) return 1;
    if (a.key === "Default" && b.key !== "Default") return -1;
    if (b.key === "Default" && a.key !== "Default") return 1;
    return a.key.localeCompare(b.key);
  });

  return profiles;
}

function findRoProFromPreferences(profileDir) {
  const results = [];
  const extensionsDir = join(profileDir, "Extensions");

  for (const fileName of ["Secure Preferences", "Preferences"]) {
    const data = readJson(join(profileDir, fileName));
    const settings = data?.extensions?.settings;
    if (!settings || typeof settings !== "object") continue;

    for (const [extId, entry] of Object.entries(settings)) {
      if (!entry || typeof entry !== "object" || typeof entry.path !== "string" || !entry.path) continue;
      const isUnpacked = entry.location === 4;
      const candidatePath = isAbsolute(entry.path) ? entry.path : join(extensionsDir, entry.path);
      if (!isDirectory(candidatePath)) continue;

      const matchesByMeta = extId === ROPRO_EXTENSION_ID || isRoProManifest(entry.manifest);
      const diskManifest = readRoProManifest(candidatePath);
      if (!matchesByMeta && !diskManifest) continue;

      const manifest = diskManifest ?? readJson(join(candidatePath, "manifest.json"));
      if (!manifest) continue;

      const version =
        typeof manifest.version === "string"
          ? manifest.version
          : typeof entry.manifest?.version === "string"
            ? entry.manifest.version
            : null;

      results.push({
        path: candidatePath,
        version,
        kind: isUnpacked ? "unpacked" : "installed",
      });
    }
  }

  return results;
}

function findRoProInExtensionsDir(extensionDir) {
  if (!isDirectory(extensionDir)) return null;

  let entries = [];
  try {
    entries = readdirSync(extensionDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const versions = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const versionDir = join(extensionDir, entry.name);
    const manifest = readJson(join(versionDir, "manifest.json"));
    if (!manifest) continue;
    versions.push({
      dirName: entry.name,
      path: versionDir,
      version: typeof manifest.version === "string" ? manifest.version : entry.name,
    });
  }

  if (versions.length === 0) return null;
  versions.sort((a, b) => compareVersions(b.dirName, a.dirName));
  return versions[0];
}

function readRoProManifest(dir) {
  if (!isDirectory(dir)) return null;
  const manifest = readJson(join(dir, "manifest.json"));
  if (!manifest) return null;
  if (isRoProManifest(manifest)) return manifest;
  const hasPatchTargets = patches.some((patch) => patch.file !== "options.html" && existsSync(join(dir, patch.file)));
  return hasPatchTargets ? manifest : null;
}

function isRoProManifest(manifest) {
  if (!manifest || typeof manifest !== "object") return false;
  const fields = [
    manifest.short_name,
    manifest.name,
    manifest.author,
    manifest.action?.default_title,
    manifest.browser_action?.default_title,
  ];
  return fields.some((value) => typeof value === "string" && value.toLowerCase().includes("ropro"));
}

function detectWindowsDefaultBrowser() {
  const progId =
    readRegistryValue(
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
      "ProgId"
    ) ||
    readRegistryValue(
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice",
      "ProgId"
    );

  if (!progId) return null;

  const command =
    readRegistryValue(`HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, null) ||
    readRegistryValue(`HKCR\\${progId}\\shell\\open\\command`, null);
  const exePath = extractExecutablePath(command);
  const derivedDirs = deriveWindowsUserDataDirs(exePath);

  const lowerProgId = progId.toLowerCase();
  const browsers = getWindowsBrowsers();
  let matched = null;
  let bestPrefixLen = 0;

  for (const browser of browsers) {
    for (const prefix of browser.progIds) {
      const lowerPrefix = prefix.toLowerCase();
      if (lowerProgId.startsWith(lowerPrefix) && lowerPrefix.length > bestPrefixLen) {
        matched = browser;
        bestPrefixLen = lowerPrefix.length;
      }
    }
  }

  if (matched) {
    const userDataDirs = dedupePaths([...matched.userDataDirs, ...derivedDirs]).filter(isDirectory);
    return { name: matched.name, userDataDirs, chromium: matched.chromium };
  }

  const existingDerived = derivedDirs.filter(isDirectory);
  const inferredName = inferWindowsBrowserName(progId, exePath);
  return {
    name: inferredName,
    userDataDirs: existingDerived,
    chromium: existingDerived.length > 0,
  };
}

function deriveWindowsUserDataDirs(exePath) {
  if (!exePath) return [];
  const localAppData = process.env.LOCALAPPDATA;
  const exeDir = dirname(exePath);
  const dirs = [];

  if (basename(exeDir).toLowerCase() === "application") {
    const appDir = dirname(exeDir);
    const appName = basename(appDir);
    const vendorDir = dirname(appDir);
    const vendorName = basename(vendorDir);

    dirs.push(join(appDir, "User Data"));
    if (localAppData) {
      if (vendorName && !/^program files/i.test(vendorName)) {
        dirs.push(join(localAppData, vendorName, appName, "User Data"));
      }
      if (appName) {
        dirs.push(join(localAppData, appName, "User Data"));
      }
    }
  } else if (localAppData) {
    const appName = basename(exeDir);
    if (appName) dirs.push(join(localAppData, appName, "User Data"));
  }

  return dedupePaths(dirs);
}

function inferWindowsBrowserName(progId, exePath) {
  if (exePath) {
    const exeDir = dirname(exePath);
    if (basename(exeDir).toLowerCase() === "application") {
      const appName = basename(dirname(exeDir));
      if (appName) return appName;
    }
    const base = basename(exePath, ".exe");
    if (base) return base;
  }
  return progId.replace(/(HTML|HTM|URL)(-[A-Z0-9]+)?$/i, "") || progId;
}

function readRegistryValue(key, valueName) {
  const args = valueName ? ["query", key, "/v", valueName] : ["query", key, "/ve"];
  const output = runQuiet("reg", args);
  if (!output) return "";
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+)$/);
    if (match) return match[1].trim();
  }
  return "";
}

function extractExecutablePath(command) {
  if (!command) return "";
  const trimmed = command.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 1 ? trimmed.slice(1, end) : "";
  }
  const space = trimmed.indexOf(" ");
  return space > 0 ? trimmed.slice(0, space) : trimmed;
}

function detectMacDefaultBrowser() {
  const plistPath = join(
    homedir(),
    "Library",
    "Preferences",
    "com.apple.LaunchServices",
    "com.apple.launchservices.secure.plist"
  );
  const raw = runQuiet("plutil", ["-convert", "json", "-o", "-", plistPath]);
  if (!raw) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const handlers = Array.isArray(parsed?.LSHandlers) ? parsed.LSHandlers : [];
  const httpsHandler = handlers.find((item) => item?.LSHandlerURLScheme === "https");
  const httpHandler = handlers.find((item) => item?.LSHandlerURLScheme === "http");
  const bundleId = (httpsHandler?.LSHandlerRoleAll ?? httpHandler?.LSHandlerRoleAll ?? "").toLowerCase();
  if (!bundleId) return null;

  const matched = getMacBrowsers().find((browser) => browser.bundleIds.includes(bundleId));
  if (matched) {
    return {
      name: matched.name,
      userDataDirs: matched.userDataDirs.filter(isDirectory),
      chromium: matched.chromium,
    };
  }

  const shortName = bundleId.split(".").pop() || bundleId;
  return { name: shortName, userDataDirs: [], chromium: false };
}

function detectLinuxDefaultBrowser() {
  const desktop = (
    runQuiet("xdg-settings", ["get", "default-web-browser"]) ||
    runQuiet("xdg-mime", ["query", "default", "x-scheme-handler/https"])
  )
    .trim()
    .toLowerCase();

  if (!desktop) return null;
  const stem = desktop.replace(/\.desktop$/, "");

  const matched = getLinuxBrowsers().find((browser) =>
    browser.desktopIds.some((id) => stem === id || stem.startsWith(id))
  );
  if (matched) {
    return {
      name: matched.name,
      userDataDirs: matched.userDataDirs.filter(isDirectory),
      chromium: matched.chromium,
    };
  }

  return { name: stem, userDataDirs: [], chromium: false };
}

function getKnownBrowsers() {
  if (process.platform === "win32") return getWindowsBrowsers();
  if (process.platform === "darwin") return getMacBrowsers();
  if (process.platform === "linux") return getLinuxBrowsers();
  return [];
}

function getWindowsBrowsers() {
  const local = process.env.LOCALAPPDATA ?? "";
  const roaming = process.env.APPDATA ?? "";
  const localDir = (...parts) => (local ? join(local, ...parts) : "");
  const roamingDir = (...parts) => (roaming ? join(roaming, ...parts) : "");

  return [
    { name: "Google Chrome", progIds: ["ChromeHTML"], userDataDirs: [localDir("Google", "Chrome", "User Data")], chromium: true },
    { name: "Google Chrome Beta", progIds: ["ChromeBHTML"], userDataDirs: [localDir("Google", "Chrome Beta", "User Data")], chromium: true },
    { name: "Google Chrome Dev", progIds: ["ChromeDHTML"], userDataDirs: [localDir("Google", "Chrome Dev", "User Data")], chromium: true },
    { name: "Google Chrome Canary", progIds: ["ChromeSSHTML"], userDataDirs: [localDir("Google", "Chrome SxS", "User Data")], chromium: true },
    { name: "Microsoft Edge", progIds: ["MSEdgeHTM", "MSEdgeDHTML"], userDataDirs: [localDir("Microsoft", "Edge", "User Data")], chromium: true },
    { name: "Microsoft Edge Beta", progIds: ["MSEdgeBHTM"], userDataDirs: [localDir("Microsoft", "Edge Beta", "User Data")], chromium: true },
    { name: "Microsoft Edge Dev", progIds: ["MSEdgeDHTM"], userDataDirs: [localDir("Microsoft", "Edge Dev", "User Data")], chromium: true },
    { name: "Microsoft Edge Canary", progIds: ["MSEdgeSHTM"], userDataDirs: [localDir("Microsoft", "Edge SxS", "User Data")], chromium: true },
    { name: "Brave", progIds: ["BraveHTML"], userDataDirs: [localDir("BraveSoftware", "Brave-Browser", "User Data")], chromium: true },
    { name: "Brave Beta", progIds: ["BraveBHTML"], userDataDirs: [localDir("BraveSoftware", "Brave-Browser-Beta", "User Data")], chromium: true },
    { name: "Brave Nightly", progIds: ["BraveSSHTML"], userDataDirs: [localDir("BraveSoftware", "Brave-Browser-Nightly", "User Data")], chromium: true },
    { name: "Vivaldi", progIds: ["VivaldiHTM"], userDataDirs: [localDir("Vivaldi", "User Data")], chromium: true },
    { name: "Opera", progIds: ["OperaStable"], userDataDirs: [roamingDir("Opera Software", "Opera Stable")], chromium: true },
    { name: "Opera GX", progIds: ["OperaGXStable"], userDataDirs: [roamingDir("Opera Software", "Opera GX Stable")], chromium: true },
    {
      name: "Arc",
      progIds: ["ArcURL", "ArcHTML"],
      userDataDirs: [
        localDir("Packages", "TheBrowserCompany.Arc_ttt1ap7aakyb4", "LocalCache", "Local", "Arc", "User Data"),
        localDir("Arc", "User Data"),
      ],
      chromium: true,
    },
    { name: "Helium", progIds: ["HeliumHTM"], userDataDirs: [localDir("imput", "Helium", "User Data")], chromium: true },
    { name: "Chromium", progIds: ["ChromiumHTM"], userDataDirs: [localDir("Chromium", "User Data")], chromium: true },
    { name: "Thorium", progIds: ["ThoriumHTM"], userDataDirs: [localDir("Thorium", "User Data")], chromium: true },
    { name: "Yandex Browser", progIds: ["YandexHTML"], userDataDirs: [localDir("Yandex", "YandexBrowser", "User Data")], chromium: true },
    { name: "Firefox", progIds: ["FirefoxURL", "FirefoxHTML"], userDataDirs: [], chromium: false },
    { name: "LibreWolf", progIds: ["LibreWolfURL", "LibreWolfHTML"], userDataDirs: [], chromium: false },
    { name: "Zen", progIds: ["ZenURL", "ZenHTML"], userDataDirs: [], chromium: false },
    { name: "Floorp", progIds: ["FloorpURL", "FloorpHTML"], userDataDirs: [], chromium: false },
    { name: "Waterfox", progIds: ["WaterfoxURL", "WaterfoxHTML"], userDataDirs: [], chromium: false },
  ];
}

function getMacBrowsers() {
  const support = join(homedir(), "Library", "Application Support");
  const appDir = (...parts) => join(support, ...parts);

  return [
    { name: "Google Chrome", bundleIds: ["com.google.chrome"], userDataDirs: [appDir("Google", "Chrome")], chromium: true },
    { name: "Google Chrome Beta", bundleIds: ["com.google.chrome.beta"], userDataDirs: [appDir("Google", "Chrome Beta")], chromium: true },
    { name: "Google Chrome Dev", bundleIds: ["com.google.chrome.dev"], userDataDirs: [appDir("Google", "Chrome Dev")], chromium: true },
    { name: "Google Chrome Canary", bundleIds: ["com.google.chrome.canary"], userDataDirs: [appDir("Google", "Chrome Canary")], chromium: true },
    { name: "Microsoft Edge", bundleIds: ["com.microsoft.edgemac"], userDataDirs: [appDir("Microsoft Edge")], chromium: true },
    { name: "Microsoft Edge Beta", bundleIds: ["com.microsoft.edgemac.beta"], userDataDirs: [appDir("Microsoft Edge Beta")], chromium: true },
    { name: "Brave", bundleIds: ["com.brave.browser"], userDataDirs: [appDir("BraveSoftware", "Brave-Browser")], chromium: true },
    { name: "Brave Beta", bundleIds: ["com.brave.browser.beta"], userDataDirs: [appDir("BraveSoftware", "Brave-Browser-Beta")], chromium: true },
    { name: "Brave Nightly", bundleIds: ["com.brave.browser.nightly"], userDataDirs: [appDir("BraveSoftware", "Brave-Browser-Nightly")], chromium: true },
    { name: "Vivaldi", bundleIds: ["com.vivaldi.vivaldi"], userDataDirs: [appDir("Vivaldi")], chromium: true },
    { name: "Opera", bundleIds: ["com.operasoftware.opera"], userDataDirs: [appDir("com.operasoftware.Opera")], chromium: true },
    { name: "Opera GX", bundleIds: ["com.operasoftware.operagx"], userDataDirs: [appDir("com.operasoftware.OperaGX")], chromium: true },
    { name: "Arc", bundleIds: ["company.thebrowser.browser"], userDataDirs: [appDir("Arc", "User Data")], chromium: true },
    { name: "Helium", bundleIds: ["net.imput.helium"], userDataDirs: [appDir("net.imput.helium"), appDir("Helium")], chromium: true },
    { name: "Chromium", bundleIds: ["org.chromium.chromium"], userDataDirs: [appDir("Chromium")], chromium: true },
    { name: "Safari", bundleIds: ["com.apple.safari"], userDataDirs: [], chromium: false },
    { name: "Firefox", bundleIds: ["org.mozilla.firefox"], userDataDirs: [], chromium: false },
    { name: "Zen", bundleIds: ["app.zen-browser.zen", "io.github.zen_browser.zen"], userDataDirs: [], chromium: false },
    { name: "LibreWolf", bundleIds: ["org.mozilla.librewolf"], userDataDirs: [], chromium: false },
  ];
}

function getLinuxBrowsers() {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const cfgDir = (...parts) => join(config, ...parts);

  return [
    { name: "Google Chrome", desktopIds: ["google-chrome"], userDataDirs: [cfgDir("google-chrome")], chromium: true },
    { name: "Google Chrome Beta", desktopIds: ["google-chrome-beta"], userDataDirs: [cfgDir("google-chrome-beta")], chromium: true },
    { name: "Google Chrome Unstable", desktopIds: ["google-chrome-unstable"], userDataDirs: [cfgDir("google-chrome-unstable")], chromium: true },
    { name: "Microsoft Edge", desktopIds: ["microsoft-edge"], userDataDirs: [cfgDir("microsoft-edge")], chromium: true },
    { name: "Brave", desktopIds: ["brave-browser", "com.brave.browser"], userDataDirs: [cfgDir("BraveSoftware", "Brave-Browser")], chromium: true },
    { name: "Vivaldi", desktopIds: ["vivaldi-stable", "vivaldi"], userDataDirs: [cfgDir("vivaldi")], chromium: true },
    { name: "Opera", desktopIds: ["opera"], userDataDirs: [cfgDir("opera")], chromium: true },
    { name: "Chromium", desktopIds: ["chromium", "chromium-browser"], userDataDirs: [cfgDir("chromium")], chromium: true },
    { name: "Helium", desktopIds: ["helium", "net.imput.helium"], userDataDirs: [cfgDir("net.imput.helium"), cfgDir("helium")], chromium: true },
    { name: "Thorium", desktopIds: ["thorium-browser", "thorium"], userDataDirs: [cfgDir("thorium")], chromium: true },
    { name: "Firefox", desktopIds: ["firefox", "org.mozilla.firefox"], userDataDirs: [], chromium: false },
    { name: "Zen", desktopIds: ["zen", "app.zen_browser.zen"], userDataDirs: [], chromium: false },
    { name: "LibreWolf", desktopIds: ["librewolf", "io.gitlab.librewolf-community"], userDataDirs: [], chromium: false },
  ];
}

function compareVersions(a, b) {
  const partsA = String(a).split(/[._-]/);
  const partsB = String(b).split(/[._-]/);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const segA = partsA[i] ?? "0";
    const segB = partsB[i] ?? "0";
    const numA = Number(segA);
    const numB = Number(segB);
    if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) {
      return numA - numB;
    }
    if (segA !== segB) return segA.localeCompare(segB);
  }
  return 0;
}

function runQuiet(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
  } catch {
    return "";
  }
}

function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function isDirectory(target) {
  if (!target) return false;
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function dedupePaths(paths) {
  const out = [];
  const seen = new Set();
  for (const item of paths) {
    if (!item) continue;
    const key = pathKey(resolve(item));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function pathKey(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}
