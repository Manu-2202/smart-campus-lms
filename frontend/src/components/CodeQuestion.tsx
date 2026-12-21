import Editor, { OnMount } from "@monaco-editor/react";
import { useState } from "react";
import { send } from "../lib/api";

// Driver boilerplate templates ONLY — never include problem solutions here.
export const DRIVER: Record<string, string> = {
  python: "import sys\n\ndef solve(data: str) -> None:\n    # Write your solution here\n    pass\n\nif __name__ == \"__main__\":\n    solve(sys.stdin.read())\n",
  javascript: "const fs = require(\"fs\");\n\nfunction solve(input) {\n  // Write your solution here\n}\n\nsolve(fs.readFileSync(0, \"utf8\"));\n",
  java: "import java.util.*;\n\npublic class Main {\n    static void solve(Scanner sc) {\n        // Write your solution here\n    }\n\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        solve(sc);\n    }\n}\n",
  c: "#include <stdio.h>\n\nvoid solve(void) {\n    // Write your solution here\n}\n\nint main(void) {\n    solve();\n    return 0;\n}\n",
  cpp: "#include <iostream>\nusing namespace std;\n\nvoid solve() {\n    // Write your solution here\n}\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    solve();\n    return 0;\n}\n",
  php: "<?php\nfunction solve(string $input): void {\n    // Write your solution here\n}\n\nsolve(stream_get_contents(STDIN));\n",
  csharp: "using System;\n\nclass Program {\n    static void Solve(string input) {\n        // Write your solution here\n    }\n\n    static void Main() {\n        Solve(Console.In.ReadToEnd());\n    }\n}\n",
};
const MONACO: Record<string, string> = { csharp: "csharp", cpp: "cpp", c: "c", java: "java", python: "python", javascript: "javascript", php: "php" };
const BLOCKED_INPUT_TYPES = new Set(["insertFromPaste", "insertFromPasteAsQuotation", "insertFromDrop", "deleteByCut"]);

