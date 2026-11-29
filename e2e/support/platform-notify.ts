/** Platform ≥ 0.6.0 (notification rules page, report schedules). */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function platformAtLeast(minor: number): boolean {
  const file = path.resolve(__dirname, "../../node_modules/@sitekeephq/sitekeep-ee-platform/package.json");
  if (!existsSync(file)) return false;
  const [maj, min] = (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version.split(".").map(Number);
  return maj! > 0 || min! >= minor;
}
