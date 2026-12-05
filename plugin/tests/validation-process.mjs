import { appendFileSync } from "node:fs";
const path = new URL("./.validation-processes.jsonl", import.meta.url);
const entry = { pid: process.pid, parentPid: process.ppid, command: process.argv, startedAt: new Date().toISOString(), purpose: "plugin unit validation", ports: [] };
appendFileSync(path, JSON.stringify({ ...entry, event: "start" }) + "\n");
process.once("exit", code => appendFileSync(path, JSON.stringify({ pid: process.pid, event: "exit", code, at: new Date().toISOString() }) + "\n"));
