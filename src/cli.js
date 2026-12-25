#!/usr/bin/env node
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import pkg from "../package.json" with { type: "json" };
import { detectExtensionFolders } from "./detect.js";
import { patchDirectory } from "./patch.js";

const version = pkg.version;
const useColor = Boolean(process.stdout.isTTY) && !("NO_COLOR" in process.env) && process.env.TERM !== "dumb";
const commandName = "RoProRepatched";

const colors = {
  bold: "1",
  dim: "2",
  green: "32",
  red: "31",
  cyan: "36",
};

function style(text, ...codes) {
  if (!useColor || codes.length === 0) return text;
  return `\x1b[${codes.join(";")}m${text}\x1b[0m`;
}

function parseArgs(argv) {
  const options = {
    help: false,
    version: false,
    detect: false,
    yes: false,
    target: null,
  };

  let positionalOnly = false;
  for (const arg of argv) {
    if (!positionalOnly && arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && arg.startsWith("-")) {
      if (arg === "-h" || arg === "--help") {
        options.help = true;
      } else if (arg === "-v" || arg === "--version") {
        options.version = true;
      } else if (arg === "-d" || arg === "--detect") {
        options.detect = true;
      } else if (arg === "-y" || arg === "--yes") {
        options.yes = true;
      } else {
        throw new Error(`Unknown option: ${arg}`);
      }
      continue;
    }
    if (options.target !== null) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    options.target = arg;
  }

  return options;
}

function printHelp() {
  console.log(`${commandName} [path] [options]

  -d, --detect    List detected folders
  -y, --yes       Use first detected folder
  -v, --version   Print version
  -h, --help      Show help`);
}

function stripQuotes(value) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function validateTarget(raw) {
  const cleaned = stripQuotes(raw);
  if (!cleaned) {
    return { ok: false, error: "No path given." };
  }
  const target = resolve(cleaned);
  let isDir = false;
  try {
    isDir = statSync(target).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    return { ok: false, error: `Not a directory: ${target}` };
  }
  if (!existsSync(resolve(target, "manifest.json"))) {
    return { ok: false, error: `No manifest.json in ${target}` };
  }
  return { ok: true, target };
}

function formatCandidate(candidate) {
  const parts = [];
  if (candidate.browser) {
    const details = [];
    if (candidate.profile) details.push(candidate.profile);
    if (candidate.isDefaultBrowser) details.push("default browser");
    parts.push(details.length > 0 ? `${candidate.browser} (${details.join(", ")})` : candidate.browser);
  } else {
    parts.push("Local folder");
  }
  const kindLabel = candidate.kind === "local" ? "unpacked" : candidate.kind;
  const versionLabel = candidate.version ? `${kindLabel} v${candidate.version}` : kindLabel;
  return `${parts.join(" ")} - ${versionLabel}`;
}

function printDetection(defaultBrowser, candidates) {
  const browserLabel = defaultBrowser ? defaultBrowser.name : "none";
  console.log(`${style("Browser:", colors.bold)} ${browserLabel}`);

  if (candidates.length === 0) {
    console.log("No RoPro folders found.");
    return;
  }

  console.log(style("\nFound:", colors.bold));
  candidates.forEach((candidate, index) => {
    const prefix = style(`${index + 1}.`, colors.cyan, colors.bold);
    console.log(`  ${prefix} ${formatCandidate(candidate)}`);
    console.log(`     ${style(candidate.path, colors.dim)}`);
  });
}

function countStatus(results, statuses) {
  return results.filter((result) => statuses.includes(result.status)).length;
}

