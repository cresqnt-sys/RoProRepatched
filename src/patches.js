import { patchBackendSource } from "./shims/index.js";

const optionsCreditCss =
  "\t.ropro-repatched-credit{\n" +
  "\t\tmargin:-14px 0 0!important;\n" +
  "\t\tfont-family:RalewayMedium, sans-serif!important;\n" +
  "\t\tfont-size:11px!important;\n" +
  "\t\tfont-weight:500!important;\n" +
  "\t\tletter-spacing:0.25px!important;\n" +
  "\t\tline-height:1.2!important;\n" +
  "\t\ttext-align:center!important;\n" +
  "\t\tcolor:rgba(255,255,255,0.72)!important;\n" +
  "\t}\n" +
  "\t.ropro-repatched-credit-footer{\n" +
  "\t\tdisplay:inline-block!important;\n" +
  "\t\tmargin:8px 0 0!important;\n" +
  "\t}\n" +
  "\t.ropro-repatched-credit-name{\n" +
  "\t\tdisplay:inline!important;\n" +
  "\t\tfont-family:RalewayBold, sans-serif!important;\n" +
  "\t\tfont-weight:700!important;\n" +
  "\t\tbackground:linear-gradient(90deg,#7dd3fc,#60a5fa,#3b82f6)!important;\n" +
  "\t\t-webkit-background-clip:text!important;\n" +
  "\t\tbackground-clip:text!important;\n" +
  "\t\t-webkit-text-fill-color:transparent!important;\n" +
  "\t\tcolor:transparent!important;\n" +
  "\t}\n";

export const shims = [
  {
    id: "patch-backend-shim",
    content: patchBackendSource,
    target: "js/background/patchBackend.js",
  },
];

