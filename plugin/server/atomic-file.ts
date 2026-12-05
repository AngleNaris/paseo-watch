/// <reference types="node" />
import { renameSync } from "node:fs";

// Windows scanners can briefly hold the destination open across an atomic replace.
// Preserve the original file and retry the rename; never unlink it to make room.
export function replaceAtomicFile(from: string, to: string, rename = renameSync,
  platform: string = process.platform,
  pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }) {
  for (let attempt = 0; ; attempt++) {
    try { rename(from, to); return; }
    catch (err) {
      const code = (err as { code?: string }).code;
      if (platform !== "win32" || attempt >= 3 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) throw err;
      pause(8 * (attempt + 1));
    }
  }
}
