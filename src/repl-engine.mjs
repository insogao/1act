import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import vm from "node:vm";
import { createCuaApi } from "./cua-api.mjs";

/**
 * Lightweight depth-0 JavaScript binding hoister so top-level `let`/`const`/`var`/
 * `function`/`async function`/`class` declarations persist across separate `js` tool calls,
 * supporting persistent `cua_repl` semantics without external parser dependencies.
 */
export function rewriteTopLevelBindings(code) {
  const len = code.length;
  let i = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let out = "";
  let stmtStart = true;

  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

  const readWord = (pos) => {
    let p = pos;
    while (p < len && isIdentPart(code[p])) p++;
    return code.slice(pos, p);
  };

  const skipWsAndComments = (pos) => {
    let p = pos;
    while (p < len) {
      if (/\s/.test(code[p])) {
        p++;
      } else if (code[p] === "/" && code[p + 1] === "/") {
        p += 2;
        while (p < len && code[p] !== "\n") p++;
      } else if (code[p] === "/" && code[p + 1] === "*") {
        p += 2;
        while (p < len && !(code[p] === "*" && code[p + 1] === "/")) p++;
        p += 2;
      } else {
        break;
      }
    }
    return p;
  };

  const readBalanced = (pos, openCh, closeCh) => {
    let p = pos + 1;
    let d = 1;
    while (p < len && d > 0) {
      const c = code[p];
      if (c === "'" || c === '"' || c === "`") {
        p = skipString(p);
        continue;
      }
      if (c === "/" && code[p + 1] === "/") {
        while (p < len && code[p] !== "\n") p++;
        continue;
      }
      if (c === "/" && code[p + 1] === "*") {
        p += 2;
        while (p < len && !(code[p] === "*" && code[p + 1] === "/")) p++;
        p += 2;
        continue;
      }
      if (c === openCh) d++;
      else if (c === closeCh) d--;
      p++;
    }
    return p;
  };

  const skipString = (pos) => {
    const quote = code[pos];
    let p = pos + 1;
    while (p < len) {
      const c = code[p];
      if (c === "\\") {
        p += 2;
        continue;
      }
      if (quote === "`" && c === "$" && code[p + 1] === "{") {
        p = readBalanced(p + 1, "{", "}");
        continue;
      }
      if (c === quote) {
        return p + 1;
      }
      p++;
    }
    return p;
  };

  // Extract identifier names from a simple or destructuring LHS pattern
  const extractPatternNames = (pattern) => {
    const names = [];
    // Strip defaults (= ...) carefully at top level of pattern
    let clean = "";
    let p = 0;
    let d = 0;
    let inDefault = false;
    while (p < pattern.length) {
      const c = pattern[p];
      if (c === "'" || c === '"') {
        const q = c;
        p++;
        while (p < pattern.length && pattern[p] !== q) {
          if (pattern[p] === "\\") p++;
          p++;
        }
        p++;
        continue;
      }
      if (inDefault) {
        if (c === "(" || c === "[" || c === "{") d++;
        else if (c === ")" || c === "]" || c === "}") {
          if (d === 0) {
            inDefault = false;
            clean += c;
          } else {
            d--;
          }
        } else if (c === "," && d === 0) {
          inDefault = false;
          clean += c;
        }
        p++;
        continue;
      }
      if (c === "=") {
        inDefault = true;
        d = 0;
        p++;
        continue;
      }
      clean += c;
      p++;
    }

    // For object patterns `{ key: alias }`, keep `alias` not `key`
    const tokens = clean.match(/[A-Za-z_$][A-Za-z0-9_$]*|[:,{}\[\]]/g) || [];
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (/^[A-Za-z_$]/.test(tok)) {
        if (tokens[t + 1] === ":") continue; // property key, not bound variable
        names.push(tok);
      }
    }
    return [...new Set(names)];
  };

  // Scan the end of a top-level declaration statement
  const findStatementEnd = (pos) => {
    let p = pos;
    let b = 0;
    let pa = 0;
    let br = 0;
    while (p < len) {
      const c = code[p];
      if (c === "'" || c === '"' || c === "`") {
        p = skipString(p);
        continue;
      }
      if (c === "/" && code[p + 1] === "/") {
        while (p < len && code[p] !== "\n") p++;
        continue;
      }
      if (c === "/" && code[p + 1] === "*") {
        p += 2;
        while (p < len && !(code[p] === "*" && code[p + 1] === "/")) p++;
        p += 2;
        continue;
      }
      if (c === "{") b++;
      else if (c === "}") b--;
      else if (c === "(") pa++;
      else if (c === ")") pa--;
      else if (c === "[") br++;
      else if (c === "]") br--;
      else if (b === 0 && pa === 0 && br === 0 && (c === ";" || c === "\n")) {
        // Check if newline continues an expression (next non-ws starts with . or ? or : or || or &&)
        if (c === "\n") {
          const next = skipWsAndComments(p + 1);
          const nextCh = code[next];
          if (nextCh && /^[.?:+\-*/|&]/.test(nextCh)) {
            p++;
            continue;
          }
        }
        return p + (c === ";" ? 1 : 0);
      }
      p++;
    }
    return len;
  };

  while (i < len) {
    const ch = code[i];

    // Comments
    if (ch === "/" && code[i + 1] === "/") {
      const start = i;
      while (i < len && code[i] !== "\n") i++;
      out += code.slice(start, i);
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      out += code.slice(start, i);
      continue;
    }

    // Strings / templates
    if (ch === "'" || ch === '"' || ch === "`") {
      const next = skipString(i);
      out += code.slice(i, next);
      i = next;
      stmtStart = false;
      continue;
    }

    // Top-level declaration check
    if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && stmtStart && isIdentStart(ch)) {
      const word = readWord(i);

      if (word === "let" || word === "const" || word === "var") {
        const afterKw = skipWsAndComments(i + word.length);
        // Ensure it's actually a declaration (not `let.foo` or `let = 1`)
        if (afterKw < len && (isIdentStart(code[afterKw]) || code[afterKw] === "{" || code[afterKw] === "[")) {
          const stmtEnd = findStatementEnd(afterKw);
          const declBody = code.slice(afterKw, stmtEnd).replace(/;\s*$/, "").trim();

          // Extract binding pattern before `=` (or whole decl if no initializer)
          let eqPos = -1;
          let b = 0, pa = 0, br = 0;
          for (let k = 0; k < declBody.length; k++) {
            const c = declBody[k];
            if (c === "{") b++;
            else if (c === "}") b--;
            else if (c === "(") pa++;
            else if (c === ")") pa--;
            else if (c === "[") br++;
            else if (c === "]") br--;
            else if (c === "=" && b === 0 && pa === 0 && br === 0 && declBody[k + 1] !== "=") {
              eqPos = k;
              break;
            }
          }

          if (eqPos !== -1) {
            const lhs = declBody.slice(0, eqPos).trim();
            const rhs = declBody.slice(eqPos + 1).trim();
            const names = extractPatternNames(lhs);
            if (names.length === 1 && lhs === names[0]) {
              out += `globalThis.${lhs} = (${rhs});`;
            } else if (names.length > 0) {
              const assigns = names.map((n) => `globalThis.${n} = ${n};`).join(" ");
              out += `{ let ${lhs} = (${rhs}); ${assigns} }`;
            } else {
              out += code.slice(i, stmtEnd);
            }
          } else {
            const names = extractPatternNames(declBody);
            out += names.map((n) => `globalThis.${n} = undefined;`).join(" ");
          }
          i = stmtEnd;
          stmtStart = true;
          continue;
        }
      }

      if (word === "function" || word === "class") {
        const afterKw = skipWsAndComments(i + word.length);
        if (afterKw < len && isIdentStart(code[afterKw])) {
          const name = readWord(afterKw);
          const bracePos = code.indexOf("{", afterKw + name.length);
          if (bracePos !== -1) {
            const endPos = readBalanced(bracePos, "{", "}");
            const fullDecl = code.slice(i, endPos);
            out += `${fullDecl}; globalThis.${name} = ${name};`;
            i = endPos;
            stmtStart = true;
            continue;
          }
        }
      }

      if (word === "async") {
        const afterAsync = skipWsAndComments(i + word.length);
        if (readWord(afterAsync) === "function") {
          const afterFn = skipWsAndComments(afterAsync + "function".length);
          if (afterFn < len && isIdentStart(code[afterFn])) {
            const name = readWord(afterFn);
            const bracePos = code.indexOf("{", afterFn + name.length);
            if (bracePos !== -1) {
              const endPos = readBalanced(bracePos, "{", "}");
              const fullDecl = code.slice(i, endPos);
              out += `${fullDecl}; globalThis.${name} = ${name};`;
              i = endPos;
              stmtStart = true;
              continue;
            }
          }
        }
      }

      out += word;
      i += word.length;
      stmtStart = false;
      continue;
    }

    if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);

    if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      if (ch === ";" || ch === "\n") stmtStart = true;
      else if (!/\s/.test(ch)) stmtStart = false;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Persistent JavaScript REPL Session (`cua_repl`).
 */