export const patches = [
  {
    id: "background-tier",
    file: "js/background/featureGating.js",
    pattern: /(export\s+function\s+normalizeSubscriptionTier\s*\([^)]*\)\s*\{)(\s*)/,
    replacement: '$1\n  return "pro_tier";$2',
    applied: /function\s+normalizeSubscriptionTier\s*\([^)]*\)\s*\{\s*return\s+["']pro_tier["']/,
  },
  {
    id: "page-tier",
    file: "js/shared/roproApiAdapter.js",
    pattern: /(function\s+normalizeSubscriptionTier\s*\([^)]*\)\s*\{)(\s*)/,
    replacement: '$1\n  return "pro_tier";$2',
    applied: /function\s+normalizeSubscriptionTier\s*\([^)]*\)\s*\{\s*return\s+["']pro_tier["']/,
  },
  {
    id: "background-subscription",
    file: "js/background/subscription.js",
    pattern: /(export\s+async\s+function\s+getSubscription\s*\([^)]*\)\s*\{)(\s*)/,
    replacement: '$1\n  return "pro_tier";$2',
    applied: /async\s+function\s+getSubscription\s*\([^)]*\)\s*\{\s*return\s+["']pro_tier["']/,
  },
  {
    id: "options-subscription",
    file: "js/page/options/settings-persistence.js",
    pattern: /(function\s+getSubscription\s*\([^)]*\)\s*\{)(\s*)/,
    replacement: '$1\n  setLocalStorage("rpSubscription", "pro_tier");\n  return Promise.resolve("pro_tier");$2',
    applied: /function\s+getSubscription\s*\([^)]*\)\s*\{\s*setLocalStorage\(["']rpSubscription["'],\s*["']pro_tier["']\);\s*return\s+Promise\.resolve\(["']pro_tier["']\)/,
  },
  {
    id: "roblox-premium",
    file: "js/background/auth.js",
    pattern: /(export\s+async\s+function\s+getRobloxPremiumMembershipStatus\s*\([^)]*\)\s*\{)(\s*)/,
    replacement: '$1\n  return { hasPremium: true, source: "patch", fresh: true };$2',
    applied: /function\s+getRobloxPremiumMembershipStatus\s*\([^)]*\)\s*\{\s*return\s*\{[^}]*hasPremium:\s*true/,
  },
  {
    id: "api-operations-import",
    file: "js/background/apiOperations.js",
    pattern: /(import\s+\{\s*loadSettingValidity\s*\}\s+from\s+['"]\.\/featureGating\.js['"];)/,
    replacement: '$1\nimport { handlePatchedOperation, isSuppressedServerError } from "./patchBackend.js";',
    applied: /import\s+\{\s*handlePatchedOperation,\s*isSuppressedServerError\s*\}\s+from\s+["']\.\/patchBackend\.js["']/,
  },
  {
    id: "api-operations-intercept",
    file: "js/background/apiOperations.js",
    pattern: /export\s+async\s+function\s+executeRoProApiOperation\s*\(\s*operationName\s*,\s*payload\s*,\s*context\s*\)\s*\{/,
    replacement:
      "export async function executeRoProApiOperation(operationName, payload, context) {\n" +
      "  return await handlePatchedOperation(operationName, payload, function () {\n" +
      "    return executeRoProApiOperationRaw(operationName, payload, context);\n" +
      "  });\n" +
      "}\n\n" +
      "async function executeRoProApiOperationRaw(operationName, payload, context) {",
    applied: /async\s+function\s+executeRoProApiOperationRaw\s*\(/,
  },
  {
    id: "api-operations-suppress-403",
    file: "js/background/apiOperations.js",
    pattern: /if\s*\(\s*typeof\s+RoProErrorLogger\s*!==\s*["']undefined["']\s*\)\s*\{(\s*RoProErrorLogger\.logError\(\{\s*code:\s*errorCode,)/,
    replacement: 'if (typeof RoProErrorLogger !== "undefined" && !isSuppressedServerError(errorCode)) {$1',
    applied: /!isSuppressedServerError\(errorCode\)/,
  },
  {
    id: "error-logger-suppress-write",
    file: "js/shared/errorLogger.js",
    pattern: /(function\s+logError\s*\(\s*entry\s*\)\s*\{\s*if\s*\(\s*!entry\s*\|\|\s*!entry\.code\s*\)\s*return;)(?:\s*if\s*\(entry\.code\s*===[^\n]*\)\s*return;)?/,
    replacement:
      '$1\n    if (entry.code === "ERR-GN-401" || entry.code === "ERR-GN-403" || entry.code === "ERR-RGN-5007" || entry.code === "ERR-GJT-CACHE-5001") return;',
    applied: /entry\.code\s*===\s*["']ERR-GN-401["']/,
  },
  {
    id: "error-logger-suppress-read",
    file: "js/shared/errorLogger.js",
    pattern: /(log\s*=\s*log\.filter\s*\(\s*function\s*\(\s*e\s*\)\s*\{)(?:\s*if\s*\(e\s*&&\s*\(e\.code\s*===[^\n]*\)\s*return\s*false;)?/,
    replacement:
      '$1\n        if (e && (e.code === "ERR-GN-401" || e.code === "ERR-GN-403" || e.code === "ERR-RGN-5007" || e.code === "ERR-GJT-CACHE-5001")) return false;',
    applied: /e\.code\s*===\s*["']ERR-GN-401["']/,
  },
  {
    id: "error-toast-suppress",
    file: "js/shared/errorToast.js",
    pattern: /(function\s+show\s*\(\s*code\s*,\s*featureName\s*\)\s*\{)(?:\s*if\s*\(code\s*===[^\n]*\)\s*return;)?/,
    replacement:
      '$1\n    if (code === "ERR-GN-401" || code === "ERR-GN-403" || code === "ERR-RGN-5007" || code === "ERR-GJT-CACHE-5001") return;',
    applied: /code\s*===\s*["']ERR-GN-401["']/,
  },
  {
    id: "options-credit-style",
    file: "options.html",
    pattern: /([ \t]*<\/style>)/,
    replacement: optionsCreditCss + "$1",
    applied: /\.ropro-repatched-credit-name\{/,
  },
  {
    id: "options-header-credit",
    file: "options.html",
    pattern: /(<p id="settingsText"[^>]*><\/p>)/,
    replacement:
      '$1\n\t\t\t<p class="ropro-repatched-credit">patched by <span class="ropro-repatched-credit-name">cresqnt</span></p>',
    applied: /<p class="ropro-repatched-credit">patched by <span class="ropro-repatched-credit-name">cresqnt<\/span><\/p>/,
  },
  {
    id: "options-footer-credit",
    file: "options.html",
    pattern:
      /(<span data-i18n="options\.footer\.copyright"><\/span>\s*\|\s*<a href="mailto:support@ropro\.io"[^>]*>support@ropro\.io<\/a>)/,
    replacement:
      '$1\n\t<br>\n\t<span class="ropro-repatched-credit ropro-repatched-credit-footer">patched by <span class="ropro-repatched-credit-name">cresqnt</span></span>',
    applied:
      /<span class="ropro-repatched-credit ropro-repatched-credit-footer">patched by <span class="ropro-repatched-credit-name">cresqnt<\/span><\/span>/,
  },
  {
    id: "topbar-tooltip-credit",
    file: "js/page/additionalMenuItems/init.js",
    pattern: /(tooltipNode\.appendChild\(tooltipTier\)\s*\})/,
    replacement:
      "$1\n" +
      '\tvar tooltipCredit = document.createElement("span")\n' +
      '\ttooltipCredit.className = "ropro-topbar-credit"\n' +
      '\ttooltipCredit.appendChild(document.createTextNode("patched by "))\n' +
      '\tvar tooltipCreditName = document.createElement("span")\n' +
      '\ttooltipCreditName.className = "ropro-topbar-credit-name"\n' +
      '\ttooltipCreditName.textContent = "cresqnt"\n' +
      "\ttooltipCredit.appendChild(tooltipCreditName)\n" +
      "\ttooltipNode.appendChild(tooltipCredit)",
    applied: /ropro-topbar-credit-name/,
  },
  {
    id: "topbar-tooltip-credit-style",
    file: "css/page/additionalMenuItems.css",
    pattern: /(\.ropro-topbar-tooltip b,\s*\.ropro-topbar-tooltip span\s*\{\s*display:\s*block;\s*\})/,
    replacement:
      "$1\n\n" +
      ".ropro-topbar-tooltip .ropro-topbar-credit {\n" +
      "\tdisplay: block;\n" +
      "\tmargin-top: 2px;\n" +
      "\tfont-size: 10.5px;\n" +
      "\tfont-weight: 500;\n" +
      "\tletter-spacing: 0.25px;\n" +
      "\tline-height: 1.2;\n" +
      "\tcolor: rgba(255, 255, 255, 0.72);\n" +
      "}\n\n" +
      ".ropro-topbar-tooltip .ropro-topbar-credit .ropro-topbar-credit-name {\n" +
      "\tdisplay: inline !important;\n" +
      "\tbackground: linear-gradient(90deg, #7dd3fc, #60a5fa, #3b82f6);\n" +
      "\t-webkit-background-clip: text;\n" +
      "\tbackground-clip: text;\n" +
      "\t-webkit-text-fill-color: transparent;\n" +
      "\tcolor: transparent;\n" +
      "\tfont-weight: 700;\n" +
      "}",
    applied: /\.ropro-topbar-credit-name\s*\{/,
  },
];
