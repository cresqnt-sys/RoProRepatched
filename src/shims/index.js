import { readFileSync } from "node:fs";

export const patchBackendSource = readFileSync(new URL("./patchBackend.js", import.meta.url), "utf8");
