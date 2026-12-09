import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolvePaseoHome(override?: string): string {
  return resolve(override?.trim() || process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo"));
}
