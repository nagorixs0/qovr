// Minimal CDP client for driving the Tauri/WebView2 window during development.
//
// The app must be started with remote debugging enabled, for example:
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
//   pnpm tauri dev
//
// Usage:
//   node scripts/cdp.mjs targets
//   node scripts/cdp.mjs eval "document.title"
//   node scripts/cdp.mjs setfile "E:\\clips\\sample.mp4"
//   node scripts/cdp.mjs key "Space"
//   node scripts/cdp.mjs key "Shift+ArrowRight"
//   node scripts/cdp.mjs click 640,420
//   node scripts/cdp.mjs metrics
//
// This is a dev-only helper; it is not shipped in the app bundle.

const HOST = process.env.QOVR_CDP_HOST ?? "http://127.0.0.1:9333";
const TIMEOUT_MS = Number(process.env.QOVR_CDP_TIMEOUT ?? 180_000);

async function findPageTarget() {
  const response = await fetch(`${HOST}/json/list`);
  if (!response.ok) throw new Error(`CDP list failed: HTTP ${response.status}`);
  const targets = await response.json();
  const page = targets.find(
    (target) => target.type === "page" && !target.url.startsWith("devtools://"),
  );
  if (!page?.webSocketDebuggerUrl) {
    throw new Error(`no page target found (${targets.map((t) => t.type).join(", ")})`);
  }
  return page;
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      }
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 15_000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", (event) => {
        clearTimeout(timer);
        reject(new Error(`CDP socket error: ${event.message ?? "unknown"}`));
      });
    });
    return new Cdp(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const argument = argv.slice(1).join(" ");
  if (!command) {
    console.error("usage: node scripts/cdp.mjs <targets|eval|boot|setfile|key|click|drag|shot|metrics> [argument]");
    process.exit(2);
  }

  const target = await findPageTarget();
  if (command === "targets") {
    console.log(JSON.stringify(target, null, 2));
    return;
  }

  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  try {
    if (command === "eval") {
      if (!argument) throw new Error("eval needs an expression");
      const result = await cdp.send("Runtime.evaluate", {
        expression: argument,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails;
        console.error(
          `page exception: ${detail.exception?.description ?? detail.text ?? "unknown"}`,
        );
        process.exit(1);
      }
      console.log(JSON.stringify(result.result?.value ?? null, null, 2));
      return;
    }

    if (command === "boot") {
      // Reload with normal motion enabled and sample the splash from one
      // session, because the emulation override dies with the connection.
      const { writeFile } = await import("node:fs/promises");
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
      });
      await cdp.send("Page.reload", { ignoreCache: true });
      const sample = async (label) => {
        const expression = `(() => {
          const splash = document.querySelector('.splash');
          const win = document.querySelector('.boot-window');
          const bar = document.querySelector('.boot-progress span');
          const style = win ? getComputedStyle(win) : null;
          return {
            splash: Boolean(splash),
            leaving: Boolean(splash && splash.classList.contains('leaving')),
            winWidth: win ? Math.round(win.getBoundingClientRect().width) : null,
            winOpacity: style ? Number(style.opacity) : null,
            barWidth: bar ? Math.round(bar.getBoundingClientRect().width) : null,
            step: document.querySelector('.boot-step')?.textContent ?? null,
            home: Boolean(document.querySelector('.home')),
          };
        })()`;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            const result = await cdp.send("Runtime.evaluate", {
              expression,
              returnByValue: true,
            });
            return { at: label, ...(result.result?.value ?? {}) };
          } catch (error) {
            if (attempt === 3) throw error;
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
        }
        return null;
      };
      const started = Date.now();
      const samples = [];
      for (const mark of [450, 1200, 2100, 2900, 3600]) {
        const delay = mark - (Date.now() - started);
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        samples.push(await sample(`${mark}ms`));
      }
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      const out = argument || "boot.png";
      await writeFile(out, Buffer.from(data, "base64"));
      console.log(JSON.stringify({ samples, shot: out }, null, 2));
      return;
    }

    if (command === "setfile") {
      if (!argument) throw new Error("setfile needs a path");
      const { root } = await cdp.send("DOM.getDocument", { depth: 1 });
      const { nodeId } = await cdp.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: "input[type=file]",
      });
      if (!nodeId) throw new Error("file input not found");
      await cdp.send("DOM.setFileInputFiles", { files: [argument], nodeId });
      console.log(JSON.stringify({ ok: true, file: argument }));
      return;
    }

    if (command === "drag") {
      const [from, to] = (argument ?? "").split(/\s+/);
      const [x1, y1] = (from ?? "").split(",").map(Number);
      const [x2, y2] = (to ?? "").split(",").map(Number);
      if (![x1, y1, x2, y2].every(Number.isFinite)) {
        throw new Error("drag needs 'x1,y1 x2,y2'");
      }
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1 });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: x1,
        y: y1,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      const steps = 14;
      for (let index = 1; index <= steps; index += 1) {
        const x = x1 + ((x2 - x1) * index) / steps;
        const y = y1 + ((y2 - y1) * index) / steps;
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
          button: "left",
          buttons: 1,
        });
      }
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: x2,
        y: y2,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      console.log(JSON.stringify({ ok: true, from: [x1, y1], to: [x2, y2] }));
      return;
    }

    if (command === "shot") {
      const { writeFile } = await import("node:fs/promises");
      const out = argument ?? "shot.png";
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await writeFile(out, Buffer.from(data, "base64"));
      console.log(JSON.stringify({ ok: true, file: out, bytes: Buffer.byteLength(data, "base64") }));
      return;
    }

    if (command === "key") {
      if (!argument) throw new Error("key needs a name, e.g. Space or Shift+ArrowRight");
      const parts = argument.split("+");
      const name = parts.pop();
      const mods = new Set(parts.map((part) => part.toLowerCase()));
      const named = {
        Space: { key: " ", code: "Space", vk: 32, text: " " },
        Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
        Escape: { key: "Escape", code: "Escape", vk: 27 },
        Tab: { key: "Tab", code: "Tab", vk: 9 },
        Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
        Delete: { key: "Delete", code: "Delete", vk: 46 },
        Home: { key: "Home", code: "Home", vk: 36 },
        End: { key: "End", code: "End", vk: 35 },
        ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
        ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
        ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
        ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
      }[name];
      const base =
        named ??
        (name.length === 1
          ? {
              key: name,
              code: /[0-9]/.test(name) ? `Digit${name}` : `Key${name.toUpperCase()}`,
              vk: name.toUpperCase().charCodeAt(0),
              text: name,
            }
          : null);
      if (!base) throw new Error(`unknown key: ${name}`);
      const modifierBits =
        (mods.has("alt") ? 1 : 0) |
        (mods.has("ctrl") || mods.has("control") ? 2 : 0) |
        (mods.has("meta") || mods.has("cmd") ? 4 : 0) |
        (mods.has("shift") ? 8 : 0);
      const shared = {
        key: mods.has("shift") && base.key.length === 1 ? base.key.toUpperCase() : base.key,
        code: base.code,
        windowsVirtualKeyCode: base.vk,
        nativeVirtualKeyCode: base.vk,
        modifiers: modifierBits,
      };
      await cdp.send("Input.dispatchKeyEvent", {
        type: base.text ? "keyDown" : "rawKeyDown",
        ...shared,
        ...(base.text ? { text: base.text, unmodifiedText: base.text } : {}),
      });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...shared });
      console.log(JSON.stringify({ ok: true, keys: argument }));
      return;
    }

    if (command === "click") {
      const [rawX, rawY] = (argument ?? "").split(",");
      const x = Number(rawX);
      const y = Number(rawY);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("click needs x,y");
      const point = { x, y, button: "left", clickCount: 1 };
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
      console.log(JSON.stringify({ ok: true, at: [x, y] }));
      return;
    }

    if (command === "motion") {
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-reduced-motion", value: argument === "reduce" ? "reduce" : "no-preference" },
        ],
      });
      console.log(JSON.stringify({ ok: true, motion: argument ?? "no-preference" }));
      return;
    }

    if (command === "splash") {
      const { writeFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const dir = argument ?? process.env.TEMP ?? ".";
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const capture = async (name) => {
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        const file = join(dir, name);
        await writeFile(file, Buffer.from(data, "base64"));
        return file;
      };
      // Force full motion so the bumper is observable even when the OS asks for
      // reduced motion (this machine does).
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
      });
      await cdp.send("Page.reload", { ignoreCache: false });
      await sleep(450);
      const early = await capture("qovr-splash-a.png");
      await sleep(700);
      const mid = await capture("qovr-splash-b.png");
      await sleep(1900);
      const check = await cdp.send("Runtime.evaluate", {
        expression:
          "JSON.stringify({splash:!!document.querySelector('.splash'),app:!!document.querySelector('.topbar'),now:Math.round(performance.now())})",
        returnByValue: true,
      });
      console.log(JSON.stringify({ early, mid, after: check.result?.value }, null, 2));
      return;
    }

    if (command === "metrics") {
      await cdp.send("Performance.enable", {});
      const { metrics } = await cdp.send("Performance.getMetrics");
      const wanted = new Set([
        "JSHeapUsedSize",
        "JSHeapTotalSize",
        "Documents",
        "Frames",
        "Nodes",
        "TaskDuration",
        "ScriptDuration",
        "LayoutDuration",
        "RecalcStyleDuration",
      ]);
      const picked = Object.fromEntries(
        metrics.filter((m) => wanted.has(m.name)).map((m) => [m.name, m.value]),
      );
      console.log(JSON.stringify(picked, null, 2));
      return;
    }

    throw new Error(`unknown command: ${command}`);
  } finally {
    cdp.close();
  }
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exit(1);
});
