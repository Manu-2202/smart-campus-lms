import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Trophy } from "lucide-react";
import { get, send } from "../lib/api";
import { useAuth, isStaff, isDeptLeader, isSuperAdmin } from "../lib/auth";
import { DataTable, DropdownMenu, Empty, ErrorBox, Modal, Page, Skeleton, Stat, StatusBadge, useConfirm, useToast } from "../components/ui";

const Box = ({ title, children }: { title: string; children: any }) => <div className="card"><h3 className="mb-3 text-sm font-semibold">{title}</h3><div style={{ height: 240 }}>{children}</div></div>;
const grid = <CartesianGrid strokeDasharray="3 3" opacity={0.25} />;

function StudentView() {
  const { data, isLoading, error } = useQuery({ queryKey: ["my-analytics"], queryFn: () => get("/results/me/analytics") });
  if (isLoading) return <Skeleton h="h-64" />; if (error) return <ErrorBox e={error} />;
  if (!data.exams.length) return <Empty text="No published results yet" />;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Average" value={`${data.average}%`} /><Stat label="Passed / Failed" value={`${data.passed} / ${data.failed}`} />
        <Stat label="Strongest" value={data.strongest?.name ?? "-"} hint={data.strongest ? `${data.strongest.avg}%` : ""} />
        <Stat label="Improvement" value={`${data.improvement >= 0 ? "+" : ""}${data.improvement}%`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Box title="Score progression vs class average"><ResponsiveContainer><LineChart data={data.exams}>{grid}<XAxis dataKey="exam" fontSize={11} /><YAxis domain={[0, 100]} fontSize={11} /><Tooltip /><Legend /><Line dataKey="percent" stroke="#4F46E5" name="You" strokeWidth={2} /><Line dataKey="classAvg" stroke="#94a3b8" name="Class avg" strokeDasharray="4 4" /></LineChart></ResponsiveContainer></Box>
        <Box title="Subject mastery"><ResponsiveContainer><RadarChart data={data.subjects}><PolarGrid /><PolarAngleAxis dataKey="name" fontSize={11} /><PolarRadiusAxis domain={[0, 100]} fontSize={11} /><Radar dataKey="avg" stroke="#4F46E5" fill="#4F46E5" fillOpacity={0.28} /><Tooltip /></RadarChart></ResponsiveContainer></Box>
      </div>
      <DataTable
        rows={data.exams}
        rowKey={(e: any) => e.resultId}
        searchPlaceholder="Search exam…"
        searchValue={(e: any) => e.exam}
        columns={[
          { key: "exam", label: "Examination", sortValue: (e: any) => e.exam, render: (e: any) => <span className="font-medium">{e.exam}</span> },
          { key: "score", label: "Score", render: (e: any) => <span className="tabular-nums">{e.score}/{e.maxScore}</span> },
          { key: "percent", label: "%", sortValue: (e: any) => e.percent, render: (e: any) => <span className="tabular-nums font-medium">{e.percent}%</span> },
          { key: "grade", label: "Grade", render: (e: any) => e.grade },
          { key: "rank", label: "Rank", render: (e: any) => `#${e.rank}` },
          { key: "status", label: "Status", render: (e: any) => <StatusBadge label={e.passed ? "Pass" : "Fail"} tone={e.passed ? "success" : "danger"} /> },
          { key: "pdf", label: "", className: "text-right", render: (e: any) => <a className="btn-ghost !py-1 text-xs" href={`/api/results/${e.resultId}/report.pdf`}><Download size={13} /> PDF</a> },
        ]}
      />
    </div>
  );
}

