import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { patches, shims } from "./patches.js";

function installShim(dir, shim) {
  const targetPath = join(dir, shim.target);
  const content = shim.content;
  if (existsSync(targetPath)) {
    const existing = readFileSync(targetPath, "utf8");
    if (existing === content) {
      return { id: shim.id, file: shim.target, status: "already-patched" };
    }
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, content, "utf8");
  return { id: shim.id, file: shim.target, status: "patched" };
}

export function patchDirectory(dir) {
  const results = [];

  for (const shim of shims) {
    results.push(installShim(dir, shim));
  }

  for (const patch of patches) {
    const filePath = join(dir, patch.file);
    if (!existsSync(filePath)) {
      results.push({ id: patch.id, file: patch.file, status: "missing-file" });
      continue;
    }
    const source = readFileSync(filePath, "utf8");
    if (patch.applied.test(source)) {
      results.push({ id: patch.id, file: patch.file, status: "already-patched" });
      continue;
    }
    if (!patch.pattern.test(source)) {
      results.push({ id: patch.id, file: patch.file, status: "pattern-not-found" });
      continue;
    }
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const replacement = patch.replacement.replace(/\n/g, eol);
    writeFileSync(filePath, source.replace(patch.pattern, replacement), "utf8");
    results.push({ id: patch.id, file: patch.file, status: "patched" });
  }
  return results;
}
