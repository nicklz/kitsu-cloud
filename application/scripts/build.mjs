import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const runtime = "application/runtime",
  cache = runtime + "/node_modules/.studio-lock";
const hash = createHash("sha256")
  .update(fs.readFileSync(runtime + "/package-lock.json"))
  .digest("hex");
if (!fs.existsSync(cache) || fs.readFileSync(cache, "utf8") !== hash) {
  execFileSync("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: runtime,
    stdio: "inherit",
  });
  fs.writeFileSync(cache, hash);
}
const require = createRequire(
    new URL("../runtime/package.json", import.meta.url),
  ),
  { build } = require("esbuild");
const types = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  webp: "image/webp",
  jpg: "image/jpeg",
  png: "image/png",
  ico: "image/x-icon",
  woff2: "font/woff2",
  txt: "text/plain; charset=utf-8",
};
const assets = {};
for (const name of fs.readdirSync("application/web")) {
  const type = types[name.split(".").at(-1)];
  if (type)
    assets["/" + name] = [
      type,
      fs.readFileSync("application/web/" + name).toString("base64"),
    ];
}
execFileSync(process.env.PYTHON || "python3", ["infra/scripts/source.py"]);
// Leave artwork in one copy in the Worker. A download reconstructs the identical
// ZIP from original stored media entries and the untouched ZIP headers and tail.
const archive = fs.readFileSync("dist/studio-source.zip"),
  parts = [];
let pos = 0,
  cursor = 0;
while (archive.readUInt32LE(pos) === 0x04034b50) {
  const nameLength = archive.readUInt16LE(pos + 26),
    extra = archive.readUInt16LE(pos + 28);
  const name = archive.toString("utf8", pos + 30, pos + 30 + nameLength);
  const start = pos + 30 + nameLength + extra,
    end = start + archive.readUInt32LE(pos + 18);
  const path = name.startsWith("Liz-Open-Studio/application/web/")
    ? name.slice("Liz-Open-Studio/application/web".length)
    : null;
  if (path && assets[path] && archive.readUInt16LE(pos + 8) === 0) {
    if (archive.subarray(start, end).toString("base64") !== assets[path][1])
      throw Error("Mismatched release asset " + path);
    parts.push(
      { data: archive.subarray(cursor, start).toString("base64") },
      { path },
    );
    cursor = end;
  }
  pos = end;
}
parts.push({ data: archive.subarray(cursor).toString("base64") });
fs.mkdirSync("dist/server", { recursive: true });
fs.mkdirSync("dist/.openai", { recursive: true });
await build({
  entryPoints: ["application/server/site.mjs"],
  outfile: "dist/server/index.js",
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "esm",
  plugins: [
    {
      name: "studio-assets",
      setup(b) {
        b.onResolve({ filter: /^studio:(assets|source)$/ }, (args) => ({
          path: args.path,
          namespace: "studio",
        }));
        b.onLoad({ filter: /.*/, namespace: "studio" }, (args) => ({
          contents: JSON.stringify(
            args.path === "studio:assets" ? assets : parts,
          ),
          loader: "json",
        }));
      },
    },
  ],
});
fs.copyFileSync(".openai/hosting.json", "dist/.openai/hosting.json");
// The hosting runtime reads migrations alongside the built manifest.
fs.rmSync("dist/.openai/drizzle", { recursive: true, force: true });
fs.cpSync("application/drizzle", "dist/.openai/drizzle", { recursive: true });
