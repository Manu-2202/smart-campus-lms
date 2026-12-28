import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Plus, Trash2, Upload } from "lucide-react";
import { send, uploadRaw } from "../lib/api";
import { useAuth } from "../lib/auth";
import { DRIVER } from "./CodeQuestion";

const TYPE_LABELS: { value: string; label: string }[] = [
  { value: "mcq", label: "MCQ (Single Correct)" },
  { value: "multi", label: "Multiple Select (Multi Correct)" },
  { value: "truefalse", label: "True / False" },
  { value: "fill", label: "Fill in the Blank" },
  { value: "short", label: "Short Answer" },
  { value: "descriptive", label: "Descriptive / Long Answer" },
  { value: "programming", label: "Coding / Programming" },
  { value: "image", label: "Image-Based MCQ" },
];

const defaultOptions = () => [
  { id: "o1", text: "", isCorrect: true },
  { id: "o2", text: "", isCorrect: false },
  { id: "o3", text: "", isCorrect: false },
  { id: "o4", text: "", isCorrect: false },
];

const LAST_MARKS_KEY = "sc_last_question_marks";

export const getDefaultQuestionMarks = () => {
  const n = Number(sessionStorage.getItem(LAST_MARKS_KEY));
  return Number.isFinite(n) && n > 0 ? n : 1;
};

export const rememberQuestionMarks = (m: unknown) => {
  const n = Number(m);
  if (Number.isFinite(n) && n > 0) sessionStorage.setItem(LAST_MARKS_KEY, String(n));
};

const blank = () => ({
  type: "mcq",
  text: "",
  marks: getDefaultQuestionMarks(),
  difficulty: "medium",
  topic: "",
  imageKey: "",
  options: defaultOptions(),
  tfAnswer: "True" as "True" | "False",
  answers: [""],
  starterCode: {} as Record<string, string>,
  testCases: [{ input: "", expected: "", hidden: false, weight: 1 }],
});

