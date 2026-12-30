import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Download,
  FileSpreadsheet, FileText, Lock, Plus, Search, ShieldCheck, Trash2, Upload,
} from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isDeptLeader, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, EmptyState, FormInput, Modal, Page,
  PasswordInput, SelectField, StatusBadge, ToggleSwitch, fmt,
  useConfirm, useToast,
} from "../components/ui";
import { StudentAssigner } from "../components/StudentAssigner";
import { QuestionPaperModal } from "../components/QuestionPaperModal";
import { QuestionForm, rememberQuestionMarks } from "../components/QuestionForm";
import { ParsedExcelUser, downloadUserExcelTemplate, parseUsersFromExcel } from "../lib/excelUsers";

const toLocalInput = (d?: string | number | Date) => {
  if (!d) return "";
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return "";
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

const shiftLocalInput = (baseLocal: string, deltaMin: number): string => {
  const dt = new Date(baseLocal);
  if (Number.isNaN(dt.getTime())) return "";
  return toLocalInput(dt.getTime() + deltaMin * 60000);
};

const calcDurationMin = (startStr?: string, endStr?: string): number | null => {
  if (!startStr || !endStr) return null;
  const s = new Date(startStr).getTime();
  const e = new Date(endStr).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return null;
  return Math.max(1, Math.round((e - s) / 60000));
};

function MarksCell({ q, onErr }: { q: any; onErr: (msg: string) => void }) {
  const qc = useQueryClient();
  const [val, setVal] = useState(String(q.marks ?? 1));
  const [saving, setSaving] = useState(false);
  const timerRef = useRef<any>(null);

  useEffect(() => { setVal(String(q.marks ?? 1)); }, [q._id, q.marks]);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commitValue = async (rawVal: string) => {
    clearTimeout(timerRef.current);
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n <= 0) { setVal(String(q.marks ?? 1)); return; }
    if (n === Number(q.marks)) return;
    setSaving(true);
    try {
      await send(`/examinations/questions/${q._id}/marks`, { marks: n }, "PATCH");
      rememberQuestionMarks(n);
      qc.invalidateQueries({ queryKey: ["qbank"] });
      qc.invalidateQueries({ queryKey: ["exams"] });
      qc.invalidateQueries({ queryKey: ["exam-paper"] });
    } catch (e: any) {
      setVal(String(q.marks ?? 1));
      onErr(e?.message || "Cannot update marks");
    } finally {
      setSaving(false);
    }
  };

  return (
    <input
      type="number"
      min={0.01}
      step="any"
      className="input !py-1 !px-2 w-20 text-xs text-center"
      value={val}
      onChange={e => {
        const next = e.target.value;
        setVal(next);
        clearTimeout(timerRef.current);
        const n = Number(next);
        if (Number.isFinite(n) && n > 0 && n !== Number(q.marks)) {
          timerRef.current = setTimeout(() => commitValue(next), 400);
        }
      }}
      onBlur={e => commitValue(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commitValue((e.target as HTMLInputElement).value); } }}
      title={saving ? "Saving…" : "Edit marks for this question"}
    />
  );
}

const WIZARD_STEPS = [
  { id: 1, title: "Basic Info", desc: "Title, schedule & scoring" },
  { id: 2, title: "Questions", desc: "Select, add & order" },
  { id: 3, title: "Security", desc: "Camera, mic & proctoring" },
  { id: 4, title: "Review & Publish", desc: "Assign & go live" },
];

