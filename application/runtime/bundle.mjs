import { buildSync } from "esbuild";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const stage = resolve(process.argv[2]);
buildSync({
  entryPoints: [resolve(stage, "aws-entry.mjs")],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  minify: true,
  legalComments: "eof",
  nodePaths: [fileURLToPath(new URL("./node_modules/", import.meta.url))],
  outfile: resolve(stage, "aws-entry.js"),
});
