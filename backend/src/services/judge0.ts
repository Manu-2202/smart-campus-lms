import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { env, isProd } from "../env.js";

export const LANGS: Record<string, number> = { c: 50, cpp: 54, java: 62, python: 71, javascript: 63, php: 68, csharp: 51 };
const b64 = (s: string) => Buffer.from(s ?? "", "utf8").toString("base64");
const unb64 = (s?: string | null) => (s ? Buffer.from(s, "base64").toString("utf8") : "");
export interface RunResult { status: string; statusId: number; executed?: boolean; stdout: string; stderr: string; compileOutput: string; timeMs: number; memoryKb: number }

function execProc(cmd: string, args: string[], cwd: string, stdin = "", timeoutMs = 5000): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; notFound: boolean; timeMs: number }> {
  return new Promise(resolve => {
    const start = Date.now();
    let stdout = "", stderr = "", timedOut = false, settled = false;
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    const done = (code: number | null, notFound = false) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, notFound, timeMs: Date.now() - start });
    };
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on("data", d => { if (stdout.length < 262_144) stdout += d.toString(); });
    child.stderr.on("data", d => { if (stderr.length < 262_144) stderr += d.toString(); });
    child.on("error", (err: any) => done(null, err?.code === "ENOENT"));
    child.on("close", code => done(code));
    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}