export function QuestionForm({
  collegeId,
  initial,
  onSaved,
  onCancel,
}: {
  collegeId?: string;
  initial?: any;
  onSaved?: (q: any) => void;
  onCancel?: () => void;
}) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useState<any>(blank);
  const [drvLang, setDrvLang] = useState("python");
  const [msg, setMsg] = useState("");
  const [isErr, setIsErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);

  useEffect(() => {
    if (!initial) { setF(blank()); return; }
    const tfCorrect = initial.options?.find((o: any) => o.isCorrect)?.text === "False" ? "False" : "True";
    setF({
      type: initial.type,
      text: initial.text,
      marks: initial.marks ?? 1,
      difficulty: initial.difficulty ?? "medium",
      topic: initial.topic ?? "",
      imageKey: initial.imageKey ?? "",
      options: initial.options?.length ? initial.options.map((o: any, i: number) => ({ id: o.id || `o${i + 1}`, text: o.text ?? "", isCorrect: !!o.isCorrect })) : defaultOptions(),
      tfAnswer: tfCorrect,
      answers: initial.answers?.length ? initial.answers : [""],
      starterCode: initial.starterCode ?? {},
      testCases: initial.testCases?.length
        ? initial.testCases.map((t: any) => ({ input: t.input ?? "", expected: t.expected ?? "", hidden: !!t.hidden, weight: t.weight ?? 1 }))
        : [{ input: "", expected: "", hidden: false, weight: 1 }],
    });
  }, [initial]);

  const s = (k: string) => (e: any) => setF((p: any) => ({ ...p, [k]: e.target.value }));
  const isMcq = f.type === "mcq" || f.type === "image";
  const isMulti = f.type === "multi";
  const isInput = f.type === "fill" || f.type === "short";

  const setOptText = (i: number, text: string) =>
    setF((p: any) => ({ ...p, options: p.options.map((o: any, idx: number) => idx === i ? { ...o, text } : o) }));

  const setSingleCorrect = (i: number) =>
    setF((p: any) => ({ ...p, options: p.options.map((o: any, idx: number) => ({ ...o, isCorrect: idx === i })) }));

  const toggleMultiCorrect = (i: number) =>
    setF((p: any) => ({ ...p, options: p.options.map((o: any, idx: number) => idx === i ? { ...o, isCorrect: !o.isCorrect } : o) }));

  const setTc = (i: number, patch: any) =>
    setF((p: any) => ({ ...p, testCases: p.testCases.map((t: any, idx: number) => idx === i ? { ...t, ...patch } : t) }));

  const uploadImg = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImg(true); setMsg(""); setIsErr(false);
    try {
      const up = await uploadRaw(`/videos/materials/upload?module=video_material&filename=${encodeURIComponent(file.name)}`, file);
      setF((p: any) => ({ ...p, imageKey: up.url || up.key }));
    } catch (e: any) { setIsErr(true); setMsg(e.message); }
    setUploadingImg(false);
  };

  const build = () => {
    const base: any = {
      collegeId: collegeId || me?.collegeId,
      type: f.type,
      text: f.text,
      marks: Number(f.marks),
      difficulty: f.difficulty,
      topic: f.topic || undefined,
      published: true,
    };
    if (f.type === "image" && f.imageKey?.trim()) base.imageKey = f.imageKey.trim();
    if (isMcq || isMulti) {
      base.options = (f.options ?? [])
        .filter((o: any) => o.text.trim() !== "")
        .map((o: any, i: number) => ({ id: "o" + (i + 1), text: o.text.trim(), isCorrect: !!o.isCorrect }));
    }
    if (f.type === "truefalse") {
      base.options = [
        { id: "t", text: "True", isCorrect: f.tfAnswer === "True" },
        { id: "f", text: "False", isCorrect: f.tfAnswer === "False" },
      ];
    }
    if (isInput) {
      base.answers = (f.answers ?? []).map((x: string) => x.trim()).filter(Boolean);
    }
    if (f.type === "programming") {
      base.testCases = (f.testCases ?? []).filter((t: any) => t.expected !== "").map((t: any) => ({ input: t.input ?? "", expected: t.expected, hidden: !!t.hidden, weight: Number(t.weight || 1) }));
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(f.starterCode ?? {})) if (typeof v === "string" && v.trim()) cleaned[k] = v;
      if (Object.keys(cleaned).length) base.starterCode = cleaned;
    }
    return base;
  };

  const save = async () => {
    setMsg(""); setIsErr(false);
    if (!f.text?.trim()) {
      setIsErr(true);
      setMsg("Please enter the question prompt.");
      return;
    }
    setBusy(true);
    try {
      const saved = initial?._id
        ? await send(`/examinations/questions/${initial._id}`, build(), "PUT")
        : await send("/examinations/questions", build());
      rememberQuestionMarks(saved?.marks ?? f.marks);
      qc.invalidateQueries({ queryKey: ["qbank"] });
      setIsErr(false);
      setMsg(initial?._id ? "Question updated successfully." : "Question added to examination.");
      if (!initial?._id) setF(blank());
      onSaved?.(saved);
    } catch (e: any) {
      setIsErr(true);
      const details = e.details?.formErrors?.join(", ") || (e.details?.fieldErrors ? Object.entries(e.details.fieldErrors).map(([k, v]) => `${k}: ${(v as string[]).join(", ")}`).join(" · ") : "");
      setMsg(details || e.message);
    }
    setBusy(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
        <div>
          <h3 className="text-base font-semibold text-zinc-900 dark:text-white">
            {initial?._id ? "Edit Question" : "Create New Question"}
          </h3>
          <p className="text-sm text-zinc-500">Fill in clear question wording, options or test cases, and mark the correct answer.</p>
        </div>
        {onCancel && <button type="button" className="btn-ghost text-sm" onClick={onCancel}>Cancel</button>}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <label className="mb-1.5 block text-sm font-semibold text-zinc-700 dark:text-zinc-200">Question Type</label>
          <select className="input !py-2.5 !text-sm" value={f.type} onChange={s("type")}>
            {TYPE_LABELS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-semibold text-zinc-700 dark:text-zinc-200">Marks</label>
          <input className="input !py-2.5 !text-sm" type="number" min={0.5} step="any" value={f.marks} onChange={e => { rememberQuestionMarks(e.target.value); s("marks")(e); }} />
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-semibold text-zinc-700 dark:text-zinc-200">Difficulty</label>
          <select className="input !py-2.5 !text-sm" value={f.difficulty} onChange={s("difficulty")}>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-sm font-semibold text-zinc-700 dark:text-zinc-200">Question Prompt *</label>
        <textarea
          className="input h-28 !py-2.5 !text-sm leading-relaxed"
          placeholder="Type the complete question clearly…"
          value={f.text}
          onChange={s("text")}
        />
      </div>

      <div className="space-y-1.5">
        <label className="block text-sm font-semibold text-zinc-700 dark:text-zinc-200">Topic / Section (optional)</label>
        <input className="input !py-2.5 !text-sm" placeholder="e.g. Data Structures, Aptitude, SQL, Operating Systems" value={f.topic} onChange={s("topic")} />
      </div>

      {f.type === "image" && (
        <div className="space-y-2.5 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-zinc-700 dark:text-zinc-200">Question Image</span>
            <label className="btn-ghost text-sm cursor-pointer">
              <Upload size={14} /> {uploadingImg ? "Uploading…" : "Upload Image"}
              <input type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={e => { uploadImg(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
          </div>
          <input className="input !py-2.5 !text-sm" placeholder="Or paste image URL (https://...)" value={f.imageKey} onChange={s("imageKey")} />
        </div>
      )}

      {(isMcq || isMulti) && (
        <div className="space-y-3 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Answer Options</div>
              <div className="text-xs text-zinc-500">{isMcq ? "Select the 1 correct answer below" : "Check all correct answers below"}</div>
            </div>
            <button
              type="button"
              className="btn-ghost text-sm"
              onClick={() => setF((p: any) => ({ ...p, options: [...p.options, { id: `o${p.options.length + 1}`, text: "", isCorrect: false }] }))}
            >
              <Plus size={14} /> Add Option
            </button>
          </div>

          <div className="space-y-2.5">
            {f.options.map((o: any, idx: number) => (
              <div
                key={idx}
                className={`flex items-center gap-3 rounded-xl border px-3 py-2 transition ${
                  o.isCorrect
                    ? "border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/30"
                    : "border-zinc-200 bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-950/40"
                }`}
              >
                <label className="flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type={isMcq ? "radio" : "checkbox"}
                    name="mcq-correct"
                    className="h-4 w-4 accent-emerald-600"
                    checked={!!o.isCorrect}
                    onChange={() => isMcq ? setSingleCorrect(idx) : toggleMultiCorrect(idx)}
                  />
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-white text-xs font-bold text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700">
                    {String.fromCharCode(65 + idx)}
                  </span>
                </label>
                <input
                  className="input flex-1 !py-2 !text-sm"
                  placeholder={`Enter Option ${String.fromCharCode(65 + idx)}…`}
                  value={o.text}
                  onChange={e => setOptText(idx, e.target.value)}
                />
                {o.isCorrect && (
                  <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
                    <CheckCircle2 size={12} /> Correct
                  </span>
                )}
                {f.options.length > 2 && (
                  <button
                    type="button"
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                    onClick={() => setF((p: any) => ({ ...p, options: p.options.filter((_: any, i: number) => i !== idx) }))}
                    title="Remove option"
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {f.type === "truefalse" && (
        <div className="space-y-2.5 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Correct Answer</div>
          <div className="flex gap-3 text-sm font-medium">
            {(["True", "False"] as const).map(val => (
              <label
                key={val}
                className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-4 py-2.5 transition ${
                  f.tfAnswer === val
                    ? "border-emerald-400 bg-emerald-50/70 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                    : "border-zinc-200 dark:border-zinc-700"
                }`}
              >
                <input type="radio" name="tf-correct" className="h-4 w-4 accent-emerald-600" checked={f.tfAnswer === val} onChange={() => setF((p: any) => ({ ...p, tfAnswer: val }))} />
                <span>{val}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {isInput && (
        <div className="space-y-3 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Accepted Answers (case-insensitive)</span>
            <button type="button" className="btn-ghost text-sm" onClick={() => setF((p: any) => ({ ...p, answers: [...p.answers, ""] }))}>
              <Plus size={14} /> Add Alternative
            </button>
          </div>
          {f.answers.map((ans: string, idx: number) => (
            <div key={idx} className="flex items-center gap-2">
              <input className="input flex-1 !py-2.5 !text-sm" placeholder={`Accepted answer ${idx + 1}`} value={ans} onChange={e => setF((p: any) => ({ ...p, answers: p.answers.map((a: string, i: number) => i === idx ? e.target.value : a) }))} />
              {f.answers.length > 1 && (
                <button type="button" className="rounded-lg p-2 text-zinc-400 hover:bg-red-50 hover:text-red-600" onClick={() => setF((p: any) => ({ ...p, answers: p.answers.filter((_: string, i: number) => i !== idx) }))}>
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {f.type === "descriptive" && (
        <p className="rounded-xl border border-zinc-200/80 bg-zinc-50 p-3.5 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
          Candidates will receive a multi-line answer box. Descriptive answers are evaluated by staff in Results.
        </p>
      )}

      {f.type === "programming" && (
        <div className="space-y-3">
          <div className="space-y-2.5 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Driver / Starter Code</span>
              <select className="input w-40 !py-2 !text-sm" value={drvLang} onChange={e => setDrvLang(e.target.value)}>
                {Object.keys(DRIVER).map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <textarea className="input h-32 font-mono !text-sm" value={f.starterCode?.[drvLang] ?? DRIVER[drvLang]} onChange={e => setF((p: any) => ({ ...p, starterCode: { ...(p.starterCode ?? {}), [drvLang]: e.target.value } }))} />
          </div>
          <div className="space-y-3 rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Test Cases (Input &amp; Expected Output)</span>
              <button type="button" className="btn-ghost text-sm" onClick={() => setF((p: any) => ({ ...p, testCases: [...p.testCases, { input: "", expected: "", hidden: true, weight: 1 }] }))}>
                <Plus size={14} /> Add Test Case
              </button>
            </div>
            {f.testCases.map((tc: any, idx: number) => (
              <div key={idx} className="grid grid-cols-2 gap-3 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                <textarea className="input h-20 font-mono !text-sm" placeholder="Input (stdin)" value={tc.input} onChange={e => setTc(idx, { input: e.target.value })} />
                <textarea className="input h-20 font-mono !text-sm" placeholder="Expected output (stdout)" value={tc.expected} onChange={e => setTc(idx, { expected: e.target.value })} />
                <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300">
                  <input type="checkbox" className="h-4 w-4" checked={!!tc.hidden} onChange={e => setTc(idx, { hidden: e.target.checked })} />
                  Hidden test case
                </label>
                {f.testCases.length > 1 && (
                  <button type="button" className="btn-ghost justify-self-end text-sm text-red-600" onClick={() => setF((p: any) => ({ ...p, testCases: p.testCases.filter((_: any, i: number) => i !== idx) }))}>
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        {msg ? (
          <p className={`text-sm font-medium ${isErr ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}`}>{msg}</p>
        ) : <span />}
        <button type="button" className="btn !px-5 !py-2.5 !text-sm" disabled={busy || uploadingImg} onClick={save}>
          {busy ? "Saving Question…" : initial?._id ? "Update Question" : "Save & Add Question"}
        </button>
      </div>
    </div>
  );
}