function ExamWizardSection({
  collegeId,
  initialMode,
  onDone,
}: {
  collegeId: string;
  initialMode: "wizard" | "list";
  onDone?: () => void;
}) {
  const { me } = useAuth();
  const sa = isSuperAdmin(me?.role);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const [step4Colleges, setStep4Colleges] = useState<string[]>([]);

  const qs = useQuery({ queryKey: ["qbank", collegeId], queryFn: () => get("/examinations/questions", { collegeId, pageSize: 500 }) });
  const { data: exams = [], isLoading } = useQuery({ queryKey: ["exams", true, collegeId], queryFn: () => get("/examinations", { collegeId, pageSize: 200 }) });
  const prevPapers = useQuery({ queryKey: ["prev-papers", collegeId], queryFn: () => get("/examinations/previous-papers", { collegeId }) });

  const blank = {
    title: "", description: "", startTime: "", endTime: "", durationMin: 60,
    totalMarks: 100, passMarks: 0, negativeMarking: 0, maxAttempts: 1, year: "",
    shuffleQuestions: false, questions: [] as string[], eligibleStudents: [] as string[],
    policy: { requireCamera: true, requireMic: true, tabSwitchTerminateAt: 3 }, published: true, autoPublishResult: false,
  };

  const [view, setView] = useState<"wizard" | "list">(initialMode);
  const [step, setStep] = useState(1);
  const [editId, setEditId] = useState<string | null>(null);
  const [paperId, setPaperId] = useState<string | null>(null);
  const [inlineQ, setInlineQ] = useState(false);
  const [paperMode, setPaperMode] = useState<"new" | "previous">("new");
  const [qTypeFilter, setQTypeFilter] = useState("");
  const [qSearch, setQSearch] = useState("");
  const [newAddedIds, setNewAddedIds] = useState<string[]>([]);
  const [allocating, setAllocating] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractedMeta, setExtractedMeta] = useState<{ fileName: string; fileType: string } | null>(null);
  const [extractedQs, setExtractedQs] = useState<any[]>([]);
  const [extractError, setExtractError] = useState("");
  const [savingBulk, setSavingBulk] = useState(false);
  const qFileRef = useRef<HTMLInputElement>(null);
  const [f, setF] = useState<any>(blank);
  const [saving, setSaving] = useState(false);
  const [step4Error, setStep4Error] = useState("");
  const [timeAnchor, setTimeAnchor] = useState<"start" | "end">("start");

  useEffect(() => { setView(initialMode); }, [initialMode]);

  const bank = qs.data ?? [];
  const bankMap = new Map(bank.map((q: any) => [q._id, q]));
  const selectedQs = (f.questions as string[]).map(id => bankMap.get(id)).filter(Boolean);
  const selectedSet = new Set(f.questions as string[]);
  const newOnlyUnselected = bank.filter((q: any) => !selectedSet.has(q._id) && newAddedIds.includes(q._id));
  const unselectedQs = bank.filter((q: any) => !selectedSet.has(q._id));
  const rawOrdered = paperMode === "previous" ? [...selectedQs, ...unselectedQs] : [...selectedQs, ...newOnlyUnselected];
  const qSearchLower = qSearch.trim().toLowerCase();
  const orderedList = rawOrdered.filter((q: any) => {
    const typeOk = !qTypeFilter || selectedSet.has(q._id) || q.type === qTypeFilter;
    const textOk = !qSearchLower || `${q.text ?? ""} ${q.type ?? ""} ${q.topic ?? ""} ${q.difficulty ?? ""}`.toLowerCase().includes(qSearchLower);
    return typeOk && textOk;
  });
  const totalSelectedMarks = Number(selectedQs.reduce((sum: number, q: any) => sum + Number(q.marks || 0), 0).toFixed(2));
  const targetTotalMarks = Number(f.totalMarks || 0);

  const allocateMarksToQuestions = async (questionIds: string[], totalMarks: number, silent = false) => {
    const unique = [...new Set(questionIds)];
    if (!unique.length || !Number.isFinite(totalMarks) || totalMarks <= 0) return;
    setAllocating(true);
    try {
      const res = await send("/examinations/questions/allocate-marks", { questionIds: unique, totalMarks }, "PATCH");
      const marksById = res?.marksById ?? {};
      qc.setQueryData(["qbank", collegeId], (old: any) =>
        Array.isArray(old) ? old.map((q: any) => (marksById[q._id] != null ? { ...q, marks: marksById[q._id] } : q)) : old,
      );
      qc.invalidateQueries({ queryKey: ["qbank"] });
      qc.invalidateQueries({ queryKey: ["exams"] });
      qc.invalidateQueries({ queryKey: ["exam-paper"] });
      if (!silent) toast.success("Marks allocated", `Distributed ${totalMarks} marks across ${unique.length} question(s).`);
    } catch (e: any) {
      toast.error("Mark allocation failed", e?.message || "Could not allocate marks");
    } finally {
      setAllocating(false);
    }
  };

  const applySelectedQuestions = async (nextIds: string[], customTarget?: number) => {
    const unique = [...new Set(nextIds)];
    setF((p: any) => ({ ...p, questions: unique }));
    const target = customTarget ?? Number(f.totalMarks || 0);
    if (unique.length > 0 && Number.isFinite(target) && target > 0) {
      await allocateMarksToQuestions(unique, target, true);
    }
  };

  const loadEdit = (ex: any) => {
    setEditId(ex._id);
    setPaperMode((ex.questions?.length ?? 0) > 0 ? "previous" : "new");
    setNewAddedIds([]);
    setF({
      title: ex.title, description: ex.description ?? "", startTime: toLocalInput(ex.startTime), endTime: toLocalInput(ex.endTime),
      durationMin: ex.durationMin, totalMarks: ex.totalMarks || 100, passMarks: ex.passMarks ?? 0, negativeMarking: ex.negativeMarking ?? 0,
      maxAttempts: ex.maxAttempts ?? 1, year: ex.year ?? "", shuffleQuestions: !!ex.shuffleQuestions,
      questions: ex.questions ?? [], eligibleStudents: (ex.eligibleStudents ?? []).map((u: any) => typeof u === "string" ? u : u._id),
      policy: { requireCamera: ex.policy?.requireCamera ?? true, requireMic: ex.policy?.requireMic ?? true, tabSwitchTerminateAt: ex.policy?.tabSwitchTerminateAt ?? 3 },
      published: !!ex.published,
      autoPublishResult: !!ex.autoPublishResult,
    });
    setStep(1);
    setView("wizard");
  };

  const resetWizard = () => {
    setEditId(null);
    setF(blank);
    setPaperMode("new");
    setNewAddedIds([]);
    setExtractedQs([]);
    setExtractedMeta(null);
    setExtractError("");
    setStep(1);
  };

  const handleQuestionFileUpload = async (file?: File) => {
    if (!file) return;
    setExtracting(true);
    setExtractError("");
    try {
      const res = await uploadRaw(`/examinations/extract-questions?filename=${encodeURIComponent(file.name)}`, file);
      const list = Array.isArray(res?.questions) ? res.questions : [];
      if (!list.length) {
        setExtractedQs([]);
        setExtractedMeta(null);
        setExtractError(`Invalid document: "${file.name}" does not match valid question format.`);
        toast.error("Invalid document", `No matching questions found in "${file.name}".`);
        return;
      }
      setExtractedMeta({ fileName: res?.fileName || file.name, fileType: res?.fileType || "File" });
      setExtractedQs(list);
      toast.success("Questions extracted", `Found ${list.length} question(s) from ${file.name}. Review and click "Add to Exam".`);
    } catch {
      setExtractedQs([]);
      setExtractedMeta(null);
      setExtractError(`Invalid document: "${file.name}" does not contain valid extractable questions.`);
      toast.error("Invalid document", `Attached file "${file.name}" is not a valid question document.`);
    } finally {
      setExtracting(false);
    }
  };

  const saveExtractedQuestions = async () => {
    const valid = extractedQs.filter(q => String(q.text || "").trim().length > 0);
    if (!valid.length) return;
    setSavingBulk(true);
    try {
      const payload = valid.map((q: any) => {
        const type = q.type || "mcq";
        const item: any = {
          type,
          text: String(q.text).trim(),
          marks: Math.max(0.5, Number(q.marks || 1)),
          difficulty: ["easy", "medium", "hard"].includes(q.difficulty) ? q.difficulty : "medium",
          topic: q.topic || undefined,
          published: true,
        };
        if (["mcq", "multi", "image"].includes(type)) {
          const opts = (q.options ?? []).filter((o: any) => String(o.text || "").trim()).map((o: any, i: number) => ({
            id: o.id || `o${i + 1}`,
            text: String(o.text).trim(),
            isCorrect: !!o.isCorrect,
          }));
          if (opts.length >= 2) {
            if (!opts.some((o: any) => o.isCorrect)) opts[0].isCorrect = true;
            item.options = opts;
          } else {
            item.type = "descriptive";
          }
        } else if (type === "truefalse") {
          const tCorrect = q.options?.find((o: any) => o.isCorrect)?.text !== "False";
          item.options = [
            { id: "t", text: "True", isCorrect: tCorrect },
            { id: "f", text: "False", isCorrect: !tCorrect },
          ];
        } else if (type === "fill" || type === "short") {
          item.answers = (q.answers ?? []).map((a: any) => String(a).trim()).filter(Boolean);
          if (!item.answers.length) item.answers = ["Answer"];
        } else if (type === "programming") {
          item.testCases = (q.testCases ?? []).length
            ? q.testCases
            : [{ input: "", expected: "OK", hidden: false, weight: 1 }];
        }
        return item;
      });
      const res = await send("/examinations/questions/bulk", {
        collegeId: collegeId || me?.collegeId,
        questions: payload,
      });
      const addedIds = (res?.questionIds ?? []) as string[];
      setNewAddedIds(prev => [...new Set([...prev, ...addedIds])]);
      const nextIds = [...new Set([...(f.questions ?? []), ...addedIds])];
      setExtractedQs([]);
      setExtractedMeta(null);
      await qc.invalidateQueries({ queryKey: ["qbank", collegeId] });
      await applySelectedQuestions(nextIds);
      toast.success("Extracted questions added", `${addedIds.length} question(s) added and marks balanced to ${targetTotalMarks}.`);
    } catch (err: any) {
      toast.error("Save failed", err?.details?.formErrors?.[0] || err?.message || "Could not save extracted questions");
    } finally {
      setSavingBulk(false);
    }
  };

  const validateStep1 = () => {
    if (!f.title?.trim() || f.title.trim().length < 2) { toast.warning("Title required", "Enter an examination title (min 2 characters)."); return false; }
    if (!f.startTime || !f.endTime) { toast.warning("Dates required", "Select both Start Time and End Time."); return false; }
    const sDt = new Date(f.startTime), eDt = new Date(f.endTime);
    if (Number.isNaN(sDt.getTime()) || Number.isNaN(eDt.getTime()) || eDt <= sDt) {
      toast.warning("Invalid schedule", "End time must be after Start time.");
      return false;
    }
    if (!Number(f.totalMarks) || Number(f.totalMarks) <= 0) {
      toast.warning("Total Marks required", "Enter a valid positive Total Marks target.");
      return false;
    }
    return true;
  };

  const save = async (publishFlag?: boolean) => {
    setStep4Error("");
    if (!validateStep1()) { setStep(1); return; }
    const computedDuration = calcDurationMin(f.startTime, f.endTime) ?? Number(f.durationMin);
    const finalTotalTarget = f.questions.length > 0 && targetTotalMarks > 0 ? targetTotalMarks : totalSelectedMarks;
    if (f.questions.length > 0 && Number(f.passMarks || 0) > finalTotalTarget) {
      const msg = `Pass marks (${f.passMarks}) cannot exceed total marks (${finalTotalTarget}).`;
      setStep4Error(msg);
      toast.warning("Invalid pass marks", msg);
      return;
    }
    setSaving(true);
    try {
      if (f.questions.length > 0 && targetTotalMarks > 0 && Math.abs(totalSelectedMarks - targetTotalMarks) > 0.01) {
        await allocateMarksToQuestions(f.questions, targetTotalMarks, true);
      }
      const payload = {
        collegeId: collegeId || me?.collegeId,
        title: f.title.trim(),
        description: f.description?.trim() || undefined,
        startTime: new Date(f.startTime).toISOString(),
        endTime: new Date(f.endTime).toISOString(),
        durationMin: computedDuration,
        totalMarks: finalTotalTarget,
        passMarks: Number(f.passMarks || 0),
        negativeMarking: Number(f.negativeMarking || 0),
        maxAttempts: Number(f.maxAttempts || 1),
        year: f.year ? Number(f.year) : undefined,
        shuffleQuestions: !!f.shuffleQuestions,
        questions: f.questions,
        eligibleStudents: f.eligibleStudents,
        policy: { ...f.policy, requireScreen: false },
        published: publishFlag ?? !!f.published,
        autoPublishResult: !!f.autoPublishResult,
      };
      await (editId ? send(`/examinations/${editId}`, payload, "PUT") : send("/examinations", payload));
      toast.success(editId ? "Examination updated" : "Examination saved", `"${payload.title}" is ${(payload.published ? "published" : "saved as draft")}.`);
      resetWizard();
      setView("list");
      qc.invalidateQueries({ queryKey: ["exams"] });
      qc.invalidateQueries({ queryKey: ["prev-papers"] });
      qc.invalidateQueries({ queryKey: ["exam-list"] });
      onDone?.();
    } catch (e: any) {
      const msg = e.details?.fieldErrors ? JSON.stringify(e.details.fieldErrors) : (e?.message || "Could not save examination");
      setStep4Error(msg);
      toast.error("Save failed", msg);
    } finally {
      setSaving(false);
    }
  };

  const togglePub = async (ex: any) => {
    try {
      await send(`/examinations/${ex._id}/publish`, { published: !ex.published }, "PATCH");
      toast.success(ex.published ? "Moved to draft" : "Examination published");
      qc.invalidateQueries({ queryKey: ["exams"] });
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  const del = async (ex: any) => {
    const ok = await confirm({
      variant: "delete",
      title: `Delete "${ex.title}"?`,
      description: "This will archive the examination and remove it from student dashboards.",
      confirmLabel: "Delete Examination",
    });
    if (!ok) return;
    try {
      await send(`/examinations/${ex._id}`, {}, "DELETE");
      toast.success("Examination deleted");
      qc.invalidateQueries({ queryKey: ["exams"] });
      qc.invalidateQueries({ queryKey: ["exam-list"] });
    } catch (e: any) { toast.error("Delete failed", e.message); }
  };

  const moveQ = (id: string, dir: -1 | 1) => {
    setF((p: any) => {
      const arr = [...(p.questions as string[])];
      const idx = arr.indexOf(id);
      const next = idx + dir;
      if (idx < 0 || next < 0 || next >= arr.length) return p;
      [arr[idx], arr[next]] = [arr[next], arr[idx]];
      return { ...p, questions: arr };
    });
  };

  if (view === "list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-sm text-slate-500">{exams.length} examination(s) configured for this tutor</div>
          <button type="button" className="btn text-xs" onClick={() => { resetWizard(); setView("wizard"); }}>
            <Plus size={15} /> Create Examination
          </button>
        </div>
        <DataTable
          rows={exams}
          rowKey={(ex: any) => ex._id}
          loading={isLoading}
          searchPlaceholder="Search examination title…"
          searchValue={(ex: any) => ex.title}
          emptyText="No examinations created yet"
          columns={[
            {
              key: "title",
              label: "Examination",
              sortValue: (ex: any) => ex.title,
              render: (ex: any) => (
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">{ex.title}</div>
                  <div className="text-xs text-slate-500">{fmt(ex.startTime)} → {fmt(ex.endTime)} · {ex.durationMin} min</div>
                </div>
              ),
            },
            {
              key: "questions",
              label: "Paper",
              render: (ex: any) => (
                <div className="text-xs">
                  <div className="font-medium">{ex.questions?.length ?? 0} questions · {ex.totalMarks ?? 0} marks</div>
                  <div className="text-slate-500">{ex.eligibleStudents?.length ? `${ex.eligibleStudents.length} assigned` : "Tutor / Year eligible"}</div>
                </div>
              ),
            },
            {
              key: "security",
              label: "Proctoring",
              render: (ex: any) => (
                <StatusBadge label={ex.policy?.requireCamera ? "Webcam AI Guard" : "Standard"} tone={ex.policy?.requireCamera ? "indigo" : "neutral"} />
              ),
            },
            {
              key: "status",
              label: "Status",
              sortValue: (ex: any) => (ex.published ? 1 : 0),
              render: (ex: any) => {
                const ts = Date.now();
                const sTs = new Date(ex.startTime).getTime();
                const eTs = new Date(ex.endTime).getTime();
                const schedLabel = ts >= eTs ? "Closed" : ts >= sTs ? "Live" : "Upcoming";
                const schedTone = ts >= eTs ? "neutral" : ts >= sTs ? "indigo" : "info";
                return (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusBadge label={ex.published ? "Published" : "Draft"} tone={ex.published ? "success" : "warning"} />
                    {ex.published && <StatusBadge label={schedLabel} tone={schedTone as any} />}
                  </div>
                );
              },
            },
            {
              key: "actions",
              label: "",
              className: "text-right w-12",
              render: (ex: any) => (
                <DropdownMenu
                  actions={[
                    { label: "View Question Paper", onClick: () => setPaperId(ex._id) },
                    { label: "Edit in Wizard", onClick: () => loadEdit(ex) },
                    { label: ex.published ? "Unpublish" : "Publish Now", onClick: () => togglePub(ex) },
                    { label: "Delete", danger: true, onClick: () => del(ex) },
                  ]}
                />
              ),
            },
          ]}
        />
        {paperId && <QuestionPaperModal examId={paperId} onClose={() => setPaperId(null)} />}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{editId ? `Edit Examination: ${f.title}` : "Create Examination Wizard"}</h2>
          <p className="text-xs text-slate-500">Complete the 4 steps below to configure questions, security, and assignment.</p>
        </div>
        <button type="button" className="btn-ghost text-xs" onClick={() => { resetWizard(); setView("list"); }}>
          View Existing Exams
        </button>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {WIZARD_STEPS.map(ws => {
          const active = step === ws.id;
          const completed = step > ws.id;
          return (
            <button
              key={ws.id}
              type="button"
              onClick={() => { if (ws.id === 1 || validateStep1()) setStep(ws.id); }}
              className={`flex items-center gap-3 rounded-2xl border p-3 text-left transition-all ${active
                ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/15 dark:border-indigo-500 dark:bg-indigo-950/40"
                : completed
                  ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/20"
                  : "border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900"
                }`}
            >
              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold ${active ? "bg-indigo-600 text-white" : completed ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}>
                {completed ? <Check size={14} /> : ws.id}
              </span>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">{ws.title}</div>
                <div className="truncate text-[11px] text-slate-500">{ws.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Step Body */}
      <div className="card space-y-5">
        {step === 1 && (
          <div className="space-y-4">
            <FormInput label="Examination Title *" placeholder="e.g. Data Structures & Algorithms Mid-Term" value={f.title} onChange={e => setF((p: any) => ({ ...p, title: e.target.value }))} />
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Description / Candidate Instructions (optional)</label>
              <textarea className="input h-20" placeholder="Syllabus scope, allowed calculators, instructions…" value={f.description} onChange={e => setF((p: any) => ({ ...p, description: e.target.value }))} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <FormInput
                label="Start Time *"
                type="datetime-local"
                value={f.startTime}
                onChange={e => {
                  const nextStart = e.target.value;
                  setTimeAnchor("start");
                  setF((p: any) => {
                    const dur = calcDurationMin(nextStart, p.endTime);
                    if (dur !== null) return { ...p, startTime: nextStart, durationMin: dur };
                    const mins = Number(p.durationMin || 0);
                    return {
                      ...p,
                      startTime: nextStart,
                      endTime: nextStart && mins > 0 ? shiftLocalInput(nextStart, mins) : p.endTime,
                    };
                  });
                }}
              />
              <FormInput
                label="End Time *"
                type="datetime-local"
                value={f.endTime}
                onChange={e => {
                  const nextEnd = e.target.value;
                  setTimeAnchor("end");
                  setF((p: any) => {
                    const dur = calcDurationMin(p.startTime, nextEnd);
                    if (dur !== null) return { ...p, endTime: nextEnd, durationMin: dur };
                    const mins = Number(p.durationMin || 0);
                    return {
                      ...p,
                      endTime: nextEnd,
                      startTime: nextEnd && mins > 0 ? shiftLocalInput(nextEnd, -mins) : p.startTime,
                    };
                  });
                }}
              />
              <div>
                <FormInput
                  label="Total Exam Time (minutes) *"
                  type="number"
                  min={1}
                  value={f.durationMin}
                  onChange={e => {
                    const raw = e.target.value;
                    const mins = Number(raw);
                    setF((p: any) => {
                      if (!Number.isFinite(mins) || mins < 1) return { ...p, durationMin: raw };
                      if ((timeAnchor === "end" || !p.startTime) && p.endTime) {
                        return { ...p, durationMin: mins, startTime: shiftLocalInput(p.endTime, -mins) };
                      }
                      if (p.startTime) {
                        return { ...p, durationMin: mins, endTime: shiftLocalInput(p.startTime, mins) };
                      }
                      return { ...p, durationMin: mins };
                    });
                  }}
                />
                <div className="mt-1 text-[11px] text-zinc-500">Auto-syncs Start Time, End Time &amp; Duration</div>
              </div>
              <FormInput label="Total Marks *" type="number" min={1} value={f.totalMarks} onChange={e => setF((p: any) => ({ ...p, totalMarks: e.target.value }))} />
              <FormInput label="Pass Marks" type="number" min={0} value={f.passMarks} onChange={e => setF((p: any) => ({ ...p, passMarks: e.target.value }))} />
              <FormInput label="Negative Marking (0–1)" type="number" step="0.05" min={0} max={1} value={f.negativeMarking} onChange={e => setF((p: any) => ({ ...p, negativeMarking: e.target.value }))} />
              <FormInput label="Max Attempts" type="number" min={1} value={f.maxAttempts} onChange={e => setF((p: any) => ({ ...p, maxAttempts: e.target.value }))} />
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            {/* Top Clear Controls Row */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 pb-4 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={paperMode === "new" ? "btn text-sm" : "btn-ghost text-sm"} onClick={() => setPaperMode("new")}>New Paper</button>
                <button type="button" className={paperMode === "previous" ? "btn text-sm" : "btn-ghost text-sm"} onClick={() => setPaperMode("previous")}>Previous Paper Bank</button>
                <div className="relative">
                  <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    className="input !w-56 !py-2 !pl-9 !text-sm"
                    placeholder="Search questions…"
                    value={qSearch}
                    onChange={e => setQSearch(e.target.value)}
                  />
                </div>
                <select className="input !w-44 !py-2 !text-sm" value={qTypeFilter} onChange={e => setQTypeFilter(e.target.value)}>
                  <option value="">All Question Types</option>
                  <option value="mcq">MCQ</option>
                  <option value="multi">Multi-Select</option>
                  <option value="programming">Coding</option>
                  <option value="short">Aptitude / Short</option>
                  <option value="truefalse">True / False</option>
                  <option value="descriptive">Descriptive</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold tabular-nums ${
                    targetTotalMarks > 0 && f.questions.length > 0 && Math.abs(totalSelectedMarks - targetTotalMarks) > 0.01
                      ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                      : "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
                  }`}
                >
                  {f.questions.length} Qs · {totalSelectedMarks} / {targetTotalMarks || totalSelectedMarks} Marks
                </span>
                {f.questions.length > 0 && targetTotalMarks > 0 && (
                  <button
                    type="button"
                    disabled={allocating}
                    className="btn-ghost text-sm"
                    onClick={() => allocateMarksToQuestions(f.questions, targetTotalMarks)}
                  >
                    {allocating ? "Allocating…" : `Balance Marks (${targetTotalMarks})`}
                  </button>
                )}
                <button type="button" className="btn text-sm" onClick={() => setInlineQ(v => !v)}>
                  <Plus size={15} /> {inlineQ ? "Hide Question Form" : "Add Question"}
                </button>
              </div>
            </div>

            {/* File Attachment & Question Extractor Panel */}
            <div
              onDragOver={e => { e.preventDefault(); }}
              onDrop={e => { e.preventDefault(); const file = e.dataTransfer.files?.[0]; if (file) void handleQuestionFileUpload(file); }}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-dashed border-zinc-300/90 bg-zinc-50/70 p-4 transition hover:border-indigo-500/70 dark:border-zinc-700 dark:bg-zinc-900/40"
            >
              <div className="flex items-start gap-3">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                  <FileText size={20} />
                </div>
                <div>
                  <div className="text-base font-semibold text-zinc-900 dark:text-white">
                    Upload File to Extract Questions Automatically
                  </div>
                  <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
                    Attach <b>PDF (.pdf)</b>, <b>Word (.docx, .doc)</b>, <b>Excel / CSV (.xlsx, .csv)</b>, <b>Text / Markdown (.txt, .md)</b>, <b>JSON</b>, or any document file.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={qFileRef}
                  type="file"
                  accept=".pdf,.doc,.docx,.txt,.md,.csv,.xlsx,.xls,.json,.rtf,.html,.htm,.xml,*"
                  className="hidden"
                  onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void handleQuestionFileUpload(file);
                  }}
                />
                <button
                  type="button"
                  disabled={extracting}
                  onClick={() => qFileRef.current?.click()}
                  className="btn !px-4 !py-2.5 !text-sm"
                >
                  <Upload size={15} /> {extracting ? "Extracting Questions…" : "Attach File & Extract"}
                </button>
              </div>
            </div>

            {extractError && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/90 px-4 py-3 text-sm font-semibold text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                <div className="flex items-center gap-2">
                  <AlertTriangle size={16} className="shrink-0" />
                  <span>{extractError}</span>
                </div>
                <button type="button" className="text-xs underline" onClick={() => setExtractError("")}>Dismiss</button>
              </div>
            )}

            {/* Extracted Questions Review Panel */}
            {extractedQs.length > 0 && (
              <div className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/30 p-5 dark:border-indigo-900/60 dark:bg-indigo-950/20">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-base font-semibold text-zinc-900 dark:text-white">
                      Extracted {extractedQs.length} Question(s) from "{extractedMeta?.fileName}"
                    </h3>
                    <p className="text-sm text-zinc-600 dark:text-zinc-400">
                      Review or edit any question, verify correct answers, and click Add Extracted Questions.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-ghost text-sm"
                      disabled={savingBulk}
                      onClick={() => { setExtractedQs([]); setExtractedMeta(null); }}
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="btn !px-4 !py-2 !text-sm"
                      disabled={savingBulk}
                      onClick={saveExtractedQuestions}
                    >
                      <CheckCircle2 size={15} /> {savingBulk ? "Adding to Exam…" : `Save & Add ${extractedQs.length} Questions`}
                    </button>
                  </div>
                </div>

                <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                  {extractedQs.map((eq, idx) => (
                    <div key={idx} className="rounded-xl border border-zinc-200/90 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#111114]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white">Q{idx + 1}</span>
                          <select
                            className="input !w-40 !py-1.5 !text-sm"
                            value={eq.type}
                            onChange={e => setExtractedQs(prev => prev.map((x, i) => i === idx ? { ...x, type: e.target.value } : x))}
                          >
                            <option value="mcq">MCQ</option>
                            <option value="multi">Multi-Select</option>
                            <option value="truefalse">True / False</option>
                            <option value="short">Short Answer</option>
                            <option value="fill">Fill Blank</option>
                            <option value="descriptive">Descriptive</option>
                            <option value="programming">Coding</option>
                          </select>
                          <label className="flex items-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-300">
                            <span>Marks:</span>
                            <input
                              type="number"
                              min={0.5}
                              step="any"
                              className="input !w-20 !py-1.5 text-center !text-sm"
                              value={eq.marks ?? 1}
                              onChange={e => setExtractedQs(prev => prev.map((x, i) => i === idx ? { ...x, marks: Number(e.target.value) } : x))}
                            />
                          </label>
                          {eq.needsAnswerReview && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              <AlertTriangle size={12} /> Confirm Answer
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                          onClick={() => setExtractedQs(prev => prev.filter((_, i) => i !== idx))}
                          title="Remove extracted question"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>

                      <textarea
                        className="input !py-2 !text-sm leading-relaxed"
                        rows={2}
                        value={eq.text}
                        onChange={e => setExtractedQs(prev => prev.map((x, i) => i === idx ? { ...x, text: e.target.value } : x))}
                      />

                      {Array.isArray(eq.options) && eq.options.length > 0 && ["mcq", "multi", "truefalse"].includes(eq.type) && (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {eq.options.map((opt: any, oIdx: number) => (
                            <div
                              key={oIdx}
                              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                                opt.isCorrect
                                  ? "border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30"
                                  : "border-zinc-200 dark:border-zinc-800"
                              }`}
                            >
                              <input
                                type={eq.type === "multi" ? "checkbox" : "radio"}
                                name={`ext-ans-${idx}`}
                                className="h-4 w-4 accent-emerald-600 shrink-0"
                                checked={!!opt.isCorrect}
                                onChange={() => {
                                  setExtractedQs(prev => prev.map((x, i) => {
                                    if (i !== idx) return x;
                                    const nextOpts = x.options.map((oo: any, oi: number) =>
                                      x.type === "multi"
                                        ? (oi === oIdx ? { ...oo, isCorrect: !oo.isCorrect } : oo)
                                        : { ...oo, isCorrect: oi === oIdx }
                                    );
                                    return { ...x, options: nextOpts, needsAnswerReview: false };
                                  }));
                                }}
                              />
                              <input
                                className="w-full bg-transparent text-sm outline-none text-zinc-900 dark:text-white"
                                value={opt.text}
                                onChange={e => setExtractedQs(prev => prev.map((x, i) => i === idx ? {
                                  ...x,
                                  options: x.options.map((oo: any, oi: number) => oi === oIdx ? { ...oo, text: e.target.value } : oo),
                                } : x))}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {paperMode === "previous" && (
              <div className="space-y-2">
                {!(prevPapers.data ?? []).filter((ex: any) => ex._id !== editId).length ? (
                  <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
                    {prevPapers.isLoading ? "Loading previous papers…" : "No previous question papers found yet. Switch to \"New Paper\" to create or import questions from files."}
                  </div>
                ) : (
                  <select
                    className="input !py-2.5 !text-sm"
                    defaultValue=""
                    onChange={async e => {
                      const sourceId = e.target.value;
                      e.target.value = "";
                      if (!sourceId) return;
                      try {
                        const res = await send("/examinations/import-questions", { sourceExamId: sourceId, targetCollegeId: collegeId || me?.collegeId });
                        const importedIds = (res?.questionIds ?? []) as string[];
                        const nextIds = [...new Set([...(f.questions ?? []), ...importedIds])];
                        await qc.invalidateQueries({ queryKey: ["qbank", collegeId] });
                        await applySelectedQuestions(nextIds);
                        toast.success("Previous paper imported", `${importedIds.length} question(s) loaded and marks balanced to ${targetTotalMarks}.`);
                      } catch (err: any) {
                        toast.error("Import failed", err?.message || "Could not import previous paper");
                      }
                    }}
                  >
                    <option value="">Select a previous question paper to import ({(prevPapers.data ?? []).filter((ex: any) => ex._id !== editId).length} available)…</option>
                    {(prevPapers.data ?? []).filter((ex: any) => ex._id !== editId).map((ex: any) => (
                      <option key={ex._id} value={ex._id}>
                        {ex.collegeId?.code ? `[${ex.collegeId.code}] ` : ""}{ex.title} ({ex.questions?.length ?? 0} questions · {ex.totalMarks ?? 0} marks)
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {inlineQ && (
              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/30 p-5 dark:border-indigo-900/50 dark:bg-indigo-950/20">
                <QuestionForm
                  collegeId={collegeId}
                  onSaved={async q => {
                    setNewAddedIds(ids => [...new Set([...ids, q._id])]);
                    const nextIds = [...new Set([...(f.questions ?? []), q._id])];
                    setInlineQ(false);
                    await applySelectedQuestions(nextIds);
                    toast.success("Question added & marks balanced", `Total marks allocated across ${nextIds.length} question(s) = ${targetTotalMarks}.`);
                  }}
                  onCancel={() => setInlineQ(false)}
                />
              </div>
            )}

            <div className="max-h-[420px] overflow-auto rounded-xl border border-zinc-200/90 text-sm dark:border-zinc-800">
              {!orderedList.length ? (
                <div className="p-8 text-center text-sm text-zinc-500">
                  {paperMode === "new"
                    ? "Attach a PDF, Word, Excel, or text file above — or click \"Add Question\" to create one manually."
                    : "No questions match your search/filter. Select a previous paper above to import questions."}
                </div>
              ) : (
                <table className="w-full">
                  <thead className="sticky top-0 border-b border-zinc-200/80 bg-zinc-50 text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr><th className="p-3.5 w-12" /><th className="p-3.5 w-28">Order</th><th className="p-3.5">Question Prompt</th><th className="p-3.5 w-28 text-center">Marks</th></tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {orderedList.map((q: any) => {
                      const selIdx = (f.questions as string[]).indexOf(q._id);
                      const selected = selIdx >= 0;
                      return (
                        <tr key={q._id} className={selected ? "bg-indigo-50/40 dark:bg-indigo-950/20" : "hover:bg-zinc-50/60 dark:hover:bg-zinc-900/40"}>
                          <td className="p-3.5 text-center">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-indigo-600"
                              checked={selected}
                              onChange={e => {
                                const nextIds = e.target.checked
                                  ? [...f.questions, q._id]
                                  : f.questions.filter((x: string) => x !== q._id);
                                applySelectedQuestions(nextIds);
                              }}
                            />
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            {selected ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-semibold text-indigo-600">Q{selIdx + 1}</span>
                                <button type="button" className="rounded border px-1.5 py-0.5 text-xs hover:bg-zinc-100 dark:border-zinc-700" disabled={selIdx === 0} onClick={() => moveQ(q._id, -1)}>↑</button>
                                <button type="button" className="rounded border px-1.5 py-0.5 text-xs hover:bg-zinc-100 dark:border-zinc-700" disabled={selIdx === f.questions.length - 1} onClick={() => moveQ(q._id, 1)}>↓</button>
                              </span>
                            ) : <span className="text-zinc-400">—</span>}
                          </td>
                          <td className="p-3.5 leading-relaxed text-zinc-900 dark:text-zinc-100">
                            <span className="mr-2 inline-flex rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-semibold uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">{q.type}</span>
                            <span>{q.text}</span>
                          </td>
                          <td className="p-3.5 text-center"><MarksCell q={q} onErr={m => toast.error("Marks error", m)} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <ToggleSwitch
                label="Webcam AI Proctoring"
                description="Enables live webcam preview, mobile phone AI detection, face missing, and multi-face tracking."
                checked={!!f.policy?.requireCamera}
                onChange={v => setF((p: any) => ({ ...p, policy: { ...p.policy, requireCamera: v } }))}
              />
              <ToggleSwitch
                label="Microphone Permission Monitoring"
                description="Verifies microphone readiness before starting and detects mic revocation during session."
                checked={!!f.policy?.requireMic}
                onChange={v => setF((p: any) => ({ ...p, policy: { ...p.policy, requireMic: v } }))}
              />
              <ToggleSwitch
                label="Shuffle Question Order"
                description="Randomizes question order per candidate attempt."
                checked={!!f.shuffleQuestions}
                onChange={v => setF((p: any) => ({ ...p, shuffleQuestions: v }))}
              />
              <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
                <div>
                  <div className="text-sm font-medium">Tab Switch Auto-Termination Limit</div>
                  <div className="text-xs text-slate-500">Session ends automatically on nth tab/window switch</div>
                </div>
                <input
                  type="number"
                  min={1}
                  max={10}
                  className="input !w-20 text-center"
                  value={f.policy?.tabSwitchTerminateAt ?? 3}
                  onChange={e => setF((p: any) => ({ ...p, policy: { ...p.policy, tabSwitchTerminateAt: Number(e.target.value) } }))}
                />
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-900/50">
              <div className="text-sm font-medium text-slate-900 dark:text-white">Result Visibility After Exam Completion</div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  f.autoPublishResult
                    ? "border-indigo-500 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40"
                    : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
                }`}>
                  <input
                    type="radio"
                    name="resultVisibility"
                    className="mt-0.5 accent-indigo-600"
                    checked={!!f.autoPublishResult}
                    onChange={() => setF((p: any) => ({ ...p, autoPublishResult: true }))}
                  />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">Show Result Immediately to User</div>
                    <div className="mt-0.5 text-slate-500">Score, percentage, and pass/fail display directly once the exam is completed.</div>
                  </div>
                </label>
                <label className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  !f.autoPublishResult
                    ? "border-indigo-500 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40"
                    : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
                }`}>
                  <input
                    type="radio"
                    name="resultVisibility"
                    className="mt-0.5 accent-indigo-600"
                    checked={!f.autoPublishResult}
                    onChange={() => setF((p: any) => ({ ...p, autoPublishResult: false }))}
                  />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">Admin / Super Admin Publishes Result</div>
                    <div className="mt-0.5 text-slate-500">Results stay hidden until manually reviewed and published in Results.</div>
                  </div>
                </label>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-start gap-2.5 rounded-xl border border-red-200/80 bg-red-50/60 p-3 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                <ShieldCheck size={16} className="shrink-0 mt-0.5" />
                <div><b>Always Active — Mobile Phone Policy:</b> First confirmed phone detection triggers 1 warning and immediately terminates the session.</div>
              </div>
              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
                <Lock size={16} className="shrink-0 mt-0.5" />
                <div><b>Strict Privacy — No Screen Recording:</b> Desktop screen sharing and screenshot capture remain permanently disabled.</div>
              </div>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4 text-sm sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/40">
              <div><div className="text-xs text-slate-500">Title</div><div className="font-semibold">{f.title || "-"}</div></div>
              <div><div className="text-xs text-slate-500">Duration &amp; Marks</div><div className="font-semibold">{f.durationMin} min · {f.questions.length} Qs · {totalSelectedMarks} Marks</div></div>
              <div><div className="text-xs text-slate-500">Security &amp; Result</div><div className="font-semibold">{f.policy?.requireCamera ? "Webcam Guard" : "Standard"} · {f.autoPublishResult ? "Direct Result" : "Admin Publish"}</div></div>
            </div>

            {sa && (colleges.data ?? []).length > 0 && (
              <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-200">Tutor / College Scope</span>
                  {step4Colleges.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setStep4Colleges([])}
                      className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      Show all tutors
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {(colleges.data ?? []).map((col: any) => {
                    const cid = String(col._id);
                    const checked = step4Colleges.includes(cid);
                    return (
                      <label
                        key={cid}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          checked
                            ? "border-indigo-400 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-200"
                            : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-indigo-600"
                          checked={checked}
                          onChange={() =>
                            setStep4Colleges(prev => prev.includes(cid) ? prev.filter(x => x !== cid) : [...prev, cid])
                          }
                        />
                        <span>{col.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Universal Student Search ({f.eligibleStudents.length > 0 ? `${f.eligibleStudents.length} selected` : "All eligible students"})
                </label>
                {f.eligibleStudents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setF((p: any) => ({ ...p, eligibleStudents: [] }))}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Reset to all students
                  </button>
                )}
              </div>
              <p className="text-[11px] text-zinc-500">
                Search by student name, email, roll no, or tutor. Leave unselected for tutor eligibility.
              </p>
              <StudentAssigner
                selected={f.eligibleStudents}
                onChange={ids => setF((p: any) => ({ ...p, eligibleStudents: ids }))}
                collegeId={sa ? undefined : collegeId}
                collegeIds={sa && step4Colleges.length > 0 ? step4Colleges : undefined}
                maxHeight="max-h-60"
              />
            </div>

            <ToggleSwitch
              label="Publish Immediately"
              description="Make examination visible to eligible candidates during the scheduled window."
              checked={!!f.published}
              onChange={v => setF((p: any) => ({ ...p, published: v }))}
            />
            {step4Error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                {step4Error}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-4 dark:border-slate-800">
          <button type="button" className="btn-ghost" disabled={step === 1} onClick={() => setStep(s => Math.max(1, s - 1))}>
            <ChevronLeft size={15} /> Previous
          </button>
          <div className="flex gap-2">
            {step < 4 ? (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  if (step === 1) {
                    if (!validateStep1()) return;
                    if (f.questions.length > 0 && targetTotalMarks > 0 && Math.abs(totalSelectedMarks - targetTotalMarks) > 0.01) {
                      await allocateMarksToQuestions(f.questions, targetTotalMarks, true);
                    }
                  }
                  setStep(s => Math.min(4, s + 1));
                }}
              >
                Next Step <ChevronRight size={15} />
              </button>
            ) : (
              <>
                <button type="button" className="btn-ghost" disabled={saving} onClick={() => save(false)}>Save Draft</button>
                <button type="button" className="btn" disabled={saving} onClick={() => save(true)}>
                  {saving ? "Saving…" : editId ? "Update & Publish" : "Publish Examination"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function UserSection({ collegeId }: { collegeId: string }) {
  const { me } = useAuth();
  const sa = isSuperAdmin(me?.role);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const [roleFilter, setRoleFilter] = useState("");
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const blankUser = { name: "", email: "", password: "", role: "student", collegeId: collegeId || "", rollNo: "" };
  const [f, setF] = useState<any>(blankUser);
  const { data: users = [], isLoading } = useQuery({
    queryKey: ["users", roleFilter, collegeId],
    queryFn: () => get("/admin/users", { role: roleFilter, collegeId, pageSize: 200 }),
  });
  const [editing, setEditing] = useState<any>(null);
  const [excelRows, setExcelRows] = useState<ParsedExcelUser[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setF((p: any) => ({ ...p, collegeId: collegeId || p.collegeId })); }, [collegeId]);

  const roles = sa
    ? [
        { value: "student", label: "User" },
        { value: "college_admin", label: "Tutor Admin" },
      ]
    : [{ value: "student", label: "User" }];

  const create = async () => {
    try {
      await send("/admin/users", { ...f, collegeId: f.collegeId || collegeId || me?.collegeId, rollNo: f.rollNo || undefined });
      toast.success("User created", `${f.name} added successfully.`);
      setF({ ...blankUser, collegeId: collegeId || "" });
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["students-list"] });
    } catch (e: any) {
      toast.error("Create failed", e.details?.fieldErrors ? JSON.stringify(e.details.fieldErrors) : e.message);
    }
  };

  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const rows = await parseUsersFromExcel(file, sa);
      setExcelRows(rows);
      if (!rows.length) toast.warning("Empty spreadsheet", "No user rows found.");
      else toast.info("Excel parsed", `Extracted ${rows.length} row(s) from "${file.name}".`);
    } catch (err: any) {
      toast.error("Parse error", err?.message ?? "Invalid Excel file");
    }
  };

  const importValidExcelUsers = async () => {
    const valid = excelRows.filter(r => !r.error);
    if (!valid.length) return;
    setImportBusy(true);
    try {
      const targetCollegeId = f.collegeId || collegeId || me?.collegeId;
      const res = await send("/admin/users/bulk", {
        collegeId: targetCollegeId || undefined,
        users: valid.map(r => ({ name: r.name, email: r.email, password: r.password, role: r.role, rollNo: r.rollNo, collegeCode: r.collegeCode })),
      });
      const failedEmails = new Map<string, string>((res.failed ?? []).map((x: any) => [x.email?.toLowerCase(), x.reason]));
      setExcelRows(prev => prev
        .filter(r => !!r.error || failedEmails.has(r.email.toLowerCase()))
        .map(r => failedEmails.has(r.email.toLowerCase()) ? { ...r, error: failedEmails.get(r.email.toLowerCase()) } : r));
      toast.success("Bulk import complete", `Imported ${res.createdCount} user(s)${res.failedCount ? `; ${res.failedCount} skipped` : ""}.`);
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["students-list"] });
    } catch (err: any) {
      toast.error("Bulk import failed", err?.message);
    } finally {
      setImportBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const body: any = { name: editing.name, email: editing.email, role: editing.role, active: editing.active, rollNo: editing.rollNo || undefined };
    if (editing.password) body.password = editing.password;
    try {
      await send(`/admin/users/${editing._id}`, body, "PATCH");
      toast.success("User updated");
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["students-list"] });
    } catch (e: any) { toast.error("Update failed", e.message); }
  };

  const del = async (u: any) => {
    const ok = await confirm({
      variant: "delete",
      title: `Delete "${u.name}"?`,
      description: `This removes ${u.email} from the platform.`,
      confirmLabel: "Delete User",
    });
    if (!ok) return;
    try {
      await send(`/admin/users/${u._id}`, {}, "DELETE");
      toast.success("User deleted");
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["students-list"] });
    } catch (e: any) { toast.error("Delete failed", e.message); }
  };

  const validExcelCount = excelRows.filter(r => !r.error).length;

  return (
    <div className="space-y-5">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60">
              <FileSpreadsheet size={18} />
            </div>
            <div>
              <h3 className="font-semibold">Bulk Import Users via Excel</h3>
              <p className="text-xs text-slate-500">Upload `.xlsx`, `.xls`, or `.csv` using the template to add users in batches.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost text-xs" onClick={() => downloadUserExcelTemplate(sa)}>
              <Download size={14} /> Excel Template
            </button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleExcelUpload} />
            <button type="button" className="btn text-xs" onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Extract from Excel
            </button>
          </div>
        </div>
        {excelRows.length > 0 && (
          <div className="space-y-2 border-t pt-3 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">Extracted rows ({excelRows.length} total, {validExcelCount} ready)</span>
              <div className="flex gap-2">
                <button type="button" className="btn-ghost text-xs" onClick={() => setExcelRows([])}>Clear</button>
                <button type="button" className="btn text-xs" disabled={!validExcelCount || importBusy} onClick={importValidExcelUsers}>
                  {importBusy ? "Importing…" : `Import Ready Users (${validExcelCount})`}
                </button>
              </div>
            </div>
            <div className="max-h-52 overflow-auto rounded-xl border dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500 dark:bg-slate-950">
                  <tr><th className="p-2">Row</th><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Role</th><th className="p-2">Roll No</th><th className="p-2">Status</th><th className="p-2" /></tr>
                </thead>
                <tbody className="divide-y dark:divide-slate-800">
                  {excelRows.map((r, i) => (
                    <tr key={`${r.rowNum}-${i}`}>
                      <td className="p-2 text-slate-400">{r.rowNum}</td>
                      <td className="p-2 font-medium">{r.name || "-"}</td>
                      <td className="p-2">{r.email || "-"}</td>
                      <td className="p-2">{r.role}</td>
                      <td className="p-2">{r.rollNo || "-"}</td>
                      <td className="p-2">{r.error ? <span className="text-red-600">{r.error}</span> : <span className="text-emerald-600">Ready</span>}</td>
                      <td className="p-2 text-right">
                        <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setF({ name: r.name, email: r.email, password: r.password, role: r.role, collegeId: collegeId || me?.collegeId || "", rollNo: r.rollNo ?? "" })}>
                          Load
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="card space-y-3">
          <h3 className="font-semibold">{sa ? "Add User / Tutor Admin" : "Add User"}</h3>
          <FormInput label="Full Name" placeholder="Full Name" value={f.name ?? ""} onChange={e => setF((p: any) => ({ ...p, name: e.target.value }))} />
          <FormInput label="Email" placeholder="name@campus.edu" value={f.email ?? ""} onChange={e => setF((p: any) => ({ ...p, email: e.target.value }))} />
          <PasswordInput label="Temporary Password" placeholder="Min 10 characters" value={f.password ?? ""} onChange={e => setF((p: any) => ({ ...p, password: e.target.value }))} />
          {sa && (
            <SelectField label="Role" value={f.role} onChange={e => setF((p: any) => ({ ...p, role: e.target.value }))}>
              {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
            </SelectField>
          )}
          {sa && (
            <SelectField label="Tutor" value={f.collegeId} onChange={e => setF((p: any) => ({ ...p, collegeId: e.target.value }))}>
              <option value="">Select tutor</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </SelectField>
          )}
          <FormInput label="Roll Number / ID (optional)" placeholder="e.g. 22CS001" value={f.rollNo ?? ""} onChange={e => setF((p: any) => ({ ...p, rollNo: e.target.value }))} />
          <button className="btn w-full" onClick={create}>Create Account</button>
        </div>

        <div className="lg:col-span-2">
          <DataTable
            rows={users}
            rowKey={(u: any) => u._id}
            loading={isLoading}
            searchPlaceholder="Search users by name, email, or roll…"
            searchValue={(u: any) => `${u.name} ${u.email} ${u.rollNo ?? ""}`}
            emptyText="No users found"
            filters={
              sa ? (
                <select className="input !w-40 !py-1.5 text-xs" value={roleFilter} onChange={e => setRoleFilter(e.target.value)}>
                  <option value="">All roles</option>
                  <option value="student">Users</option>
                  <option value="college_admin">Tutor Admins</option>
                </select>
              ) : undefined
            }
            columns={[
              {
                key: "name",
                label: "User",
                sortValue: (u: any) => u.name,
                render: (u: any) => (
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">{u.name}</div>
                    <div className="text-xs text-slate-500">{u.email}{u.rollNo ? ` · ${u.rollNo}` : ""}</div>
                  </div>
                ),
              },
              {
                key: "role",
                label: "Role",
                sortValue: (u: any) => u.role,
                render: (u: any) => <StatusBadge label={u.role === "student" ? "User" : u.role === "college_admin" ? "Tutor Admin" : u.role.replace("_", " ")} tone={u.role === "college_admin" ? "indigo" : "neutral"} />,
              },
              {
                key: "college",
                label: "College",
                render: (u: any) => <span className="text-xs text-slate-600 dark:text-slate-300">{u.collegeId?.code ?? "-"}</span>,
              },
              {
                key: "status",
                label: "Status",
                render: (u: any) => <StatusBadge label={u.active ? "Active" : "Disabled"} tone={u.active ? "success" : "danger"} />,
              },
              {
                key: "actions",
                label: "",
                className: "text-right w-12",
                render: (u: any) => (
                  <DropdownMenu
                    actions={[
                      { label: "Edit account", onClick: () => setEditing({ ...u, password: "" }) },
                      ...(u._id !== me?._id ? [{ label: "Delete", danger: true, onClick: () => del(u) }] : []),
                    ]}
                  />
                ),
              },
            ]}
          />
        </div>
      </div>

      {editing && (
        <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <FormInput label="Full Name" value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} />
          <FormInput label="Email" value={editing.email} onChange={e => setEditing({ ...editing, email: e.target.value })} />
          <div className="grid grid-cols-2 gap-3">
            {sa && (
              <SelectField label="Role" value={editing.role} onChange={e => setEditing({ ...editing, role: e.target.value })}>
                {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
              </SelectField>
            )}
            <FormInput label="Roll Number" value={editing.rollNo ?? ""} onChange={e => setEditing({ ...editing, rollNo: e.target.value })} />
          </div>
          <ToggleSwitch label="Account Active" checked={!!editing.active} onChange={v => setEditing({ ...editing, active: v })} />
          <PasswordInput label="Reset Password (optional)" placeholder="Leave blank to keep unchanged" value={editing.password} onChange={e => setEditing({ ...editing, password: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn" onClick={saveEdit}>Save Changes</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function Manage() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const sa = isSuperAdmin(me?.role);
  const leader = isDeptLeader(me?.role);
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const [collegeId, setCollegeId] = useState("");

  useEffect(() => { if (sa && colleges.data?.length && !collegeId) setCollegeId(colleges.data[0]._id); }, [sa, colleges.data, collegeId]);
  const activeCol = sa ? collegeId : (me?.collegeId ?? "");

  const tabs = [
    { id: "create", label: "Create Exam" },
    ...(leader ? [{ id: "users", label: "Add Users" }] : []),
  ];
  const requestedTab = sp.get("tab");
  const initialView = sp.get("view") === "list" ? "list" : "wizard";
  const tab = tabs.some(t => t.id === requestedTab) ? requestedTab! : "create";
  const setTab = (next: string) => setSp({ tab: next });

  return (
    <Page
      title="Create Examination & Add Users"
      subtitle={sa ? "Build proctored examinations step-by-step and add users or tutor admins" : "Build proctored examinations step-by-step and add users"}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {sa && (
            <select className="input !w-48 text-xs" value={collegeId} onChange={e => setCollegeId(e.target.value)}>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200/80 bg-white p-1 dark:border-zinc-800 dark:bg-[#111114]">
            {tabs.map(t => (
              <button key={t.id} className={tab === t.id ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !shadow-none !py-1.5 !px-3 text-xs"} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
      }
    >
      {tab === "create" && <ExamWizardSection collegeId={activeCol} initialMode={initialView} onDone={() => setTab("create")} />}
      {tab === "users" && leader && <UserSection collegeId={activeCol} />}
    </Page>
  );
}
