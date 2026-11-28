import { execFileSync } from "node:child_process";

// Find the actual GUI caller, rather than guessing from whatever app the user
// happens to be typing in when a delayed agent action starts.
export function callerProcessChain(startPid = process.ppid, readParent = pid => Number(execFileSync("/bin/ps", ["-p", String(pid), "-o", "ppid="], { encoding: "utf8", timeout: 1000 }).trim())) {
  const result = [];
  const seen = new Set();
  let pid = startPid;
  while (Number.isInteger(pid) && pid > 1 && !seen.has(pid) && result.length < 32) {
    result.push(pid);
    seen.add(pid);
    try { pid = readParent(pid); } catch { break; }
  }
  return result;
}
