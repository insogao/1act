/**
 * Token-efficient Accessibility Tree Diff Engine.
 * - Returns full tree on first observation or when disableDiffing=true
 * - Returns "[No accessibility tree changes]" when identical
 * - Returns a compact unified-like diff when changes are localized
 * - Automatically falls back to full tree when >60% of lines changed (e.g., navigation)
 */

function computeLCS(a, b) {
  const n = a.length;
  const m = b.length;
  // Cap DP table size for very large trees to stay instant
  if (n * m > 400_000) {
    return null;
  }
  const dp = new Uint32Array((n + 1) * (m + 1));
  const cols = m + 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * cols + j];
        const right = dp[i * cols + (j + 1)];
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "=", line: b[j] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      ops.push({ type: "-", line: a[i] });
      i++;
    } else {
      ops.push({ type: "+", line: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ type: "-", line: a[i++] });
  while (j < m) ops.push({ type: "+", line: b[j++] });
  return ops;
}

export class AXDiffTracker {
  constructor() {
    this.previousByKey = new Map();
  }

  reset(key) {
    if (key === undefined) {
      this.previousByKey.clear();
    } else {
      this.previousByKey.delete(key);
    }
  }

  format(key, currentText, { disableDiffing = false } = {}) {
    const prevText = this.previousByKey.get(key);
    this.previousByKey.set(key, currentText);

    if (disableDiffing || prevText === undefined) {
      return currentText;
    }

    if (prevText === currentText) {
      return "[No accessibility tree changes]";
    }

    const prevLines = prevText.split("\n");
    const currLines = currentText.split("\n");

    const ops = computeLCS(prevLines, currLines);
    if (!ops) {
      return currentText;
    }

    let unchanged = 0;
    for (const op of ops) {
      if (op.type === "=") unchanged++;
    }

    const total = Math.max(prevLines.length, currLines.length, 1);
    // If less than 35% of the tree remained unchanged (e.g., navigation), emit full tree
    if (unchanged / total < 0.35) {
      return currentText;
    }

    // Build compact hunked diff with 1 line of surrounding context
    const context = 1;
    const include = new Uint8Array(ops.length);
    for (let idx = 0; idx < ops.length; idx++) {
      if (ops[idx].type !== "=") {
        const start = Math.max(0, idx - context);
        const end = Math.min(ops.length - 1, idx + context);
        for (let k = start; k <= end; k++) include[k] = 1;
      }
    }

    // Always keep the header line (App: ... or Tab: ...) for orientation
    const header = currLines[0] ?? "";
    const out = [`[AX Diff] ${header}`];
    let inHunk = false;
    for (let idx = 0; idx < ops.length; idx++) {
      if (idx === 0 && ops[idx].type === "=") continue;
      if (include[idx]) {
        if (!inHunk && out.length > 1) {
          out.push("  ...");
        }
        inHunk = true;
        const { type, line } = ops[idx];
        out.push(`${type === "=" ? " " : type} ${line}`);
      } else {
        inHunk = false;
      }
    }

    return out.join("\n");
  }
}
