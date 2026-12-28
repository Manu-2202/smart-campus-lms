import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CheckCircle2, EyeOff, FileText, Upload } from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import { Empty, Modal, Page, fmt, useConfirm, useToast } from "../components/ui";
import { SmartPickerInput } from "../components/DateTimePicker";

const toLocalInput = (d?: string) => {
  if (!d) return "";
  const dt = new Date(d);
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function SubmissionGradeRow({ sub, maxMarks, onGrade }: { sub: any; maxMarks?: number; onGrade: (subId: string, marks: number, feedback: string) => Promise<void> }) {
  const [marks, setMarks] = useState(String(sub.marks ?? ""));
  const [feedback, setFeedback] = useState(String(sub.feedback ?? ""));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMarks(String(sub.marks ?? ""));
    setFeedback(String(sub.feedback ?? ""));
  }, [sub._id, sub.marks, sub.feedback]);

  const effectiveMax = sub.assignmentId?.maxMarks ?? maxMarks ?? 100;

  return (
    <div className="rounded-xl border p-3 text-sm space-y-2 dark:border-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium">
            {sub.studentId?.name ?? "Unknown User"}{" "}
            {sub.studentId?.rollNo && <span className="text-xs text-slate-500">({sub.studentId.rollNo})</span>}
          </div>
          <div className="text-xs text-slate-500">
            {sub.studentId?.email}
            {sub.collegeId?.name && <> · <span className="font-medium text-slate-700 dark:text-slate-300">{sub.collegeId.name} ({sub.collegeId.code})</span></>}
          </div>
          {sub.assignmentId?.title && (
            <div className="text-xs text-brand font-medium mt-0.5">
              Assignment: {sub.assignmentId.title} (Max {effectiveMax} marks)
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-xs ${sub.status === "graded" ? "bg-green-100 text-green-700" : sub.status === "late" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"}`}>
            {sub.status === "graded" ? `${sub.marks ?? 0}/${effectiveMax} Graded` : sub.status}
          </span>
          <span className="text-xs text-slate-500">{fmt(sub.submittedAt)}</span>
        </div>
      </div>
      {sub.content && <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700 dark:bg-slate-800/60 dark:text-slate-300 whitespace-pre-wrap">{sub.content}</p>}
      {sub.fileUrl && (
        <a href={sub.fileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand underline">
          <FileText size={12} /> {sub.fileName || "Download submitted file"}
        </a>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <input className="input w-24 text-xs" type="number" min={0} max={effectiveMax} value={marks} onChange={e => setMarks(e.target.value)} placeholder={`/${effectiveMax}`} />
        <input className="input flex-1 min-w-40 text-xs" value={feedback} onChange={e => setFeedback(e.target.value)} placeholder="Feedback for student" />
        <button
          className="btn text-xs"
          disabled={saving || marks === ""}
          onClick={async () => {
            setSaving(true);
            try { await onGrade(sub._id, Number(marks), feedback); } finally { setSaving(false); }
          }}
        >
          {saving ? "Saving…" : "Save grade"}
        </button>
      </div>
    </div>
  );
}

export default function Assignments() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const [tab, setTab] = useState<"assignments" | "submissions">("assignments");
  const [collegeFilter, setCollegeFilter] = useState("");
  const [studentFilter, setStudentFilter] = useState("");
  const [assignmentFilter, setAssignmentFilter] = useState("");
  const [subSearch, setSubSearch] = useState("");

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const activeCollegeId = sa ? collegeFilter : (me?.collegeId ?? "");

  const { data: items = [] } = useQuery({
    queryKey: ["assignments", activeCollegeId],
    queryFn: () => get("/academics/assignments", activeCollegeId ? { collegeId: activeCollegeId } : undefined),
  });

  const { data: students = [] } = useQuery({
    queryKey: ["assignment-students", activeCollegeId],
    queryFn: () => get("/admin/users", { role: "student", ...(activeCollegeId ? { collegeId: activeCollegeId } : {}), pageSize: 200 }),
    enabled: staff,
  });

  const { data: allSubmissions = [], isFetching: loadingSubs } = useQuery({
    queryKey: ["all-submissions", activeCollegeId, studentFilter, assignmentFilter, subSearch],
    queryFn: () => get("/academics/submissions", {
      ...(activeCollegeId ? { collegeId: activeCollegeId } : {}),
      ...(studentFilter ? { studentId: studentFilter } : {}),
      ...(assignmentFilter ? { assignmentId: assignmentFilter } : {}),
      ...(subSearch.trim() ? { search: subSearch.trim() } : {}),
    }),
    enabled: staff && tab === "submissions",
  });

  const [editing, setEditing] = useState<any>(null);
  const [submitting, setSubmitting] = useState<any>(null);
  const [popup, setPopup] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [uploading, setUploading] = useState(false);

  const uploadFile = async (file: File | undefined, mod: "assignment" | "submission", targetCollegeId: string | undefined, cb: (u: any) => void) => {
    if (!file) return;
    setUploading(true);
    setMsg("");
    try {
      const cq = targetCollegeId ? `&collegeId=${encodeURIComponent(targetCollegeId)}` : "";
      cb(await uploadRaw(`/videos/materials/upload?module=${mod}&filename=${encodeURIComponent(file.name)}${cq}`, file));
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setUploading(false);
    }
  };

  const saveAssignment = async () => {
    setMsg("");
    setSaving(true);
    try {
      const targetCollege = editing.collegeId || activeCollegeId || (sa ? colleges.data?.[0]?._id : me?.collegeId);
      if (!targetCollege) throw new Error("Please select a college");
      const due = new Date(editing.dueDate);
      if (Number.isNaN(due.getTime())) throw new Error("Please select a valid due date & time");
      const body = {
        collegeId: targetCollege,
        title: editing.title.trim(),
        description: editing.description || undefined,
        dueDate: due.toISOString(),
        maxMarks: Number(editing.maxMarks || 100),
        attachmentName: editing.attachmentName || undefined,
        attachmentKey: editing.attachmentKey || undefined,
        published: !!editing.published,
      };
      await (editing._id ? send(`/academics/assignments/${editing._id}`, body, "PATCH") : send("/academics/assignments", body));
      const successText = editing._id
        ? "Assignment updated successfully!"
        : body.published
          ? "Assignment saved & published successfully!"
          : "Assignment saved as draft successfully!";
      setEditing(null);
      setMsg(successText);
      setPopup(successText);
      qc.invalidateQueries({ queryKey: ["assignments"] });
    } catch (e: any) {
      const errMsg = e?.message || "Failed to save assignment";
      if (e?.status === 401 || e?.status === 403) qc.invalidateQueries({ queryKey: ["me"] });
      setMsg(errMsg);
      toast.error("Operation failed", errMsg);
    } finally {
      setSaving(false);
    }
  };

  const togglePublish = async (a: any) => {
    setMsg("");
    try {
      await send(`/academics/assignments/${a._id}`, { published: !a.published }, "PATCH");
      const txt = a.published ? `Unpublished "${a.title}"` : `Published "${a.title}" successfully!`;
      setMsg(txt);
      setPopup(txt);
      qc.invalidateQueries({ queryKey: ["assignments"] });
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  const submitWork = async () => {
    setMsg("");
    setSaving(true);
    try {
      await send(`/academics/assignments/${submitting._id}/submit`, {
        content: submitting.content || undefined,
        fileName: submitting.fileName || undefined,
        fileKey: submitting.fileKey || undefined,
      });
      setSubmitting(null);
      setMsg("Assignment submitted successfully!");
      setPopup("Assignment submitted successfully!");
      qc.invalidateQueries({ queryKey: ["assignments"] });
    } catch (e: any) {
      const errMsg = e?.message || "Failed to submit assignment";
      if (e?.status === 401 || e?.status === 403) qc.invalidateQueries({ queryKey: ["me"] });
      setMsg(errMsg);
      toast.error("Operation failed", errMsg);
    } finally {
      setSaving(false);
    }
  };

  const gradeSubmission = async (subId: string, marks: number, feedback: string) => {
    setMsg("");
    try {
      await send(`/academics/submissions/${subId}/grade`, { marks, feedback }, "PATCH");
      setMsg("Grade saved");
      qc.invalidateQueries({ queryKey: ["all-submissions"] });
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  const openAssignmentSubmissions = (a: any) => {
    if (sa && a.collegeId?._id) setCollegeFilter(a.collegeId._id);
    setAssignmentFilter(a._id);
    setStudentFilter("");
    setTab("submissions");
  };

  const actions = staff ? (
    <div className="flex flex-wrap items-center gap-2">
      {sa && (
        <select
          className="input w-48"
          value={collegeFilter}
          onChange={e => {
            setCollegeFilter(e.target.value);
            setStudentFilter("");
            setAssignmentFilter("");
          }}
        >
          <option value="">All tutors</option>
          {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
        </select>
      )}
      <div className="flex gap-1">
        <button className={tab === "assignments" ? "btn" : "btn-ghost"} onClick={() => setTab("assignments")}>Assignments</button>
        <button className={tab === "submissions" ? "btn" : "btn-ghost"} onClick={() => setTab("submissions")}>User Submissions</button>
      </div>
      {tab === "assignments" && (
        <button
          className="btn"
          onClick={() => {
            setEditing({
              collegeId: activeCollegeId || (sa ? colleges.data?.[0]?._id ?? "" : me?.collegeId ?? ""),
              title: "",
              description: "",
              dueDate: "",
              maxMarks: 100,
              published: true,
            });
          }}
        >
          + New assignment
        </button>
      )}
    </div>
  ) : undefined;

  return (
    <Page title="Assignments" actions={actions}>
      {msg && <div className="rounded-xl bg-slate-100 p-2.5 text-sm dark:bg-slate-800">{msg}</div>}

      {tab === "assignments" || !staff ? (
        !items.length ? <Empty text="No assignments found" /> : (
          <div className="grid gap-4 md:grid-cols-2">
            {items.map((a: any) => (
              <div key={a._id} className="card space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold">{a.title}</h3>
                      {staff && (
                        <span className={`rounded-full px-2 py-0.5 text-xs ${a.published ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                          {a.published ? "Published" : "Draft"}
                        </span>
                      )}
                      {a.collegeId?.name && (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {a.collegeId.name} ({a.collegeId.code})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      Due {fmt(a.dueDate)} · {a.maxMarks} marks{staff ? ` · ${a.submissionsCount ?? 0} submission(s)` : ""}
                    </div>
                  </div>
                  {a.mySubmission && (
                    <span className={`rounded-full px-2 py-0.5 text-xs ${a.mySubmission.status === "graded" ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"}`}>
                      {a.mySubmission.status === "graded" ? `${a.mySubmission.marks}/${a.maxMarks}` : a.mySubmission.status}
                    </span>
                  )}
                </div>
                {a.description && <p className="text-sm text-slate-600 dark:text-slate-300">{a.description}</p>}
                {a.attachmentUrl && (
                  <a href={a.attachmentUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand underline">
                    <FileText size={13} /> {a.attachmentName || "Attachment"}
                  </a>
                )}
                {a.mySubmission?.feedback && <div className="rounded-xl bg-slate-50 p-2 text-xs dark:bg-slate-800">Feedback: {a.mySubmission.feedback}</div>}
                <div className="flex flex-wrap gap-2 pt-1">
                  {!staff && (
                    <button className="btn text-xs" onClick={() => setSubmitting({ ...a, content: a.mySubmission?.content ?? "", fileName: a.mySubmission?.fileName ?? "", fileKey: a.mySubmission?.fileKey ?? "" })}>
                      {a.mySubmission ? "Update submission" : "Submit"}
                    </button>
                  )}
                  {staff && (
                    <>
                      <button className="btn text-xs" onClick={() => openAssignmentSubmissions(a)}>
                        Submissions ({a.submissionsCount ?? 0})
                      </button>
                      <button className="btn-ghost text-xs" onClick={() => togglePublish(a)}>
                        {a.published ? <><EyeOff size={13} /> Unpublish</> : <><CheckCircle2 size={13} /> Publish</>}
                      </button>
                      <button className="btn-ghost text-xs" onClick={() => setEditing({ ...a, collegeId: a.collegeId?._id ?? a.collegeId ?? "", dueDate: toLocalInput(a.dueDate) })}>
                        Edit
                      </button>
                      <button className="btn-ghost text-xs text-red-600" onClick={async () => { const ok = await confirm({ variant: "delete", title: `Delete "${a.title}"?`, confirmLabel: "Delete" }); if (ok) { await send(`/academics/assignments/${a._id}`, {}, "DELETE"); toast.success("Assignment deleted"); qc.invalidateQueries({ queryKey: ["assignments"] }); } }}>
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="space-y-4">
          <div className="card grid gap-2 md:grid-cols-4">
            {sa && (
              <select
                className="input"
                value={collegeFilter}
                onChange={e => {
                  setCollegeFilter(e.target.value);
                  setStudentFilter("");
                  setAssignmentFilter("");
                }}
              >
                <option value="">All colleges</option>
                {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
              </select>
            )}
            <select className="input" value={studentFilter} onChange={e => setStudentFilter(e.target.value)}>
              <option value="">All users{activeCollegeId ? " for selected tutor" : ""}</option>
              {students.map((st: any) => (
                <option key={st._id} value={st._id}>
                  {st.name}{st.rollNo ? ` (${st.rollNo})` : ""} — {st.email}
                </option>
              ))}
            </select>
            <select className="input" value={assignmentFilter} onChange={e => setAssignmentFilter(e.target.value)}>
              <option value="">All assignments</option>
              {items.map((a: any) => <option key={a._id} value={a._id}>{a.title}</option>)}
            </select>
            <input className="input" placeholder="Search user name, roll, email, assignment…" value={subSearch} onChange={e => setSubSearch(e.target.value)} />
          </div>

          <div className="card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">User Submissions ({allSubmissions.length})</h3>
              {(studentFilter || assignmentFilter || subSearch) && (
                <button className="btn-ghost text-xs" onClick={() => { setStudentFilter(""); setAssignmentFilter(""); setSubSearch(""); }}>
                  Clear filters
                </button>
              )}
            </div>
            {loadingSubs ? (
              <p className="text-sm text-slate-500">Loading submissions…</p>
            ) : !allSubmissions.length ? (
              <Empty text="No submissions found for the selected tutor / user filters" />
            ) : (
              <div className="space-y-3">
                {allSubmissions.map((s: any) => (
                  <SubmissionGradeRow key={s._id} sub={s} onGrade={gradeSubmission} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {editing && (
        <Modal title={editing._id ? "Edit assignment" : "New assignment"} onClose={() => setEditing(null)}>
          {sa && !editing._id && (
            <select className="input" value={editing.collegeId ?? ""} onChange={e => setEditing({ ...editing, collegeId: e.target.value })}>
              <option value="">Select tutor</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
            </select>
          )}
          <input className="input" placeholder="Title" value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
          <textarea className="input h-20" placeholder="Instructions" value={editing.description ?? ""} onChange={e => setEditing({ ...editing, description: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <SmartPickerInput type="datetime-local" value={editing.dueDate} onChange={e => setEditing({ ...editing, dueDate: e.target.value })} />
            <input className="input" type="number" placeholder="Max marks" value={editing.maxMarks} onChange={e => setEditing({ ...editing, maxMarks: e.target.value })} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!editing.published} onChange={e => setEditing({ ...editing, published: e.target.checked })} />
            Publish immediately to users
          </label>
          <div className="flex items-center justify-between text-xs">
            <span>{editing.attachmentName ? `Attached: ${editing.attachmentName}` : "Optional PDF/file attachment"}</span>
            <label className="btn-ghost cursor-pointer !py-1 text-xs">
              <Upload size={13} /> {uploading ? "Uploading…" : "Upload file"}
              <input
                type="file"
                className="hidden"
                onChange={e => uploadFile(
                  e.target.files?.[0],
                  "assignment",
                  editing.collegeId || activeCollegeId || (sa ? colleges.data?.[0]?._id : me?.collegeId),
                  u => setEditing((p: any) => ({ ...p, attachmentName: u.name, attachmentKey: u.key }))
                )}
              />
            </label>
          </div>
          <button className="btn" disabled={saving || uploading || !editing.title || !editing.dueDate} onClick={saveAssignment}>
            {saving ? "Saving…" : "Save assignment"}
          </button>
        </Modal>
      )}

      {submitting && (
        <Modal title={`Submit — ${submitting.title}`} onClose={() => setSubmitting(null)}>
          <textarea className="input h-28" placeholder="Write your answer or notes…" value={submitting.content} onChange={e => setSubmitting({ ...submitting, content: e.target.value })} />
          <div className="flex items-center justify-between text-xs">
            <span>{submitting.fileName ? `File: ${submitting.fileName}` : "Attach PDF / document (optional)"}</span>
            <label className="btn-ghost cursor-pointer !py-1 text-xs">
              <Upload size={13} /> {uploading ? "Uploading…" : "Upload file"}
              <input
                type="file"
                className="hidden"
                onChange={e => uploadFile(
                  e.target.files?.[0],
                  "submission",
                  submitting.collegeId?._id ?? submitting.collegeId ?? me?.collegeId,
                  u => setSubmitting((p: any) => ({ ...p, fileName: u.name, fileKey: u.key }))
                )}
              />
            </label>
          </div>
          <button className="btn" disabled={saving || uploading} onClick={submitWork}>
            {saving ? "Submitting…" : "Submit assignment"}
          </button>
        </Modal>
      )}

      {popup && (
        <Modal title="Success" onClose={() => setPopup("")}>
          <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>{popup}</span>
          </div>
          <div className="flex justify-end">
            <button className="btn" onClick={() => setPopup("")}>OK</button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
