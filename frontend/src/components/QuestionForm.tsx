import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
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
    setUploadingImg(true); setMsg("");
    try {
      const up = await uploadRaw(`/videos/materials/upload?module=video_material&filename=${encodeURIComponent(file.name)}`, file);
      setF((p: any) => ({ ...p, imageKey: up.url || up.key }));
    } catch (e: any) { setMsg(e.message); }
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
    setMsg("");
    if (!f.text?.trim()) {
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
      setMsg(initial?._id ? "Question updated" : "Question added");
      if (!initial?._id) setF(blank());
      onSaved?.(saved);
    } catch (e: any) {
      const details = e.details?.formErrors?.join(", ") || (e.details?.fieldErrors ? Object.entries(e.details.fieldErrors).map(([k, v]) => `${k}: ${(v as string[]).join(", ")}`).join(" · ") : "");
      setMsg(details || e.message);
    }
    setBusy(false);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{initial?._id ? "Edit question" : "Add question"}</h3>
        {onCancel && <button type="button" className="btn-ghost text-xs" onClick={onCancel}>Cancel</button>}
      </div>

      <div className="space-y-1">
        <label className="text-xs font-medium text-slate-500">Question type</label>
        <select className="input" value={f.type} onChange={s("type")}>
          {TYPE_LABELS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>

      <div className="space-y-1">
        <label className="text-xs font-medium text-slate-500">Question prompt</label>
        <textarea className="input h-20" placeholder="Enter the question text…" value={f.text} onChange={s("text")} />
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[11px] text-slate-500">Marks</label>
          <input className="input" type="number" min={1} value={f.marks} onChange={e => { rememberQuestionMarks(e.target.value); s("marks")(e); }} />
        </div>
        <div>
          <label className="text-[11px] text-slate-500">Difficulty</label>
          <select className="input" value={f.difficulty} onChange={s("difficulty")}><option>medium</option><option>easy</option><option>hard</option></select>
        </div>
        <div>
          <label className="text-[11px] text-slate-500">Topic (optional)</label>
          <input className="input" placeholder="Topic" value={f.topic} onChange={s("topic")} />
        </div>
      </div>

      {f.type === "image" && (
        <div className="space-y-2 rounded-xl border p-2.5 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Question image</span>
            <label className="btn-ghost !py-1 text-xs cursor-pointer">
              <Upload size={12} /> {uploadingImg ? "Uploading…" : "Upload image"}
              <input type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={e => { uploadImg(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
          </div>
          <input className="input text-xs" placeholder="Or paste image URL (https://...)" value={f.imageKey} onChange={s("imageKey")} />
        </div>
      )}

      {(isMcq || isMulti) && (
        <div className="space-y-2 rounded-xl border p-2.5 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Options ({isMcq ? "select the 1 correct option" : "check all correct options"})</span>
            <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setF((p: any) => ({ ...p, options: [...p.options, { id: `o${p.options.length + 1}`, text: "", isCorrect: false }] }))}>+ Add option</button>
          </div>
          {f.options.map((o: any, idx: number) => (
            <div key={idx} className="flex items-center gap-2">
              <input
                type={isMcq ? "radio" : "checkbox"}
                name="mcq-correct"
                checked={!!o.isCorrect}
                onChange={() => isMcq ? setSingleCorrect(idx) : toggleMultiCorrect(idx)}
                title="Mark as correct answer"
              />
              <input className="input flex-1" placeholder={`Option ${idx + 1}`} value={o.text} onChange={e => setOptText(idx, e.target.value)} />
              {f.options.length > 2 && (
                <button type="button" className="btn-ghost !px-2 !py-1 text-xs text-red-600" onClick={() => setF((p: any) => ({ ...p, options: p.options.filter((_: any, i: number) => i !== idx) }))}>×</button>
              )}
            </div>
          ))}
        </div>
      )}

      {f.type === "truefalse" && (
        <div className="space-y-1.5 rounded-xl border p-2.5 dark:border-slate-800">
          <div className="text-xs font-medium text-slate-500">Correct answer</div>
          <div className="flex gap-4 text-sm">
            {(["True", "False"] as const).map(val => (
              <label key={val} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 dark:border-slate-700">
                <input type="radio" name="tf-correct" checked={f.tfAnswer === val} onChange={() => setF((p: any) => ({ ...p, tfAnswer: val }))} />
                <span>{val}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {isInput && (
        <div className="space-y-2 rounded-xl border p-2.5 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Accepted answers (case-insensitive)</span>
            <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setF((p: any) => ({ ...p, answers: [...p.answers, ""] }))}>+ Add alternative</button>
          </div>
          {f.answers.map((ans: string, idx: number) => (
            <div key={idx} className="flex items-center gap-2">
              <input className="input flex-1" placeholder={`Accepted answer ${idx + 1}`} value={ans} onChange={e => setF((p: any) => ({ ...p, answers: p.answers.map((a: string, i: number) => i === idx ? e.target.value : a) }))} />
              {f.answers.length > 1 && (
                <button type="button" className="btn-ghost !px-2 !py-1 text-xs text-red-600" onClick={() => setF((p: any) => ({ ...p, answers: p.answers.filter((_: string, i: number) => i !== idx) }))}>×</button>
              )}
            </div>
          ))}
        </div>
      )}

      {f.type === "descriptive" && (
        <p className="rounded-xl bg-slate-50 p-2.5 text-xs text-slate-500 dark:bg-slate-800/60">
          Students will get a multi-line answer box. Descriptive answers are marked as pending review and evaluated by staff in Results.
        </p>
      )}

      {f.type === "programming" && (
        <div className="space-y-2">
          <div className="space-y-2 rounded-xl border p-2.5 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Driver / starter code (no solution)</span>
              <select className="input w-32 !py-1 text-xs" value={drvLang} onChange={e => setDrvLang(e.target.value)}>
                {Object.keys(DRIVER).map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <textarea className="input h-28 font-mono text-xs" value={f.starterCode?.[drvLang] ?? DRIVER[drvLang]} onChange={e => setF((p: any) => ({ ...p, starterCode: { ...(p.starterCode ?? {}), [drvLang]: e.target.value } }))} />
          </div>
          <div className="space-y-2 rounded-xl border p-2.5 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Test cases (input & expected output)</span>
              <button type="button" className="btn-ghost text-xs" onClick={() => setF((p: any) => ({ ...p, testCases: [...p.testCases, { input: "", expected: "", hidden: true, weight: 1 }] }))}>+ Add test case</button>
            </div>
            {f.testCases.map((tc: any, idx: number) => (
              <div key={idx} className="grid grid-cols-2 gap-2 border-t pt-2 dark:border-slate-800">
                <textarea className="input h-16 font-mono text-xs" placeholder="Input (stdin)" value={tc.input} onChange={e => setTc(idx, { input: e.target.value })} />
                <textarea className="input h-16 font-mono text-xs" placeholder="Expected output (stdout)" value={tc.expected} onChange={e => setTc(idx, { expected: e.target.value })} />
                <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={!!tc.hidden} onChange={e => setTc(idx, { hidden: e.target.checked })} /> Hidden test case</label>
                {f.testCases.length > 1 && <button type="button" className="btn-ghost justify-self-end text-xs text-red-600" onClick={() => setF((p: any) => ({ ...p, testCases: p.testCases.filter((_: any, i: number) => i !== idx) }))}>Remove</button>}
              </div>
            ))}
          </div>
        </div>
      )}

      <button type="button" className="btn" disabled={busy || uploadingImg} onClick={save}>
        {busy ? "Saving…" : initial?._id ? "Update question" : "Save question"}
      </button>
      {msg && <p className="text-sm">{msg}</p>}
    </div>
  );
}
