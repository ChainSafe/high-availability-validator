import fs from "node:fs";
import path from "node:path";

/** Version of this package, from its `package.json` (two levels above `src/util` and `lib/util`) */
export function getVersion(): string {
  try {
    const file = path.join(import.meta.dirname, "../../package.json");
    return (JSON.parse(fs.readFileSync(file, "utf8")) as {version: string}).version;
  } catch {
    return "unknown";
  }
}
