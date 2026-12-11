import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const START_TIMEOUT_MS = 20 * 60_000;
const SLOT_TOKENS = 2048;
const SLOTS = 4;

/**
 * One llama.cpp embeddings server shared by every obsidian-mcp process that
 * uses the same journal. It starts on first use, runs at low priority with a
 * thread cap, needs a per-start key and stops after idleStopMs without use.
 * Any live process may stop an idle server, so a crashed owner cannot leave it
 * running for good.
 */
export function managedEngine(options: ManagedOptions) {
  const key = JSON.stringify([
    options.journal,
    options.model,
    options.threads,
    options.idleStopMs,
  ]);
  let engine = ENGINES.get(key);
  if (!engine) ENGINES.set(key, (engine = createEngine(options)));
  return engine;
}

function createEngine(o: ManagedOptions) {
  const file = (name: string) => path.join(o.journal, `llama-engine.${name}`);
  let child: ChildProcess | undefined;
  let starting: Promise<Endpoint> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;

  const touch = () => writeFileSync(file("used"), "", { mode: 0o600 });
  const shared = (): Endpoint | undefined => {
    try {
      const e = JSON.parse(readFileSync(file("json"), "utf8"));
      if (e.model !== o.model || e.threads !== o.threads || !alive(e.pid))
        return undefined;
      return { ...e, apiKey: readFileSync(file("key"), "utf8").trim() };
    } catch {
      return undefined;
    }
  };

  function stopIfIdle() {
    let used = 0;
    try {
      used = statSync(file("used")).mtimeMs;
    } catch {}
    if (Date.now() - used < o.idleStopMs) return;
    const e = shared();
    if (e) process.kill(e.pid, "SIGTERM");
    child?.kill("SIGTERM");
    rmSync(file("json"), { force: true });
    clearInterval(idleTimer);
    idleTimer = undefined;
  }
  function watchIdle() {
    idleTimer ??= setInterval(
      stopIfIdle,
      Math.min(60_000, Math.max(1000, o.idleStopMs / 4)),
    ).unref();
  }

  async function start(): Promise<Endpoint> {
    const lock = file("lock");
    for (;;) {
      try {
        closeSync(openSync(lock, "wx", 0o600));
        writeFileSync(lock, String(process.pid));
        break;
      } catch {
        let holder = 0;
        try {
          holder = Number(readFileSync(lock, "utf8"));
        } catch {}
        if (holder && !alive(holder)) rmSync(lock, { force: true });
        else await sleep(500);
        const e = shared();
        if (e && (await healthy(e))) return e;
      }
    }
    try {
      const existing = shared();
      if (existing && (await healthy(existing))) return existing;
      const port = await freePort();
      const apiKey = randomBytes(24).toString("hex");
      writeFileSync(file("key"), apiKey, { mode: 0o600 });
      const args = [
        ...(o.model.endsWith(".gguf") ? ["-m", o.model] : ["-hf", o.model]),
        "--embeddings",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--api-key-file",
        file("key"),
        "--threads",
        String(o.threads),
        "--threads-batch",
        String(o.threads),
        "--prio",
        "-1",
        "-np",
        String(SLOTS),
        "-c",
        String(SLOT_TOKENS * SLOTS),
        "-b",
        String(SLOT_TOKENS),
        "-ub",
        String(SLOT_TOKENS),
      ];
      const proc = spawn(o.binary ?? "llama-server", args, {
        stdio: "ignore",
      });
      child = proc;
      stopWithProcess();
      const failed = new Promise<never>((_, reject) => {
        proc.once("error", (e) =>
          reject(
            Error(
              (e as NodeJS.ErrnoException).code === "ENOENT"
                ? "llama-server is not installed or not on PATH (set LLAMA_SERVER_PATH)"
                : `llama-server failed to start: ${e.message}`,
            ),
          ),
        );
        proc.once("exit", (code) =>
          reject(Error(`llama-server stopped while starting (exit ${code})`)),
        );
      });
      failed.catch(() => {});
      const endpoint: Endpoint = {
        url: `http://127.0.0.1:${port}/v1/embeddings`,
        apiKey,
        pid: proc.pid!,
        model: o.model,
        threads: o.threads,
      };
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (!(await healthy(endpoint))) {
        if (Date.now() > deadline)
          throw Error("llama-server did not become ready in time");
        await Promise.race([sleep(250), failed]);
      }
      const { apiKey: _key, ...pub } = endpoint;
      writeFileSync(file("json"), JSON.stringify(pub), { mode: 0o600 });
      proc.once("exit", () => {
        if (child === proc) child = undefined;
        if (shared()?.pid === proc.pid) rmSync(file("json"), { force: true });
      });
      return endpoint;
    } catch (e) {
      child?.kill("SIGTERM");
      child = undefined;
      throw e;
    } finally {
      rmSync(lock, { force: true });
    }
  }

  function stopWithProcess() {
    if (STOP_HOOKED) return;
    STOP_HOOKED = true;
    const stopAll = () => {
      for (const kill of STOPPERS) kill();
    };
    process.once("exit", stopAll);
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      process.once(signal, () => {
        stopAll();
        process.exit(
          128 + (signal === "SIGINT" ? 2 : signal === "SIGHUP" ? 1 : 15),
        );
      });
  }
  STOPPERS.add(() => child?.kill("SIGTERM"));

  return {
    /** Address and key of a ready server; starts one if needed, waiting at most waitMs. */
    async endpoint(waitMs = START_TIMEOUT_MS): Promise<Endpoint> {
      touch();
      watchIdle();
      const e = shared();
      if (e && (await healthy(e))) return e;
      starting ??= start().finally(() => (starting = undefined));
      return waitMs >= START_TIMEOUT_MS
        ? starting
        : Promise.race([
            starting,
            sleep(waitMs, undefined, { ref: false }).then(() => {
              throw Error("The embeddings engine is still starting");
            }),
          ]);
    },
    stopIfIdle,
  };
}

async function healthy(e: Endpoint) {
  try {
    const r = await fetch(new URL("/health", e.url), {
      headers: { authorization: `Bearer ${e.apiKey}` },
      signal: AbortSignal.timeout(2000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

const ENGINES = new Map<string, ReturnType<typeof createEngine>>();
const STOPPERS = new Set<() => void>();
let STOP_HOOKED = false;

export type ManagedEngine = ReturnType<typeof managedEngine>;

export interface ManagedOptions {
  journal: string;
  model: string;
  threads: number;
  idleStopMs: number;
  binary?: string;
}

interface Endpoint {
  url: string;
  apiKey: string;
  pid: number;
  model: string;
  threads: number;
}
