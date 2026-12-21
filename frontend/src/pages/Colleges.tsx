import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Building2, Plus, ShieldCheck } from "lucide-react";
import { get, send } from "../lib/api";
import { Empty, ErrorBox, FormInput, Modal, Page, PasswordInput, Skeleton, StatusBadge, useConfirm, useToast } from "../components/ui";

export default function Colleges() {
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const { data: colleges = [], isLoading, error } = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges") });
  const [editing, setEditing] = useState<any>(null);
  const [adminModal, setAdminModal] = useState<any>(null);
  const [deptModal, setDeptModal] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  const saveTutor = async () => {
    if (!editing.name?.trim()) {
      toast.warning("Tutor name required", "Enter the tutor name.");
      return;
    }
    if (!editing._id) {
      if (!editing.email?.trim()) {
        toast.warning("Email required", "Enter the tutor login email.");
        return;
      }
      if (!editing.password || editing.password.length < 10) {
        toast.warning("Password too short", "Password must be at least 10 characters.");
        return;
      }
    }
    setSaving(true);
    try {
      if (editing._id) {
        await send(`/colleges/${editing._id}`, {
          name: editing.name.trim(),
          email: editing.email?.trim() || undefined,
          active: !!editing.active,
        }, "PATCH");
        toast.success("Tutor updated", `${editing.name.trim()} saved.`);
      } else {
        await send("/colleges", {
          name: editing.name.trim(),
          email: editing.email.trim(),
          password: editing.password,
          active: true,
        });
        toast.success("Tutor created", `${editing.name.trim()} can now sign in with ${editing.email.trim()}.`);
      }
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
      qc.invalidateQueries({ queryKey: ["dash"] });
      qc.invalidateQueries({ queryKey: ["users"] });
    } catch (e: any) {
      toast.error("Save failed", e.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (c: any) => {
    await send(`/colleges/${c._id}`, { active: !c.active }, "PATCH");
    qc.invalidateQueries({ queryKey: ["colleges"] });
  };

  const delCollege = async (c: any) => {
    const ok = await confirm({ variant: "delete", title: `Delete "${c.name}"?`, description: "This will deactivate and remove this tutor tenant.", confirmLabel: "Delete Tutor" });
    if (!ok) return;
    await send(`/colleges/${c._id}`, {}, "DELETE");
    toast.success("Tutor deleted");
    qc.invalidateQueries({ queryKey: ["colleges"] });
  };

  const createAdmin = async () => {
    try {
      await send(`/colleges/${adminModal.collegeId}/admin`, {
        name: adminModal.name,
        email: adminModal.email,
        password: adminModal.password,
      });
      toast.success("Tutor login created", `${adminModal.email} assigned to ${adminModal.collegeName}.`);
      setAdminModal(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
    } catch (e: any) {
      toast.error("Create failed", e.message);
    }
  };

  const createDept = async () => {
    try {
      await send("/admin/departments", { collegeId: deptModal.collegeId, name: deptModal.name, code: deptModal.code });
      toast.success("Department added", `${deptModal.name} added to ${deptModal.collegeName}.`);
      setDeptModal(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
      qc.invalidateQueries({ queryKey: ["depts"] });
    } catch (e: any) {
      toast.error("Failed", e.message);
    }
  };

  if (isLoading) return <Skeleton h="h-48" />;
  if (error) return <ErrorBox e={error} />;

  return (
    <Page
      title="Tutors"
      subtitle="Create and manage tutors with direct login credentials"
      actions={
        <button className="btn" onClick={() => setEditing({ name: "", email: "", password: "", active: true })}>
          <Plus size={16} /> Add Tutor
        </button>
      }
    >
      {!colleges.length ? <Empty text="No tutors registered yet" /> : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {colleges.map((c: any) => (
            <div key={c._id} className="card space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Building2 size={18} className="shrink-0 text-indigo-600" />
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold">{c.name}</h3>
                    <div className="truncate text-xs text-slate-500">{c.email || c.code}</div>
                  </div>
                </div>
                <StatusBadge label={c.active ? "Active" : "Inactive"} tone={c.active ? "success" : "danger"} />
              </div>
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center text-xs dark:bg-slate-800/60">
                <div><div className="font-semibold text-base tabular-nums">{c.departmentsCount ?? 0}</div><div className="text-slate-500">Depts</div></div>
                <div><div className="font-semibold text-base tabular-nums">{c.usersCount ?? 0}</div><div className="text-slate-500">Users</div></div>
                <div><div className="font-semibold text-base tabular-nums">{c.examsCount ?? 0}</div><div className="text-slate-500">Exams</div></div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button className="btn text-xs" onClick={() => setAdminModal({ collegeId: c._id, collegeName: c.name, name: "", email: "", password: "" })}>
                  <ShieldCheck size={13} /> Add Tutor Login
                </button>
                <button className="btn-ghost text-xs" onClick={() => setDeptModal({ collegeId: c._id, collegeName: c.name, name: "", code: "" })}>+ Department</button>
                <button className="btn-ghost text-xs" onClick={() => setEditing({ ...c })}>Edit</button>
                <button className="btn-ghost text-xs" onClick={() => toggleActive(c)}>{c.active ? "Deactivate" : "Activate"}</button>
                <button className="btn-ghost text-xs text-red-600" onClick={() => delCollege(c)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <Modal title={editing._id ? "Edit Tutor" : "Create Tutor"} onClose={() => setEditing(null)}>
          <FormInput
            label="Tutor Name *"
            placeholder="e.g. sbit"
            value={editing.name}
            onChange={e => setEditing({ ...editing, name: e.target.value })}
          />
          <FormInput
            label={editing._id ? "Email" : "Email *"}
            type="email"
            placeholder="tutor@example.com"
            value={editing.email ?? ""}
            onChange={e => setEditing({ ...editing, email: e.target.value })}
          />
          {!editing._id && (
            <PasswordInput
              label="Password *"
              placeholder="Min 10 characters"
              value={editing.password ?? ""}
              onChange={e => setEditing({ ...editing, password: e.target.value })}
            />
          )}
          {editing._id && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })} /> Active
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button type="button" className="btn" disabled={saving} onClick={saveTutor}>{saving ? "Saving…" : editing._id ? "Save" : "Create Tutor"}</button>
          </div>
        </Modal>
      )}

      {adminModal && (
        <Modal title={`Add Tutor Login — ${adminModal.collegeName}`} onClose={() => setAdminModal(null)}>
          <FormInput label="Name *" placeholder="Full name" value={adminModal.name} onChange={e => setAdminModal({ ...adminModal, name: e.target.value })} />
          <FormInput label="Email *" type="email" placeholder="tutor@example.com" value={adminModal.email} onChange={e => setAdminModal({ ...adminModal, email: e.target.value })} />
          <PasswordInput label="Password *" placeholder="Min 10 characters" value={adminModal.password} onChange={e => setAdminModal({ ...adminModal, password: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAdminModal(null)}>Cancel</button>
            <button type="button" className="btn" onClick={createAdmin}>Create Login</button>
          </div>
        </Modal>
      )}

      {deptModal && (
        <Modal title={`Add Department — ${deptModal.collegeName}`} onClose={() => setDeptModal(null)}>
          <FormInput label="Department Name *" placeholder="e.g. Computer Science" value={deptModal.name} onChange={e => setDeptModal({ ...deptModal, name: e.target.value })} />
          <FormInput label="Department Code *" placeholder="e.g. CSE" value={deptModal.code} onChange={e => setDeptModal({ ...deptModal, code: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setDeptModal(null)}>Cancel</button>
            <button type="button" className="btn" onClick={createDept}>Add Department</button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
