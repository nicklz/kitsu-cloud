import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
const filename = fileURLToPath(
  new URL("../../.studio/local-owner.key", import.meta.url),
);
export function localOwner() {
  if (process.env.CALENDAR_ADMIN_TOKEN) return process.env.CALENDAR_ADMIN_TOKEN;
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString("hex"),
    temp = filename + "." + randomBytes(8).toString("hex");
  if (!fs.existsSync(filename)) {
    fs.writeFileSync(temp, key + "\n", { flag: "wx", mode: 0o600 });
    try {
      fs.linkSync(temp, filename);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    } finally {
      fs.unlinkSync(temp);
    }
  }
  const value = fs.readFileSync(filename, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(value))
    throw Error(
      "Local editor key is unreadable. Set CALENDAR_ADMIN_TOKEN or restore .studio/local-owner.key.",
    );
  return value;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(localOwner());
