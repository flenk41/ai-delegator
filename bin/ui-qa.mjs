#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

export function findBrowserBinary(explicitPath = null) {
  const envOverride =
    explicitPath ||
    process.env.AI_DELEGATOR_CHROME_BIN ||
    process.env.CHROME_PATH ||
    process.env.EDGE_PATH;
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }

  const candidates = [];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    candidates.push(
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(local, "Chromium", "Application", "chrome.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge"
    );
  }

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function killTree(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      }).unref();
    } catch {
      // ignore
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // ignore
  }
}

async function waitForHttpReady(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status > 0) return true;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url} (${lastErr?.message || "no response"})`);
}

async function waitForCdpTarget(debugPort, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  const listUrl = `http://127.0.0.1:${debugPort}/json/list`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(listUrl, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const targets = await res.json();
        const page = Array.isArray(targets)
          ? targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
          : null;
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for headless browser CDP on port ${debugPort}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (typeof globalThis.WebSocket !== "function") {
        reject(new Error("Node >= 22 built-in WebSocket is required for zero-dep ui-qa.mjs"));
        return;
      }
      const ws = new globalThis.WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", (ev) => reject(new Error(ev?.message || "CDP WebSocket error")));
      ws.addEventListener("message", (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const fns = this.listeners.get(msg.method);
          if (fns) {
            for (const fn of [...fns]) fn(msg.params);
          }
        }
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        res: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        rej: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

function buildAuditExpression(minContrast = 3.0) {
  return `(() => {
    const parseRgba = (str) => {
      if (!str) return null;
      const m = String(str).match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)(?:[,\\s/]+(\\d+(?:\\.\\d+)?))?/i);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const composite = (fg, bg) => {
      const a = fg[3];
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
      ];
    };
    const lum = ([r, g, b]) => {
      const lin = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const contrast = (c1, c2) => {
      const l1 = lum(c1), l2 = lum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const effectiveBg = (el) => {
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = getComputedStyle(cur);
        const bg = parseRgba(st.backgroundColor);
        if (bg && bg[3] > 0.02) chain.push(bg);
        if (bg && bg[3] >= 0.99) break;
        cur = cur.parentElement;
      }
      let out = [255, 255, 255, 1];
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        out = composite(chain[i], out);
      }
      return out;
    };
    const describe = (el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? '#' + el.id : '';
      const cls = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : '';
      return tag + id + cls;
    };

    const doc = document.documentElement;
    const overflowPx = Math.round(doc.scrollWidth - doc.clientWidth);

    // 1) Broken [hidden] elements still visibly rendered
    const hiddenViolations = [];
    for (const el of document.querySelectorAll('[hidden]')) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'template' || tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link') continue;
      const st = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (st.display !== 'none' && st.visibility !== 'hidden' && rect.width > 0.5 && rect.height > 0.5) {
        hiddenViolations.push(describe(el) + ' (display=' + st.display + ', ' + Math.round(rect.width) + 'x' + Math.round(rect.height) + ')');
      }
    }

    // 2) Broken visible images
    const brokenImages = [];
    for (const img of document.querySelectorAll('img')) {
      const st = getComputedStyle(img);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      if (!img.complete || img.naturalWidth === 0) {
        brokenImages.push(img.getAttribute('src') || describe(img));
      }
    }

    // 3) Real computed WCAG contrast on visible text nodes
    const contrastViolations = [];
    const seenContrast = new Set();
    const walker = document.createTreeWalker(document.body || doc, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = (node.nodeValue || '').trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg') continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.15) continue;
      // Skip sr-only / visually hidden helpers
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) continue;
      // Skip elements painted over CSS gradients/images where backgroundColor alone is not authoritative
      let hasGradBg = false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const cst = getComputedStyle(cur);
        if (cst.backgroundImage && cst.backgroundImage !== 'none') { hasGradBg = true; break; }
        const bgc = parseRgba(cst.backgroundColor);
        if (bgc && bgc[3] >= 0.99) break;
        cur = cur.parentElement;
      }
      if (hasGradBg) continue;
      const fgRaw = parseRgba(st.color);
      if (!fgRaw || fgRaw[3] < 0.15) continue;
      const bg = effectiveBg(el);
      const fg = fgRaw[3] < 0.99 ? composite(fgRaw, bg) : fgRaw;
      const ratio = contrast(fg, bg);
      if (ratio < ${Number(minContrast) || 3.0}) {
        const key = describe(el) + ':' + ratio.toFixed(1);
        if (!seenContrast.has(key)) {
          seenContrast.add(key);
          contrastViolations.push({
            selector: describe(el),
            text: text.slice(0, 32),
            ratio: Number(ratio.toFixed(2)),
          });
        }
      }
    }

    return {
      title: document.title || '',
      overflowPx,
      hiddenViolations: hiddenViolations.slice(0, 10),
      brokenImages: brokenImages.slice(0, 10),
      contrastViolations: contrastViolations.slice(0, 10),
      textElementsChecked: seenContrast.size,
    };
  })()`;
}

export async function runUiQa(options = {}) {
  try {
    return await _runUiQaOnce(options);
  } catch (err) {
    // Headless Chrome/Edge on busy Windows/CI hosts occasionally stalls on initial CDP handshake/navigate.
    // Retry once cleanly before reporting failure.
    if (/CDP timeout|Timed out waiting for headless browser CDP/i.test(String(err?.message || ""))) {
      return await _runUiQaOnce(options);
    }
    throw err;
  }
}

async function _runUiQaOnce(options = {}) {
  const {
    url,
    startCmd = null,
    cwd = process.cwd(),
    outDir = null,
    browserBin = null,
    minContrast = 3.0,
    viewports = [
      { name: "desktop", width: 1440, height: 900, mobile: false },
      { name: "mobile", width: 390, height: 844, mobile: true },
    ],
    settleMs = 350,
    timeoutMs = 20_000,
  } = options;

  if (!url) throw new Error("Missing required --url <http://...>");

  const chromeBin = findBrowserBinary(browserBin);
  if (!chromeBin) {
    throw new Error(
      "No Chrome/Edge/Chromium binary found (set AI_DELEGATOR_CHROME_BIN or CHROME_PATH)."
    );
  }

  let serverProc = null;
  let browserProc = null;
  let client = null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-uiqa-"));

  try {
    if (startCmd) {
      serverProc = spawn(startCmd, [], {
        cwd,
        shell: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      await waitForHttpReady(url, timeoutMs);
    } else {
      await waitForHttpReady(url, Math.min(timeoutMs, 8000));
    }

    const debugPort = await getFreePort();
    browserProc = spawn(
      chromeBin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--remote-allow-origins=*",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-ipc-flooding-protection",
        "--disable-features=Translate,OptimizationHints,MediaRouter",
        "--no-proxy-server",
        "--mute-audio",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        "about:blank",
      ],
      { windowsHide: true, stdio: ["ignore", "ignore", "ignore"] }
    );

    const wsUrl = await waitForCdpTarget(debugPort, timeoutMs);
    client = new CdpClient(wsUrl);
    await client.connect();

    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Network.enable");

    const consoleErrors = [];
    const pageExceptions = [];
    const failedRequests = [];

    client.on("Runtime.consoleAPICalled", (p) => {
      if (p?.type === "error") {
        const msg = (p.args || [])
          .map((a) => a.value ?? a.description ?? "")
          .filter(Boolean)
          .join(" ")
          .slice(0, 200);
        if (msg) consoleErrors.push(msg);
      }
    });
    client.on("Runtime.exceptionThrown", (p) => {
      const txt =
        p?.exceptionDetails?.exception?.description ||
        p?.exceptionDetails?.text ||
        "Uncaught exception";
      pageExceptions.push(String(txt).split(/\r?\n/)[0].slice(0, 200));
    });
    client.on("Network.responseReceived", (p) => {
      const status = Number(p?.response?.status || 0);
      const reqUrl = String(p?.response?.url || "");
      if (status >= 400 && !/\/favicon\.ico(?:$|\?)/i.test(reqUrl)) {
        failedRequests.push(`${status} ${reqUrl}`);
      }
    });
    client.on("Network.loadingFailed", (p) => {
      if (p?.canceled) return;
      const errTxt = p?.errorText || "network error";
      if (!/ERR_ABORTED/i.test(errTxt)) {
        failedRequests.push(`FAILED ${errTxt}`);
      }
    });

    if (outDir) fs.mkdirSync(outDir, { recursive: true });

    const viewportResults = [];
    const screenshots = [];
    const auditExpr = buildAuditExpression(minContrast);

    for (const vp of viewports) {
      await client.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: Boolean(vp.mobile),
      });

      const loadDone = new Promise((resolve) => {
        const timer = setTimeout(() => {
          off();
          resolve();
        }, Math.min(timeoutMs, 10_000));
        const off = client.on("Page.loadEventFired", () => {
          clearTimeout(timer);
          off();
          resolve();
        });
      });

      await client.send("Page.navigate", { url }, Math.min(timeoutMs, 12_000));
      await loadDone;
      if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));

      const evalRes = await client.send("Runtime.evaluate", {
        expression: auditExpr,
        returnByValue: true,
        awaitPromise: true,
      });
      const data = evalRes?.result?.value || {
        overflowPx: 0,
        hiddenViolations: [],
        brokenImages: [],
        contrastViolations: [],
      };

      let shotPath = null;
      if (outDir) {
        const shot = await client.send("Page.captureScreenshot", { format: "png" });
        if (shot?.data) {
          shotPath = path.join(outDir, `qa_${vp.name}.png`);
          fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
          screenshots.push(shotPath);
        }
      }

      viewportResults.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        screenshot: shotPath,
        ...data,
      });
    }

    const defects = [];
    for (const err of pageExceptions) defects.push(`JS_EXCEPTION: ${err}`);
    for (const err of consoleErrors) defects.push(`CONSOLE_ERROR: ${err}`);
    for (const req of [...new Set(failedRequests)]) defects.push(`HTTP_FAIL: ${req}`);

    for (const vr of viewportResults) {
      if (vr.overflowPx > 2) {
        defects.push(`OVERFLOW [${vr.name} ${vr.width}px]: horizontal overflow +${vr.overflowPx}px`);
      }
      for (const h of vr.hiddenViolations || []) {
        defects.push(`HIDDEN_VISIBLE [${vr.name}]: [hidden] element still rendered: ${h}`);
      }
      for (const img of vr.brokenImages || []) {
        defects.push(`BROKEN_IMAGE [${vr.name}]: ${img}`);
      }
      for (const c of vr.contrastViolations || []) {
        defects.push(
          `LOW_CONTRAST [${vr.name}]: ${c.selector} ("${c.text}") ratio=${c.ratio}:1 < ${minContrast}:1`
        );
      }
    }

    const uniqueDefects = [...new Set(defects)];
    return {
      passed: uniqueDefects.length === 0,
      url,
      browser: path.basename(chromeBin),
      viewports: viewportResults,
      screenshots,
      defects: uniqueDefects,
    };
  } finally {
    if (client) {
      try {
        await client.send("Browser.close", {}, 800);
      } catch {
        // fallback to forced killTree
      }
      client.close();
    }
    killTree(browserProc);
    killTree(serverProc);
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

export function parseUiQaArgs(argv) {
  const opts = {
    url: null,
    startCmd: null,
    cwd: process.cwd(),
    outDir: null,
    browserBin: null,
    minContrast: 3.0,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--url") opts.url = argv[++i];
    else if (a === "--start") opts.startCmd = argv[++i];
    else if (a === "--cwd") opts.cwd = path.resolve(argv[++i]);
    else if (a === "--out-dir") opts.outDir = path.resolve(argv[++i]);
    else if (a === "--browser") opts.browserBin = argv[++i];
    else if (a === "--min-contrast") opts.minContrast = Number(argv[++i]) || 3.0;
    else if (!a.startsWith("-") && !opts.url) opts.url = a;
  }
  return opts;
}

async function main() {
  const opts = parseUiQaArgs(process.argv.slice(2));
  if (opts.help || !opts.url) {
    console.log(`ai-delegator-ui-qa (Zero-Dep Headless Browser Visual & Layout QA)

Usage:
  node bin/ui-qa.mjs --url http://localhost:3000 [options]

Options:
  --url <url>             Target URL to audit (Desktop 1440px + Mobile 390px)
  --start "<cmd>"         Start local server command, wait until --url is ready, then stop it
  --cwd <dir>             Working directory for --start command
  --out-dir <dir>         Save qa_desktop.png and qa_mobile.png screenshots for Art-Director review
  --min-contrast <ratio>  Minimum computed WCAG contrast ratio (default: 3.0)
  --browser <path>        Explicit Chrome/Edge/Chromium binary path
`);
    process.exit(opts.help ? 0 : 1);
  }

  try {
    const res = await runUiQa(opts);
    const vpSummary = res.viewports
      .map((v) => `${v.name}(${v.width}px overflow=${v.overflowPx}px)`)
      .join(", ");
    if (res.passed) {
      console.log(`UI-QA PASS (${res.browser}): ${res.url} | ${vpSummary} | 0 defects`);
      if (res.screenshots.length > 0) {
        console.log(`Screenshots: ${res.screenshots.join(", ")}`);
      }
      process.exit(0);
    } else {
      console.error(`UI-QA FAIL (${res.browser}): ${res.url} | ${res.defects.length} defect(s)`);
      for (const d of res.defects.slice(0, 15)) {
        console.error(`- ${d}`);
      }
      if (res.screenshots.length > 0) {
        console.error(`Screenshots: ${res.screenshots.join(", ")}`);
      }
      process.exit(1);
    }
  } catch (err) {
    console.error(`UI-QA ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
