import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ExternalLink, Video } from "lucide-react";
import { get, send } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, FormInput, Page, SelectField,
  StatusBadge, fmt, useConfirm, useToast,
} from "../components/ui";

export default function VirtualInterviews() {
  const { me } = useAuth();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const [collegeId, setCollegeId] = useState("");
  useEffect(() => {
    if (sa && colleges.data?.length && !collegeId) setCollegeId(colleges.data[0]._id);
  }, [sa, colleges.data, collegeId]);
  const activeCol = sa ? collegeId : (me?.collegeId ?? "");

  const { data: interviews = [], isLoading } = useQuery({
    queryKey: ["interviews", staff ? activeCol : "mine"],
    queryFn: () => get("/interviews", staff && activeCol ? { collegeId: activeCol } : {}),
  });
  const { data: students = [] } = useQuery({
    queryKey: ["iv-students", activeCol],
    queryFn: () => get("/admin/users", { collegeId: activeCol, role: "student", pageSize: 200 }),
    enabled: staff && !!activeCol,
  });
  const { data: staffUsers = [] } = useQuery({
    queryKey: ["iv-staff", activeCol],
    queryFn: () => get("/admin/users", { collegeId: activeCol, pageSize: 200 }),
    enabled: staff && !!activeCol,
  });

  const blank = { title: "", description: "", candidateId: "", interviewerId: "", scheduledAt: "", endTime: "", durationMin: 30 };
  const [f, setF] = useState<any>(blank);
  const [statusFilter, setStatusFilter] = useState("");
  const [busy, setBusy] = useState(false);

  const interviewers = staffUsers.filter((u: any) => u.role !== "student");

  const createInterview = async () => {
    if (!f.title.trim()) { toast.warning("Title required", "Enter the virtual interview title."); return; }
    if (!f.candidateId) { toast.warning("Candidate required", "Select a candidate to schedule."); return; }
    if (!f.scheduledAt || !f.endTime) { toast.warning("Dates required", "Choose both start and end date/time."); return; }
    if (new Date(f.endTime) <= new Date(f.scheduledAt)) { toast.warning("Invalid time window", "End time must be after start time."); return; }
    setBusy(true);
    try {
      await send("/interviews", {
        collegeId: activeCol || me?.collegeId,
        title: f.title.trim(),
        description: f.description,
        candidateId: f.candidateId,
        interviewerId: f.interviewerId || undefined,
        scheduledAt: new Date(f.scheduledAt).toISOString(),
        endTime: new Date(f.endTime).toISOString(),
        durationMin: Number(f.durationMin || 30),
      });
      toast.success("Interview scheduled", `"${f.title.trim()}" is now ready.`);
      setF(blank);
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (e: any) {
      toast.error("Scheduling failed", e?.message || "Could not schedule interview");
    } finally {
      setBusy(false);
    }
  };

  const del = async (iv: any) => {
    const ok = await confirm({
      variant: "delete",
      title: `Delete interview "${iv.title}"?`,
      description: "This removes the scheduled interview session permanently.",
      confirmLabel: "Delete Interview",
    });
    if (!ok) return;
    try {
      await send(`/interviews/${iv._id}`, {}, "DELETE");
      toast.success("Interview deleted");
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (e: any) {
      toast.error("Delete failed", e?.message);
    }
  };

  const rows = statusFilter ? interviews.filter((iv: any) => iv.status === statusFilter) : interviews;

  const toneFor = (st: string) =>
    st === "terminated" ? "danger" : st === "completed" ? "success" : st === "in_progress" ? "indigo" : "info";

  return (
    <Page
      title="Virtual Interviews"
      subtitle="Live WebRTC video interviews with identity verification, evaluations, and AI webcam proctoring"
      actions={
        sa ? (
          <select className="input !w-48 text-xs" value={collegeId} onChange={e => setCollegeId(e.target.value)}>
            {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
          </select>
        ) : undefined
      }
    >
      <div className={`grid gap-5 ${staff ? "lg:grid-cols-3" : ""}`}>
        {staff && (
          <div className={`card space-y-3 h-fit ${sp.get("action") === "schedule" ? "ring-2 ring-indigo-600/30" : ""}`}>
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60">
                <Video size={18} />
              </div>
              <div>
                <h3 className="font-semibold">Schedule Interview</h3>
                <p className="text-xs text-slate-500">Zero recording · Live WebRTC</p>
              </div>
            </div>
            <FormInput label="Interview Title *" placeholder="e.g. Full-Stack Technical Round" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} />
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Notes / Focus Areas</label>
              <textarea className="input h-16" placeholder="DSA, React, system design…" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
            </div>
            <SelectField label="User *" value={f.candidateId} onChange={e => setF({ ...f, candidateId: e.target.value })}>
              <option value="">Select User</option>
              {students.map((s: any) => <option key={s._id} value={s._id}>{s.name} ({s.rollNo || s.email})</option>)}
            </SelectField>
            <SelectField label="Interviewer" value={f.interviewerId} onChange={e => setF({ ...f, interviewerId: e.target.value })}>
              <option value="">Default (Assign to me)</option>
              {interviewers.map((u: any) => <option key={u._id} value={u._id}>{u.name} ({u.role})</option>)}
            </SelectField>
            <div className="grid grid-cols-2 gap-2.5">
              <FormInput label="Start Time *" type="datetime-local" value={f.scheduledAt} onChange={e => setF({ ...f, scheduledAt: e.target.value })} />
              <FormInput label="End Time *" type="datetime-local" value={f.endTime} onChange={e => setF({ ...f, endTime: e.target.value })} />
            </div>
            <FormInput label="Duration (minutes)" type="number" min={5} value={f.durationMin} onChange={e => setF({ ...f, durationMin: e.target.value })} />
            <button className="btn w-full" disabled={busy} onClick={createInterview}>
              {busy ? "Scheduling…" : "Schedule Virtual Interview"}
            </button>
          </div>
        )}

        <div className={staff ? "lg:col-span-2" : ""}>
          <DataTable
            rows={rows}
            rowKey={(iv: any) => iv._id}
            loading={isLoading}
            searchPlaceholder="Search interview title, user, or room code…"
            searchValue={(iv: any) => `${iv.title} ${iv.candidate?.name ?? ""} ${iv.candidate?.rollNo ?? ""} ${iv.roomCode}`}
            emptyText="No virtual interviews scheduled yet"
            filters={
              <select className="input !w-40 !py-1.5 text-xs" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="">All statuses</option>
                <option value="scheduled">Scheduled</option>
                <option value="in_progress">In Progress</option>
                <option value="completed">Completed</option>
                <option value="terminated">Terminated</option>
              </select>
            }
            columns={[
              {
                key: "title",
                label: "Interview",
                sortValue: (iv: any) => iv.title,
                render: (iv: any) => (
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">{iv.title}</div>
                    <div className="text-xs text-slate-500">
                      {fmt(iv.scheduledAt)} · {iv.durationMin}m · Room <span className="font-mono">{iv.roomCode}</span>
                    </div>
                  </div>
                ),
              },
              {
                key: "participants",
                label: "Participants",
                render: (iv: any) => (
                  <div className="text-xs">
                    <div><b>User:</b> {iv.candidate?.name ?? "-"} {iv.candidate?.rollNo ? `(${iv.candidate.rollNo})` : ""}</div>
                    <div className="text-slate-500">Interviewer: {iv.interviewer?.name ?? "-"}</div>
                  </div>
                ),
              },
              {
                key: "status",
                label: "Status",
                sortValue: (iv: any) => iv.status,
                render: (iv: any) => (
                  <div className="space-y-1">
                    <StatusBadge label={iv.status.replace("_", " ")} tone={toneFor(iv.status)} />
                    {iv.status === "terminated" && <div className="text-[11px] font-medium text-red-600">{iv.terminationReason || "Terminated"}</div>}
                    {iv.status === "completed" && <div className="text-[11px] text-emerald-600">Rating {iv.rating ?? "-"}/5 · {iv.recommendation ?? "pending"}</div>}
                  </div>
                ),
              },
              {
                key: "actions",
                label: "",
                className: "text-right",
                render: (iv: any) => {
                  const blocked = iv.status === "terminated" || iv.status === "completed";
                  return (
                    <div className="flex items-center justify-end gap-1.5">
                      {!blocked && (
                        <button className="btn !px-3 !py-1.5 text-xs" onClick={() => window.open(`/interview/${iv._id}`, "_blank", "noopener")}>
                          <ExternalLink size={12} /> Join
                        </button>
                      )}
                      <DropdownMenu
                        actions={[
                          ...(!blocked ? [
                            { label: "Join in New Tab", onClick: () => window.open(`/interview/${iv._id}`, "_blank", "noopener") },
                            { label: "Open in Current Tab", onClick: () => nav(`/interview/${iv._id}`) },
                          ] : []),
                          ...(staff ? [{ label: "Delete Interview", danger: true, onClick: () => del(iv) }] : []),
                        ]}
                      />
                    </div>
                  );
                },
              },
            ]}
          />
        </div>
      </div>
    </Page>
  );
}