export class CuaReplEngine {
  constructor({ macClient, browserRuntime, runtimeDir, surfaces }) {
    this.macClient = macClient;
    this.browserRuntime = browserRuntime;
    this.runtimeDir = runtimeDir;
    this.screenshotDir = path.join(runtimeDir, "screenshots");
    fs.mkdirSync(this.screenshotDir, { recursive: true });
    this.surfaces = surfaces || { computer: true, browser: true };
    this.context = null;
    this._currentOutputs = null;
    this._initContext();
  }

  _formatValue(value) {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    try {
      return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
    } catch {
      return util.inspect(value, { depth: 4, colors: false });
    }
  }

  _initContext() {
    const engine = this;

    const nodeRepl = {
      write(value) {
        const text = engine._formatValue(value);
        engine._currentOutputs?.push({ type: "text", text });
      },
      async emitImage(image) {
        let bytes;
        let mimeType = "image/png";
        let filePath = null;

        if (image instanceof Uint8Array || Buffer.isBuffer(image)) {
          bytes = Buffer.from(image);
        } else if (typeof image === "string") {
          if (image.startsWith("data:")) {
            const match = image.match(/^data:([^;]+);base64,(.+)$/);
            if (!match) throw new Error("Invalid data URL passed to emitImage");
            mimeType = match[1];
            bytes = Buffer.from(match[2], "base64");
          } else {
            const resolved = image.startsWith("file://") ? new URL(image).pathname : image;
            bytes = fs.readFileSync(resolved);
            filePath = resolved;
          }
        } else if (image && typeof image === "object" && image.bytes) {
          bytes = Buffer.from(image.bytes);
          if (image.mimeType) mimeType = image.mimeType;
        } else {
          throw new TypeError("emitImage expects Uint8Array/Buffer, file/data URL, or { bytes, mimeType }");
        }

        if (!filePath) {
          const ext = mimeType.includes("jpeg") ? "jpg" : mimeType.includes("webp") ? "webp" : "png";
          filePath = path.join(engine.screenshotDir, `emit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`);
          fs.writeFileSync(filePath, bytes);
        }

        engine._currentOutputs?.push({
          type: "image",
          mimeType,
          filePath,
          base64: bytes.toString("base64"),
          byteLength: bytes.length,
        });
      },
    };

    const cua = createCuaApi({
      macClient: this.macClient,
      browserRuntime: this.browserRuntime,
      nodeRepl,
      screenshotDir: this.screenshotDir,
      runtimeDir: this.runtimeDir,
      surfaces: this.surfaces,
    });

    const sandboxConsole = {
      log: (...args) => nodeRepl.write(args.map((a) => this._formatValue(a)).join(" ")),
      info: (...args) => nodeRepl.write(args.map((a) => this._formatValue(a)).join(" ")),
      warn: (...args) => nodeRepl.write(`[warn] ${args.map((a) => this._formatValue(a)).join(" ")}`),
      error: (...args) => nodeRepl.write(`[error] ${args.map((a) => this._formatValue(a)).join(" ")}`),
    };

    const sandbox = {
      cua,
      nodeRepl,
      console: sandboxConsole,
      Buffer,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      fetch,
      AbortController,
      AbortSignal,
      structuredClone,
    };

    this.context = vm.createContext(sandbox);
    // Ensure globalThis points to the VM context itself
    vm.runInContext("this.globalThis = this;", this.context);
  }

  async evalJs(code, { timeoutMs = 120_000 } = {}) {
    const outputs = [];
    this._currentOutputs = outputs;
    const rewritten = rewriteTopLevelBindings(code);
    const wrapped = `(async () => {\n${rewritten}\n})()`;

    try {
      const script = new vm.Script(wrapped, { filename: "cua_repl.js" });
      const promise = script.runInContext(this.context, { timeout: timeoutMs });
      const value = await Promise.race([
        promise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`cua_repl execution timed out after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);

      return {
        ok: true,
        outputs,
        returnValue: value !== undefined ? this._formatValue(value) : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        outputs,
        error: err instanceof Error ? err.stack || err.message : String(err),
      };
    } finally {
      this._currentOutputs = null;
    }
  }

  reset() {
    this._initContext();
    return {
      ok: true,
      message: "cua_repl session reset. JavaScript bindings cleared; open browser tabs and native apps remain intact.",
    };
  }
}