export default function CodeQuestion({ attemptId, q, value, onChange, dark }: { attemptId: string; q: any; value: any; onChange: (v: any) => void; dark: boolean }) {
  const lang = value?.language ?? "python";
  const driverOf = (l: string) => (q.starterCode?.[l]?.trim() ? q.starterCode[l] : DRIVER[l]);
  const src = value?.source ?? driverOf(lang);
  const samples = (q.samples ?? []) as { input?: string; expected?: string }[];
  const totalCases = q.totalTestCases ?? samples.length;
  const hiddenCount = Math.max(0, totalCases - samples.length);
  const [stdin, setStdin] = useState(samples[0]?.input ?? "");
  const [out, setOut] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState<any>(null);

  const set = (p: any) => onChange({ language: lang, source: src, ...value, ...p });

  const blockClipboard = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const blockBeforeInput = (e: any) => {
    const inputType = e?.nativeEvent?.inputType ?? e?.inputType;
    if (BLOCKED_INPUT_TYPES.has(inputType)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const handleEditorMount: OnMount = (editor, monaco) => {
    const noop = () => {};
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyC, noop);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyV, noop);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyX, noop);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Insert, noop);
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Insert, noop);
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Delete, noop);
    editor.onKeyDown((e) => {
      const code = e.code;
      const isClipboardCombo =
        ((e.ctrlKey || e.metaKey) && (code === "KeyC" || code === "KeyV" || code === "KeyX" || code === "Insert")) ||
        (e.shiftKey && (code === "Insert" || code === "Delete"));
      if (isClipboardCombo) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  };

  const run = async (customStdin = stdin) => {
    if (!src.trim()) {
      setOut({ status: "Validation Error", statusId: 0, executed: false, stderr: "Write code before running.", timeMs: 0 });
      return;
    }
    setBusy(true);
    setOut(null);
    try {
      const res = await send("/compiler/run", { language: lang, source: src, stdin: customStdin });
      setOut(res);
    } catch (e: any) {
      setOut({ status: "Execution Failed", statusId: 0, executed: false, stderr: e?.message || "Compiler request failed", timeMs: 0 });
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!src.trim()) {
      setSub({ error: "Not Executed: Write code before submitting." });
      return;
    }
    setBusy(true);
    setSub(null);
    set({ language: lang, source: src });
    try {
      setSub(await send("/compiler/submit", { attemptId, questionId: q.id, language: lang, source: src }));
    } catch (e: any) {
      setSub({ error: e?.message || "Code submission failed" });
    } finally {
      setBusy(false);
    }
  };

  const isExecuted = !!(out && (out.executed || out.statusId === 3));
  const errText = out ? (out.compileOutput || out.stderr || "") : "";

  return (
    <div
      className="min-w-0 space-y-3"
      onCopy={blockClipboard}
      onCut={blockClipboard}
      onPaste={blockClipboard}
      onDrop={blockClipboard}
      onDragStart={blockClipboard}
      onBeforeInput={blockBeforeInput}
      onContextMenu={e => e.preventDefault()}
    >
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-40" value={lang} onChange={e => set({ language: e.target.value, source: driverOf(e.target.value) })}>
          {Object.keys(MONACO).map(l => <option key={l} value={l}>{l}</option>)}
        </select>
        <button type="button" className="btn-ghost" onClick={() => set({ source: driverOf(lang) })} disabled={busy}>Reset driver</button>
        <button type="button" className="btn-ghost" onClick={() => run()} disabled={busy}>{busy ? "Running…" : "Run"}</button>
        <button type="button" className="btn" onClick={submit} disabled={busy}>{busy ? "Running…" : "Submit code"}</button>
        {busy && <span className="text-xs text-brand font-medium">Executing code…</span>}
      </div>

      <div className="w-full min-w-0 overflow-hidden rounded-xl border dark:border-slate-800">
        <Editor
          height="240px"
          language={MONACO[lang]}
          value={src}
          theme={dark ? "vs-dark" : "light"}
          onMount={handleEditorMount}
          onChange={v => set({ source: v ?? "" })}
          options={{ minimap: { enabled: false }, fontSize: 14, automaticLayout: true, formatOnPaste: false, contextmenu: false, dragAndDrop: false }}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
            <span>Input (stdin)</span>
            {samples.length > 0 && <button type="button" className="text-brand underline" onClick={() => setStdin(samples[0].input ?? "")}>Load sample #1</button>}
          </div>
          <textarea
            className="input h-24 font-mono"
            placeholder="Enter custom program input here…"
            value={stdin}
            onChange={e => setStdin(e.target.value)}
            onCopy={blockClipboard}
            onCut={blockClipboard}
            onPaste={blockClipboard}
            onBeforeInput={blockBeforeInput}
            onContextMenu={e => e.preventDefault()}
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
            <span>Output</span>
            {busy ? (
              <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700">Executing…</span>
            ) : out ? (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${isExecuted ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                {isExecuted ? "Executed" : "Not Executed"} · {out.status ?? "Unknown"} · {out.timeMs ?? 0}ms
              </span>
            ) : null}
          </div>
          <pre className="h-24 overflow-auto rounded-xl bg-slate-900 p-2 text-xs">
            {busy ? (
              <span className="text-blue-300">Running your code…</span>
            ) : !out ? (
              <span className="text-slate-400">Click "Run" to execute your code.</span>
            ) : (
              <>
                {out.stdout && <span className="text-green-300">{out.stdout}</span>}
                {errText && <span className="text-red-400">{out.stdout ? `\n${errText}` : errText}</span>}
                {!out.stdout && !errText && <span className="text-slate-400">(executed with no output)</span>}
              </>
            )}
          </pre>
        </div>
      </div>

      <div className="rounded-xl border p-3 text-xs space-y-2 dark:border-slate-800">
        <div className="flex items-center justify-between font-medium text-slate-600 dark:text-slate-300">
          <span>Test cases ({samples.length} sample{hiddenCount > 0 ? `, ${hiddenCount} hidden` : ""})</span>
        </div>
        {!samples.length ? <div className="text-slate-500">{hiddenCount > 0 ? `${hiddenCount} hidden test case(s) will be checked on Submit code.` : "No test cases attached."}</div> : (
          <div className="grid gap-2 md:grid-cols-2">
            {samples.map((s, idx) => (
              <div key={idx} className="rounded-lg bg-slate-50 p-2 space-y-1 dark:bg-slate-900/60">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Sample #{idx + 1}</span>
                  <span className="space-x-2">
                    <button type="button" className="text-brand underline" onClick={() => setStdin(s.input ?? "")}>Load</button>
                    <button type="button" className="text-brand underline" disabled={busy} onClick={() => { setStdin(s.input ?? ""); run(s.input ?? ""); }}>Run</button>
                  </span>
                </div>
                <div className="font-mono text-[11px]">Input: <span className="text-slate-700 dark:text-slate-200">{JSON.stringify(s.input ?? "")}</span></div>
                <div className="font-mono text-[11px]">Expected: <span className="text-slate-700 dark:text-slate-200">{JSON.stringify(s.expected ?? "")}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>

      {sub && (sub.error ? <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{sub.error}</div> : (
        <div className="rounded-xl border p-3 text-sm space-y-2 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-medium ${sub.status === "Accepted" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                {sub.status}
              </span>
              {sub.passed}/{sub.total} test case(s) passed ({sub.scorePercent}%) · {sub.timeMs}ms
            </div>
          </div>
          <div className="space-y-1.5">
            {sub.results.map((r: any) => (
              <div key={r.index} className={`rounded-lg px-2.5 py-1.5 text-xs ${r.passed ? "bg-green-50 text-green-800 dark:bg-green-950/50 dark:text-green-300" : "bg-red-50 text-red-800 dark:bg-red-950/50 dark:text-red-300"}`}>
                <div className="flex items-center justify-between font-medium">
                  <span>{r.hidden ? "Hidden" : "Sample"} #{r.index}: {r.passed ? "Passed" : r.status}</span>
                  <span>{r.timeMs}ms</span>
                </div>
                {!r.hidden && !r.passed && (
                  <div className="mt-1 font-mono text-[11px]">
                    Expected {JSON.stringify(r.expected)} · Got {JSON.stringify(r.actual)}{r.error ? ` · ${r.error}` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
