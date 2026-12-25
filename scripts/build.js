import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));

function formatWinVersion(raw) {
  const match = String(raw || "").match(/(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return "1.0.0.0";
  return `${match[1]}.${match[2]}.${match[3] ?? "0"}.${match[4] ?? "0"}`;
}

const winVersion = formatWinVersion(process.env.WIN_VERSION || pkg.version);
const distDir = join(rootDir, "dist");
const outfile = join(distDir, "RoProRepatched.exe");
const patchBackendPath = join(rootDir, "src", "shims", "patchBackend.js");

mkdirSync(distDir, { recursive: true });

const embedShimsPlugin = {
  name: "embed-shims",
  setup(build) {
    build.onLoad({ filter: /src[\\/]shims[\\/]index\.js$/ }, () => {
      const patchBackendSource = readFileSync(patchBackendPath, "utf8");
      return {
        contents: `export const patchBackendSource = ${JSON.stringify(patchBackendSource)};\n`,
        loader: "js",
      };
    });
  },
};

const result = await Bun.build({
  entrypoints: [join(rootDir, "src", "cli.js")],
  minify: true,
  plugins: [embedShimsPlugin],
  compile: {
    target: "bun-windows-x64-baseline",
    outfile,
    autoloadDotenv: false,
    autoloadBunfig: false,
    windows: {
      title: "RoProRepatched",
      description: "RoPro Extension Patcher",
      version: winVersion,
    },
  },
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}