async function runLocalDev(language: string, source: string, stdin: string): Promise<RunResult> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sc-code-"));
  try {
    if (language === "python") {
      await fs.writeFile(path.join(dir, "main.py"), source, "utf8");
      let r = await execProc("python", ["main.py"], dir, stdin);
      if (r.notFound) r = await execProc("py", ["-3", "main.py"], dir, stdin);
      if (r.notFound) return { status: "Runtime Error", statusId: 11, executed: false, stdout: "", stderr: "Python is not installed locally and Judge0 is offline.", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      if (r.timedOut) return { status: "Time Limit Exceeded", statusId: 5, executed: false, stdout: r.stdout, stderr: r.stderr || "Execution timed out (5s limit).", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      return { status: r.code === 0 ? "Accepted" : "Runtime Error (NZEC)", statusId: r.code === 0 ? 3 : 11, executed: r.code === 0, stdout: r.stdout, stderr: r.stderr, compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
    }
    if (language === "javascript") {
      await fs.writeFile(path.join(dir, "main.js"), source, "utf8");
      const r = await execProc("node", ["main.js"], dir, stdin);
      if (r.notFound) return { status: "Runtime Error", statusId: 11, executed: false, stdout: "", stderr: "Node.js is not installed locally and Judge0 is offline.", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      if (r.timedOut) return { status: "Time Limit Exceeded", statusId: 5, executed: false, stdout: r.stdout, stderr: r.stderr || "Execution timed out (5s limit).", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      return { status: r.code === 0 ? "Accepted" : "Runtime Error (NZEC)", statusId: r.code === 0 ? 3 : 11, executed: r.code === 0, stdout: r.stdout, stderr: r.stderr, compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
    }
    if (language === "java") {
      const cls = source.match(/public\s+class\s+([A-Za-z_]\w*)/)?.[1] ?? "Main";
      const file = `${cls}.java`;
      await fs.writeFile(path.join(dir, file), source, "utf8");
      const c = await execProc("javac", [file], dir, "", 10_000);
      if (c.notFound) return { status: "Runtime Error", statusId: 11, executed: false, stdout: "", stderr: "Java JDK (javac) is not installed locally and Judge0 is offline.", compileOutput: "", timeMs: c.timeMs, memoryKb: 0 };
      if (c.code !== 0) return { status: "Compilation Error", statusId: 6, executed: false, stdout: "", stderr: "", compileOutput: c.stderr || c.stdout || "Compilation failed", timeMs: c.timeMs, memoryKb: 0 };
      const r = await execProc("java", ["-cp", dir, cls], dir, stdin);
      if (r.timedOut) return { status: "Time Limit Exceeded", statusId: 5, executed: false, stdout: r.stdout, stderr: r.stderr || "Execution timed out (5s limit).", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      return { status: r.code === 0 ? "Accepted" : "Runtime Error (NZEC)", statusId: r.code === 0 ? 3 : 11, executed: r.code === 0, stdout: r.stdout, stderr: r.stderr, compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
    }
    if (language === "c" || language === "cpp") {
      const compiler = language === "c" ? "gcc" : "g++";
      const srcFile = language === "c" ? "main.c" : "main.cpp";
      const exeFile = process.platform === "win32" ? "main.exe" : "./main";
      await fs.writeFile(path.join(dir, srcFile), source, "utf8");
      const c = await execProc(compiler, [srcFile, "-o", "main"], dir, "", 10_000);
      if (c.notFound) return { status: "Runtime Error", statusId: 11, executed: false, stdout: "", stderr: `Judge0 sandbox is offline and local '${compiler}' is not installed. Use python, javascript, or java locally.`, compileOutput: "", timeMs: 0, memoryKb: 0 };
      if (c.code !== 0) return { status: "Compilation Error", statusId: 6, executed: false, stdout: "", stderr: "", compileOutput: c.stderr || c.stdout, timeMs: c.timeMs, memoryKb: 0 };
      const r = await execProc(path.join(dir, exeFile), [], dir, stdin);
      if (r.timedOut) return { status: "Time Limit Exceeded", statusId: 5, executed: false, stdout: r.stdout, stderr: r.stderr || "Execution timed out (5s limit).", compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
      return { status: r.code === 0 ? "Accepted" : "Runtime Error (NZEC)", statusId: r.code === 0 ? 3 : 11, executed: r.code === 0, stdout: r.stdout, stderr: r.stderr, compileOutput: "", timeMs: r.timeMs, memoryKb: 0 };
    }
    return { status: "Runtime Error", statusId: 11, executed: false, stdout: "", stderr: `Judge0 sandbox is offline and '${language}' is not configured locally. Use python, javascript, or java locally.`, compileOutput: "", timeMs: 0, memoryKb: 0 };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

let judge0OfflineUntil = 0;

export async function runJudge0(language: string, source: string, stdin = ""): Promise<RunResult> {
  const id = LANGS[language]; if (!id) throw new Error("Unsupported language");
  if (!isProd && Date.now() < judge0OfflineUntil) {
    return runLocalDev(language, source, stdin);
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (env.JUDGE0_TOKEN) headers["X-Auth-Token"] = env.JUDGE0_TOKEN;
  // Limits are enforced by Judge0's isolate sandbox (separate service); network is disabled by default (enable_network=false).
  try {
    const r = await fetch(`${env.JUDGE0_URL}/submissions?base64_encoded=true&wait=true`, {
      method: "POST", headers, signal: AbortSignal.timeout(isProd ? 30_000 : 500),
      body: JSON.stringify({ language_id: id, source_code: b64(source), stdin: b64(stdin), cpu_time_limit: 2, wall_time_limit: 5, memory_limit: 128000, stack_limit: 64000, max_file_size: 1024, max_processes_and_or_threads: 30, enable_network: false }),
    });
    if (!r.ok) throw new Error(`Judge0 error ${r.status}`);
    const j: any = await r.json();
    const statusId = j.status?.id ?? 0;
    return { status: j.status?.description ?? "Unknown", statusId, executed: statusId === 3, stdout: unb64(j.stdout), stderr: unb64(j.stderr), compileOutput: unb64(j.compile_output), timeMs: Math.round(parseFloat(j.time ?? "0") * 1000), memoryKb: j.memory ?? 0 };
  } catch (e: any) {
    const code = e?.cause?.code ?? e?.code;
    if (!isProd && (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "UND_ERR_CONNECT_TIMEOUT" || e?.name === "TimeoutError" || /fetch failed|timeout/i.test(e?.message ?? ""))) {
      judge0OfflineUntil = Date.now() + 30_000;
      return runLocalDev(language, source, stdin);
    }
    throw e;
  }
}
export const normalize = (s: string) => s.replace(/\r\n/g, "\n").split("\n").map(l => l.trimEnd()).join("\n").trim();