function StaffView({ admin }: { admin: boolean }) {
  const { me } = useAuth();
  const sa = isSuperAdmin(me?.role);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const [f, setF] = useState<any>({ includeDraft: "true" });
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const exams = useQuery({ queryKey: ["exam-list", f.collegeId], queryFn: () => get("/examinations", { ...(f.collegeId ? { collegeId: f.collegeId } : {}), pageSize: 100 }) });
  const students = useQuery({ queryKey: ["students-list", f.collegeId], queryFn: () => get("/admin/users", { role: "student", ...(f.collegeId ? { collegeId: f.collegeId } : {}), pageSize: 100 }), enabled: admin });
  const { data, isLoading, error } = useQuery({ queryKey: ["analytics", f], queryFn: () => get("/results/analytics", f) });
  const allResults = useQuery({
    queryKey: ["all-results", f.collegeId ?? "all", f.exam ?? "all"],
    queryFn: () => get("/results", { ...(f.collegeId ? { collegeId: f.collegeId } : {}), ...(f.exam ? { exam: f.exam } : {}) }),
  });
  const examResults = useQuery({ queryKey: ["exam-results", f.exam], queryFn: () => get(`/results/exam/${f.exam}`), enabled: !!f.exam });
  const [msg, setMsg] = useState("");
  const [editing, setEditing] = useState<any>(null);
  const [editError, setEditError] = useState("");
  const [creating, setCreating] = useState<any>(null);
  const [createError, setCreateError] = useState("");
  const selectedCreateExam = (exams.data ?? []).find((ex: any) => ex._id === creating?.examId);
  const createCollegeId = sa ? undefined : (selectedCreateExam?.collegeId ?? f.collegeId);
  const createStudents = useQuery({
    queryKey: ["publish-modal-students", createCollegeId ?? "all"],
    queryFn: () => get("/admin/users", { role: "student", ...(createCollegeId ? { collegeId: createCollegeId } : {}), pageSize: 300 }),
    enabled: !!creating,
  });
  const modalStudents = createStudents.data ?? students.data ?? [];
  const lookup = useQuery({
    queryKey: ["result-lookup", creating?.examId, creating?.studentId],
    queryFn: () => get("/results/lookup", { examId: creating.examId, studentId: creating.studentId }),
    enabled: !!(creating?.examId && creating?.studentId),
  });

  useEffect(() => {
    if (!creating) return;
    if (modalStudents.length && !modalStudents.some((st: any) => st._id === creating.studentId)) {
      setCreating((p: any) => p ? { ...p, studentId: modalStudents[0]._id } : p);
    }
  }, [creating?.examId, modalStudents]);

  useEffect(() => {
    if (!creating || !lookup.data || lookup.data.wrongCollege) return;
    setCreating((p: any) => p ? { ...p, score: lookup.data.score ?? 0, maxScore: lookup.data.maxScore ?? 100 } : p);
  }, [Boolean(creating), creating?.examId, creating?.studentId, lookup.data]);

  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v || undefined }));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["analytics"] });
    qc.invalidateQueries({ queryKey: ["all-results"] });
    qc.invalidateQueries({ queryKey: ["exam-results"] });
    qc.invalidateQueries({ queryKey: ["my-analytics"] });
  };
  const publish = async () => {
    setMsg("");
    try {
      const r = await send(`/results/exam/${f.exam}/publish`, {});
      if (r.published > 0) setMsg(`Published ${r.published} result(s)`);
      else if (r.alreadyPublished > 0) setMsg(`All ${r.alreadyPublished} result(s) are already published`);
      else setMsg("No submitted results found for this exam yet");
      refresh();
    } catch (e: any) {
      if (e?.status === 409 && await confirm({ variant: "warning", title: "Force publish results?", description: e.message, confirmLabel: "Force Publish" })) {
        try {
          const r = await send(`/results/exam/${f.exam}/publish`, { force: true });
          toast.success(r.published > 0 ? `Published ${r.published} result(s)` : "Results published");
          refresh();
        } catch (err: any) { toast.error("Failed", err.message); }
      } else {
        setMsg(e.message);
      }
    }
  };
  const unpublish = async () => { try { await send(`/results/exam/${f.exam}/unpublish`, {}); setMsg("Unpublished results"); refresh(); } catch (e: any) { setMsg(e.message); } };
  const toggleOnePublish = async (r: any) => {
    try {
      await send(`/results/${r._id}`, { published: !r.published }, "PATCH");
      setMsg(!r.published ? `Published result for ${r.student?.name ?? "student"}` : `Unpublished result for ${r.student?.name ?? "student"}`);
      refresh();
    } catch (e: any) { setMsg(e.message); }
  };
  const saveEdit = async () => {
    setEditError("");
    const sc = Number(editing.score);
    const mx = Number(editing.maxScore);
    if (!Number.isFinite(mx) || mx <= 0) { setEditError("Max score must be greater than 0."); return; }
    if (!Number.isFinite(sc) || sc < 0 || sc > mx) { setEditError(`Score must be between 0 and ${mx}.`); return; }
    try {
      await send(`/results/${editing._id}`, { score: sc, maxScore: mx, published: !!editing.published, reason: editing.reason || "Admin update" }, "PATCH");
      setMsg("Result updated"); setEditing(null); refresh();
    } catch (e: any) { setEditError(e?.message || "Could not update result"); }
  };
  const createResult = async () => {
    setCreateError("");
    if (!creating?.examId) { setCreateError("Please select an examination."); return; }
    if (!creating?.studentId) { setCreateError("Please select a user."); return; }
    const sc = Number(creating.score);
    const mx = Number(creating.maxScore);
    if (!Number.isFinite(mx) || mx <= 0) { setCreateError("Max marks must be greater than 0."); return; }
    if (!Number.isFinite(sc) || sc < 0 || sc > mx) { setCreateError(`Marks obtained must be between 0 and ${mx}.`); return; }

    const stu = modalStudents.find((st: any) => String(st._id) === String(creating.studentId));
    const examColId = String(selectedCreateExam?.collegeId?._id ?? selectedCreateExam?.collegeId ?? "");
    const stuColId = String(stu?.collegeId?._id ?? stu?.collegeId ?? "");
    if (examColId && stuColId && examColId !== stuColId) {
      const examColName = (colleges.data ?? []).find((c: any) => String(c._id) === examColId)?.name || "exam's college";
      const stuColName = stu?.collegeId?.name || "another college";
      setCreateError(`You selected exam "${selectedCreateExam?.title}" (${examColName}), but student "${stu?.name}" belongs to "${stuColName}". Choose an exam and student from the same college.`);
      return;
    }

    try {
      await send("/results", { examId: creating.examId, studentId: creating.studentId, score: sc, maxScore: mx, published: !!creating.published, reason: creating.reason || undefined });
      setMsg(creating.published ? "Result published successfully" : "Result saved"); setCreating(null); refresh();
    } catch (e: any) { setCreateError(e?.message || "Could not publish result"); }
  };
  const deleteResult = async (id: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete this result?", confirmLabel: "Delete Result" });
    if (!ok) return;
    try { await send(`/results/${id}`, {}, "DELETE"); toast.success("Result deleted"); refresh(); } catch (e: any) { toast.error("Delete failed", e.message); }
  };

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center gap-3">
        {sa && (
          <select className="input w-56" value={f.collegeId ?? ""} onChange={e => setF({ includeDraft: "true", collegeId: e.target.value || undefined })}>
            <option value="">All tutors</option>
            {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
          </select>
        )}
        <select className="input w-64" value={f.exam ?? ""} onChange={e => set("exam", e.target.value)}>
          <option value="">All exams</option>
          {exams.data?.map((e: any) => <option key={e._id} value={e._id}>{e.title}</option>)}
        </select>
        {admin && <button className="btn-ghost" onClick={() => { setCreateError(""); setCreating({ examId: f.exam ?? exams.data?.[0]?._id ?? "", studentId: students.data?.[0]?._id ?? "", score: 0, maxScore: 100, published: true, reason: "Exam evaluation" }); }}>Publish Result</button>}
        {admin && f.exam && <><button className="btn" onClick={publish}>Publish</button><button className="btn-ghost" onClick={unpublish}>Unpublish</button></>}
        {msg && <span className="text-sm">{msg}</span>}
      </div>

      {(f.exam ? examResults.error : allResults.error) && <ErrorBox e={f.exam ? examResults.error : allResults.error} />}
      {(() => {
        const tableRows: any[] = (f.exam ? examResults.data : allResults.data) ?? [];
        const tableLoading = f.exam ? examResults.isLoading : allResults.isLoading;
        return (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">User Results ({tableRows.length})</h3>
            <DataTable
              rows={tableRows}
              loading={tableLoading}
              rowKey={(r: any) => r._id}
              searchPlaceholder="Search user name, roll, or exam…"
              searchValue={(r: any) => `${r.student?.name ?? ""} ${r.student?.rollNo ?? ""} ${r.exam?.title ?? ""} ${r.collegeId?.name ?? ""}`}
              emptyText="No results recorded yet"
              columns={[
                ...(!f.exam ? [{ key: "exam", label: "Examination", sortValue: (r: any) => r.exam?.title ?? "", render: (r: any) => <span className="font-medium text-zinc-900 dark:text-white">{r.exam?.title ?? "-"}</span> }] : []),
                ...(sa ? [{ key: "college", label: "Tutor", sortValue: (r: any) => (r.tutor?.name || r.collegeId?.name || ""), render: (r: any) => <span className="text-xs text-zinc-500">{r.tutor?.name || r.collegeId?.name || r.collegeId?.code || "-"}</span> }] : []),
                { key: "student", label: "User", sortValue: (r: any) => r.student?.name ?? "", render: (r: any) => <span><b>{r.student?.name ?? "-"}</b> <span className="text-xs text-zinc-500">{r.student?.rollNo || r.student?.email}</span></span> },
                { key: "score", label: "Score", sortValue: (r: any) => (r.hasResult === false ? -1 : r.score), render: (r: any) => <span className="tabular-nums">{r.hasResult === false ? `— / ${r.maxScore}` : `${r.score}/${r.maxScore}`}</span> },
                { key: "percent", label: "%", sortValue: (r: any) => (r.hasResult === false ? -1 : r.percent), render: (r: any) => <span className="tabular-nums font-medium">{r.hasResult === false ? "—" : `${r.percent}%`}</span> },
                { key: "grade", label: "Grade", render: (r: any) => (r.hasResult === false ? "—" : r.grade) },
                {
                  key: "status",
                  label: "Status",
                  render: (r: any) => r.hasResult === false
                    ? <StatusBadge
                        label={r.attemptStatus === "in_progress" ? "In Progress" : r.attemptStatus === "terminated" ? "Terminated" : "Not Attempted"}
                        tone={r.attemptStatus === "terminated" ? "danger" : r.attemptStatus === "in_progress" ? "info" : "neutral"}
                      />
                    : <StatusBadge label={r.passed ? "Pass" : "Fail"} tone={r.passed ? "success" : "danger"} />,
                },
                {
                  key: "published",
                  label: "Visibility",
                  render: (r: any) => r.hasResult === false
                    ? <StatusBadge label="Pending" tone="neutral" />
                    : <StatusBadge label={r.published ? "Published" : "Draft"} tone={r.published ? "indigo" : "neutral"} />,
                },
                {
                  key: "actions",
                  label: "",
                  className: "text-right w-12",
                  render: (r: any) => (
                    <DropdownMenu
                      actions={r.hasResult === false
                        ? (admin ? [{ label: "Enter / Publish Score", onClick: () => { setCreateError(""); setCreating({ examId: f.exam || r.exam?._id || "", studentId: r.student?._id || "", score: 0, maxScore: r.maxScore || 100, published: true, reason: "Exam evaluation" }); } }] : [])
                        : [
                            { label: "Download PDF Report", onClick: () => window.open(`/api/results/${r._id}/report.pdf`, "_blank") },
                            ...(admin ? [
                              { label: r.published ? "Unpublish" : "Publish Result", onClick: () => toggleOnePublish(r) },
                              { label: "Edit Score", onClick: () => { setEditError(""); setEditing({ ...r, reason: "" }); } },
                              { label: "Delete", danger: true, onClick: () => deleteResult(r._id) },
                            ] : []),
                          ]
                      }
                    />
                  ),
                },
              ]}
            />
          </div>
        );
      })()}

      {isLoading ? <Skeleton h="h-64" /> : error ? <ErrorBox e={error} /> : data.summary.participants === 0 ? <Empty text="No results match these filters" /> : (<>
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6"><Stat label="Participants" value={data.summary.participants} /><Stat label="Passed" value={data.summary.passed} /><Stat label="Failed" value={data.summary.failed} /><Stat label="Pass %" value={`${data.summary.passPct}%`} /><Stat label="Average" value={`${data.summary.avg}%`} /><Stat label="High / Low" value={`${data.summary.max} / ${data.summary.min}`} /></div>
        <div className="grid gap-4 max-w-md">
          <Box title="Pass vs fail"><ResponsiveContainer><PieChart><Pie data={[{ name: "Passed", value: data.summary.passed }, { name: "Failed", value: data.summary.failed }]} dataKey="value" innerRadius={55} outerRadius={90}><Cell fill="#16a34a" /><Cell fill="#ef4444" /></Pie><Tooltip /><Legend /></PieChart></ResponsiveContainer></Box>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card"><h3 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Trophy size={16} /> Leaderboard</h3>{data.leaderboard.map((s: any, i: number) => <div key={i} className="flex items-center justify-between border-b py-2 text-sm"><span>#{i + 1} {s.name} <span className="text-slate-500">{s.rollNo}</span></span><b>{s.percent}% · {s.grade}</b></div>)}</div>
          <div className="card"><h3 className="mb-3 text-sm font-semibold">Question difficulty (select an exam)</h3>{data.questions.length ? data.questions.map((q: any) => <div key={q._id} className="border-b py-2 text-sm"><div className="flex justify-between"><span>{q.text}</span><b>{q.correctPct}% correct</b></div><div className="mt-1 h-1.5 rounded bg-slate-200"><div className="h-1.5 rounded bg-brand" style={{ width: `${q.correctPct}%` }} /></div></div>) : <Empty text="Pick one exam to see per-question accuracy" />}</div>
        </div></>)}

      {editing && (
        <Modal title={`Edit result — ${editing.student?.name ?? ""}`} onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-2">
            <input className="input" type="number" placeholder="Score" value={editing.score} onChange={e => { setEditError(""); setEditing({ ...editing, score: e.target.value }); }} />
            <input className="input" type="number" placeholder="Max score" value={editing.maxScore} onChange={e => { setEditError(""); setEditing({ ...editing, maxScore: e.target.value }); }} />
          </div>
          <input className="input" placeholder="Revision reason" value={editing.reason} onChange={e => setEditing({ ...editing, reason: e.target.value })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.published} onChange={e => setEditing({ ...editing, published: e.target.checked })} /> Published</label>
          {editError && <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">{editError}</div>}
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn" onClick={saveEdit}>Save</button></div>
        </Modal>
      )}
      {creating && (
        <Modal title="Publish Result" onClose={() => setCreating(null)}>
          <div className="space-y-1">
            <label className="text-xs text-slate-500">Examination</label>
            <select className="input" value={creating.examId} onChange={e => { setCreateError(""); setCreating({ ...creating, examId: e.target.value }); }}>{exams.data?.map((ex: any) => <option key={ex._id} value={ex._id}>{ex.title}</option>)}</select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-500">User</label>
            <select className="input" value={creating.studentId} onChange={e => { setCreateError(""); setCreating({ ...creating, studentId: e.target.value }); }}>{modalStudents.map((st: any) => <option key={st._id} value={st._id}>{st.name} ({st.rollNo || st.email}){sa && st.collegeId?.name ? ` — ${st.collegeId.name}` : ""}</option>)}</select>
          </div>
          {lookup.isFetching ? (
            <div className="rounded-xl bg-slate-50 p-2.5 text-xs text-slate-500 dark:bg-slate-800/60">Checking examination marks…</div>
          ) : lookup.data?.wrongCollege ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              You selected an examination from one college, but this user belongs to another college.
            </div>
          ) : lookup.data && (
            <div className="rounded-xl bg-blue-50 p-2.5 text-xs text-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
              {lookup.data.attemptStatus === "not_attempted"
                ? `Student has not attempted this examination yet · Exam total: ${lookup.data.maxScore} marks`
                : `Examination Score: ${lookup.data.score} / ${lookup.data.maxScore} (${lookup.data.percent}%) · Status: ${lookup.data.attemptStatus}${lookup.data.published ? " · Already Published" : " · Draft"}`}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div><label className="text-xs text-slate-500">Marks obtained</label><input className="input" type="number" placeholder="Score" value={creating.score} onChange={e => { setCreateError(""); setCreating({ ...creating, score: e.target.value }); }} /></div>
            <div><label className="text-xs text-slate-500">Max marks</label><input className="input" type="number" placeholder="Max score" value={creating.maxScore} onChange={e => { setCreateError(""); setCreating({ ...creating, maxScore: e.target.value }); }} /></div>
          </div>
          <input className="input" placeholder="Reason / note" value={creating.reason} onChange={e => setCreating({ ...creating, reason: e.target.value })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!creating.published} onChange={e => setCreating({ ...creating, published: e.target.checked })} /> Publish immediately</label>
          {createError && <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">{createError}</div>}
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setCreating(null)}>Cancel</button><button className="btn" onClick={createResult}>{creating.published ? "Publish Result" : "Save Result"}</button></div>
        </Modal>
      )}
    </div>
  );
}
export default function Results() { const { me } = useAuth(); return <Page title="Results & Analytics">{isStaff(me?.role) ? <StaffView admin={isDeptLeader(me?.role)} /> : <StudentView />}</Page>; }
