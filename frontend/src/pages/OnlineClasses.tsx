import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Calendar, Copy, ExternalLink, Link2, MonitorPlay,
  Share2, Users, Video,
} from "lucide-react";
import { get, send } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, EmptyState, FormInput, Modal,
  Page, SelectField, StatusBadge, ToggleSwitch, fmt,
  useConfirm, useToast,
} from "../components/ui";
import { StudentAssigner } from "../components/StudentAssigner";

const STATUS_TONE: Record<string, "info" | "success" | "neutral" | "danger"> = {
  scheduled: "info",
  live: "success",
  completed: "neutral",
  cancelled: "danger",
};

export default function OnlineClasses() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const [collegeFilter, setCollegeFilter] = useState("");
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const activeCol = sa ? collegeFilter : (me?.collegeId ?? "");

  const classes = useQuery({
    queryKey: ["online-classes", staff ? activeCol : "mine"],
    queryFn: () => get("/online-classes", staff && activeCol ? { collegeId: activeCol } : {}),
  });

  const blank = {
    title: "",
    description: "",
    meetUrl: "",
    scheduledAt: "",
    durationMin: 60,
    assignedUsers: [] as string[],
    notifyUsers: true,
  };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [shareItem, setShareItem] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);

  const copyMeetLink = async (url: string, label = "Google Meet link copied") => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(label, url);
    } catch {
      toast.info("Copy this link", url);
    }
  };

  const createClass = async () => {
    if (!sa && !activeCol) { toast.warning("Select a tutor", "Choose a tutor before creating a class."); return; }
    if (!f.title.trim()) { toast.warning("Class title required", "Enter the online class topic."); return; }
    if (f.meetUrl.trim() && !/^https?:\/\/.+/i.test(f.meetUrl.trim())) {
      toast.warning("Invalid URL", "If pasting a link, start with https:// — or leave blank to auto-create one.");
      return;
    }
    if (!f.scheduledAt) { toast.warning("Schedule required", "Choose the class start date and time."); return; }

    setBusy(true);
    try {
      const res = await send("/online-classes", {
        ...(activeCol ? { collegeId: activeCol } : {}),
        title: f.title.trim(),
        description: f.description.trim() || undefined,
        ...(f.meetUrl.trim() ? { meetUrl: f.meetUrl.trim() } : {}),
        scheduledAt: new Date(f.scheduledAt).toISOString(),
        durationMin: Number(f.durationMin || 60),
        assignedUsers: f.assignedUsers,
        notifyUsers: f.notifyUsers,
      });
      toast.success(
        "Online class & link created",
        `Ready to share with ${res.recipients ?? 0} user(s)${res.emailSent ? ` · ${res.emailSent} email(s) sent` : ""}.`
      );
      setShareItem(res.item);
      setF(blank);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) {
      toast.error("Create failed", e?.message || "Could not create online class");
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (c: any, status: string) => {
    try {
      await send(`/online-classes/${c._id}`, { status }, "PATCH");
      toast.success("Status updated", `Marked as ${status}.`);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) { toast.error("Update failed", e.message); }
  };

  const saveEdit = async () => {
    if (!editing) return;
    try {
      await send(`/online-classes/${editing._id}`, {
        title: editing.title,
        description: editing.description || undefined,
        meetUrl: editing.meetUrl,
        scheduledAt: new Date(editing.scheduledAt).toISOString(),
        durationMin: Number(editing.durationMin || 60),
        status: editing.status,
      }, "PATCH");
      toast.success("Online class updated");
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) { toast.error("Save failed", e.message); }
  };

  const delClass = async (c: any) => {
    const ok = await confirm({ variant: "delete", title: `Delete "${c.title}"?`, description: "This permanently removes the online class and Meet invite.", confirmLabel: "Delete Class" });
    if (!ok) return;
    await send(`/online-classes/${c._id}`, {}, "DELETE");
    toast.success("Online class deleted");
    qc.invalidateQueries({ queryKey: ["online-classes"] });
  };

  const rows: any[] = classes.data ?? [];

  return (
    <Page
      title="Online Classes"
      subtitle={staff
        ? "Create online classes, paste a Google Meet link, send invites to specific users, or copy the share link for others"
        : "Your assigned live classes and Google Meet joining links"}
      actions={
        sa ? (
          <select className="input !w-52 text-xs" value={collegeFilter} onChange={e => { setCollegeFilter(e.target.value); setF(p => ({ ...p, assignedUsers: [] })); }}>
            <option value="">All Tutors / Colleges</option>
            {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
          </select>
        ) : undefined
      }
    >
      {staff ? (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Create Class & Select Users */}
          <div className="card lg:col-span-5 space-y-3.5 h-fit">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60">
                  <MonitorPlay size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Create Online Class</h3>
                  <p className="text-xs text-slate-500">Google Meet link + targeted user invites</p>
                </div>
              </div>
              <a
                href="https://meet.google.com/new"
                target="_blank"
                rel="noreferrer"
                className="btn-ghost !py-1 !px-2.5 text-xs"
                title="Create a new Google Meet link in a new tab, then paste it below"
              >
                <Video size={13} /> New Meet ↗
              </a>
            </div>

            <FormInput
              label="Class Title *"
              placeholder="e.g. DSA Live Doubt Session"
              value={f.title}
              onChange={e => setF({ ...f, title: e.target.value })}
            />

            <FormInput
              label="Meeting Link (Optional — auto-created if blank)"
              placeholder="Leave blank to auto-create Live Class link, or paste Google Meet URL"
              value={f.meetUrl}
              onChange={e => setF({ ...f, meetUrl: e.target.value })}
              hint="Leave empty and click Create Class & Share Link to auto-generate a Smart Campus live video classroom URL."
            />

            <div className="grid grid-cols-2 gap-2.5">
              <FormInput label="Start Date & Time *" type="datetime-local" value={f.scheduledAt} onChange={e => setF({ ...f, scheduledAt: e.target.value })} />
              <FormInput label="Duration (min)" type="number" min={5} max={480} value={f.durationMin} onChange={e => setF({ ...f, durationMin: Number(e.target.value) })} />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Agenda / Notes (optional)</label>
              <textarea className="input h-16" placeholder="Topics, prerequisites, or instructions…" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
            </div>

            <div>
              <div className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                Select Specific Users (search by name, email, or tutor/college name to add all members)
              </div>
              <StudentAssigner
                selected={f.assignedUsers}
                onChange={ids => setF({ ...f, assignedUsers: ids })}
                collegeId={activeCol || undefined}
                maxHeight="max-h-36"
              />
            </div>

            <ToggleSwitch
              label="Send Notification & Email"
              description="Deliver the Google Meet link directly to selected users"
              checked={f.notifyUsers}
              onChange={v => setF({ ...f, notifyUsers: v })}
            />

            <button type="button" className="btn w-full" disabled={busy} onClick={createClass}>
              {busy ? "Creating & Sharing…" : `Create Class & Share Link (${f.assignedUsers.length ? `${f.assignedUsers.length} User(s)` : "All Users"})`}
            </button>
          </div>

          {/* Scheduled Online Classes Table */}
          <div className="lg:col-span-7">
            <DataTable
              rows={rows}
              rowKey={(c: any) => c._id}
              loading={classes.isLoading}
              searchPlaceholder="Search class title, Meet link, or user…"
              searchValue={(c: any) => `${c.title} ${c.meetUrl} ${c.collegeId?.name ?? ""}`}
              emptyText="No online classes created yet"
              columns={[
                {
                  key: "title",
                  label: "Class & Schedule",
                  sortValue: (c: any) => c.scheduledAt,
                  render: (c: any) => (
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-white">{c.title}</div>
                      <div className="text-xs text-zinc-500 flex items-center gap-1.5 mt-0.5">
                        <Calendar size={11} /> {fmt(c.scheduledAt)} · {c.durationMin}m
                      </div>
                      {c.collegeId?.name && <div className="text-[11px] text-zinc-400">{c.collegeId.name}</div>}
                    </div>
                  ),
                },
                {
                  key: "audience",
                  label: "Shared With",
                  render: (c: any) => (
                    <div className="text-xs">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Users size={12} className="text-indigo-500" />
                        {c.assignedUsers?.length ? `${c.assignedUsers.length} Selected User(s)` : "All Tutor Users"}
                      </span>
                      {c.assignedUsers?.length > 0 && (
                        <div className="text-[11px] text-zinc-400 truncate max-w-40">
                          {c.assignedUsers.map((u: any) => u.name).join(", ")}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (c: any) => <StatusBadge label={c.status} tone={STATUS_TONE[c.status] ?? "info"} />,
                },
                {
                  key: "actions",
                  label: "Meet Link",
                  className: "text-right",
                  render: (c: any) => (
                    <div className="flex items-center justify-end gap-1">
                      <a href={c.meetUrl} target="_blank" rel="noreferrer" className="btn !py-1 !px-2 text-xs">
                        <ExternalLink size={12} /> Join
                      </a>
                      <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => setShareItem(c)} title="Copy & share Google Meet link">
                        <Share2 size={12} /> Share
                      </button>
                      <DropdownMenu
                        actions={[
                          { label: "Copy Meet Link", onClick: () => copyMeetLink(c.meetUrl) },
                          { label: "Mark Live", onClick: () => setStatus(c, "live") },
                          { label: "Mark Completed", onClick: () => setStatus(c, "completed") },
                          {
                            label: "Edit",
                            onClick: () => setEditing({
                              ...c,
                              scheduledAt: new Date(new Date(c.scheduledAt).getTime() - new Date(c.scheduledAt).getTimezoneOffset() * 60000).toISOString().slice(0, 16),
                            }),
                          },
                          { label: "Delete", danger: true, onClick: () => delClass(c) },
                        ]}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </div>
        </div>
      ) : (
        /* USER VIEW */
        !rows.length ? (
          <EmptyState text="No online classes shared with you yet" icon={MonitorPlay} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {rows.map((c: any) => (
              <div key={c._id} className="card flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-base">{c.title}</h3>
                      <div className="text-xs text-slate-500">{c.collegeId?.name ?? "Online Class"}</div>
                    </div>
                    <StatusBadge label={c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Calendar size={13} /> {fmt(c.scheduledAt)} · {c.durationMin} min
                  </div>
                  {c.description && <p className="text-xs text-slate-600 dark:text-slate-300">{c.description}</p>}
                  <div className="truncate rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-indigo-600 dark:bg-slate-900 dark:text-indigo-400">
                    {c.meetUrl}
                  </div>
                </div>
                <div className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <a href={c.meetUrl} target="_blank" rel="noreferrer" className="btn flex-1 text-xs">
                    <ExternalLink size={13} /> Join Google Meet
                  </a>
                  <button type="button" className="btn-ghost text-xs" onClick={() => copyMeetLink(c.meetUrl)}>
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {/* Share Invite Link Modal */}
      {shareItem && (
        <Modal title={`Share Class Link — ${shareItem.title}`} subtitle="Copy this Google Meet link or invite text to share with anyone" onClose={() => setShareItem(null)}>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-500">Google Meet URL</label>
              <div className="flex gap-2">
                <input className="input font-mono text-xs flex-1" readOnly value={shareItem.meetUrl} />
                <button type="button" className="btn text-xs shrink-0" onClick={() => copyMeetLink(shareItem.meetUrl)}>
                  <Link2 size={13} /> Copy URL
                </button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-500">Ready-to-Share Invite Message</label>
              <textarea
                className="input h-24 text-xs"
                readOnly
                value={`Online Class: ${shareItem.title}\nWhen: ${fmt(shareItem.scheduledAt)} (${shareItem.durationMin} min)\nJoin Google Meet: ${shareItem.meetUrl}`}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => copyMeetLink(`Online Class: ${shareItem.title}\nWhen: ${fmt(shareItem.scheduledAt)} (${shareItem.durationMin} min)\nJoin Google Meet: ${shareItem.meetUrl}`, "Full invite copied")}
              >
                <Copy size={13} /> Copy Full Invite
              </button>
              <button type="button" className="btn text-xs" onClick={() => setShareItem(null)}>Done</button>
            </div>
          </div>
        </Modal>
      )}

      {editing && (
        <Modal title="Edit Online Class" onClose={() => setEditing(null)}>
          <FormInput label="Title" value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
          <FormInput label="Google Meet Link" value={editing.meetUrl} onChange={e => setEditing({ ...editing, meetUrl: e.target.value })} />
          <div className="grid grid-cols-2 gap-2.5">
            <FormInput label="Start Time" type="datetime-local" value={editing.scheduledAt} onChange={e => setEditing({ ...editing, scheduledAt: e.target.value })} />
            <FormInput label="Duration (min)" type="number" value={editing.durationMin} onChange={e => setEditing({ ...editing, durationMin: e.target.value })} />
          </div>
          <SelectField label="Status" value={editing.status} onChange={e => setEditing({ ...editing, status: e.target.value })}>
            <option value="scheduled">Scheduled</option>
            <option value="live">Live</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </SelectField>
          <textarea className="input h-16" placeholder="Agenda / notes" value={editing.description ?? ""} onChange={e => setEditing({ ...editing, description: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button type="button" className="btn" onClick={saveEdit}>Save Changes</button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