function runPatch(rawPath) {
  const check = validateTarget(rawPath);
  if (!check.ok) {
    console.error(check.error);
    process.exitCode = 1;
    return;
  }

  console.log(`\n${style("Patching:", colors.bold)} ${check.target}`);
  const results = patchDirectory(check.target);

  const patched = countStatus(results, ["patched"]);
  const failed = countStatus(results, ["missing-file", "pattern-not-found"]);

  if (failed > 0) {
    console.error(style(`Failed (${failed}/${results.length}).`, colors.red));
    process.exitCode = 1;
  } else if (patched === 0) {
    console.log(style("Already patched. Reload the extension or restart your browser.", colors.cyan));
  } else {
    console.log(style("Patched. Reload the extension or restart your browser.", colors.green));
  }
}

async function ask(rl, prompt) {
  try {
    return await rl.question(prompt);
  } catch {
    return null;
  }
}

async function promptForPath(rl, prompt) {
  while (true) {
    const answer = await ask(rl, prompt);
    if (answer === null) return null;
    const trimmed = answer.trim();
    if (!trimmed || trimmed.toLowerCase() === "q" || trimmed.toLowerCase() === "quit") {
      return null;
    }
    const check = validateTarget(trimmed);
    if (check.ok) return check.target;
    console.error(style(check.error, colors.red));
  }
}

async function runAuto(options) {
  console.log(style(commandName, colors.bold));
  console.log("");
  const { defaultBrowser, candidates } = detectExtensionFolders();
  printDetection(defaultBrowser, candidates);

  if (options.detect) {
    if (candidates.length === 0) process.exitCode = 1;
    return;
  }

  if (options.yes) {
    if (candidates.length === 0) {
      console.error(`\nPass a path: ${commandName} <path>`);
      process.exitCode = 1;
      return;
    }
    runPatch(candidates[0].path);
    return;
  }

  if (!process.stdin.isTTY) {
    if (candidates.length === 1) {
      runPatch(candidates[0].path);
      return;
    }
    if (candidates.length > 1) {
      console.error("\nMultiple folders found. Pass a path or --yes.");
    } else {
      console.error(`\nPass a path: ${commandName} <path>`);
    }
    process.exitCode = 1;
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("");
    if (candidates.length === 0) {
      const target = await promptForPath(rl, "Path (Enter to quit): ");
      if (target) runPatch(target);
      return;
    }

    if (candidates.length === 1) {
      const answer = await ask(rl, "Patch? [Y/n]: ");
      if (answer === null) return;
      const choice = answer.trim().toLowerCase();
      if (choice === "" || choice === "y" || choice === "yes") {
        runPatch(candidates[0].path);
        return;
      }
      if (choice === "n" || choice === "no") {
        const custom = await promptForPath(rl, "Other path (Enter to quit): ");
        if (custom) runPatch(custom);
        return;
      }
      const check = validateTarget(answer);
      if (check.ok) {
        runPatch(check.target);
      } else {
        console.error(style(check.error, colors.red));
        process.exitCode = 1;
      }
      return;
    }

    while (true) {
      const answer = await ask(rl, `Select [1-${candidates.length}] (default 1, path, or q): `);
      if (answer === null) return;
      const trimmed = answer.trim();
      if (trimmed === "") {
        runPatch(candidates[0].path);
        return;
      }
      if (trimmed.toLowerCase() === "q" || trimmed.toLowerCase() === "quit") {
        return;
      }
      if (/^\d+$/.test(trimmed)) {
        const index = Number(trimmed) - 1;
        if (index >= 0 && index < candidates.length) {
          runPatch(candidates[index].path);
          return;
        }
        console.error(style(`Pick 1-${candidates.length}.`, colors.red));
        continue;
      }
      const check = validateTarget(trimmed);
      if (check.ok) {
        runPatch(check.target);
        return;
      }
      console.error(style(check.error, colors.red));
    }
  } finally {
    rl.close();
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    printHelp();
    return;
  }
  if (options.version) {
    console.log(`${commandName} v${version}`);
    return;
  }
  if (options.target !== null) {
    console.log(style(commandName, colors.bold));
    runPatch(options.target);
    return;
  }

  await runAuto(options);
}

main();
