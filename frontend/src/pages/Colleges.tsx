import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Building2, Plus, ShieldCheck } from "lucide-react";
import { get, send } from "../lib/api";
import { Empty, ErrorBox, Modal, Page, Skeleton, useConfirm, useToast } from "../components/ui";

export default function Colleges() {
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const { data: colleges = [], isLoading, error } = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges") });
  const [editing, setEditing] = useState<any>(null);
  const [adminModal, setAdminModal] = useState<any>(null);
  const [deptModal, setDeptModal] = useState<any>(null);
  const [msg, setMsg] = useState("");

  const saveCollege = async () => {
    setMsg("");
    try {
      const body = { name: editing.name, code: editing.code, domain: editing.domain || undefined, email: editing.email || undefined, phone: editing.phone || undefined, address: editing.address || undefined, active: !!editing.active };
      await (editing._id ? send(`/colleges/${editing._id}`, body, "PATCH") : send("/colleges", body));
      setMsg(editing._id ? "Tutor updated" : "Tutor created");
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
      qc.invalidateQueries({ queryKey: ["dash"] });
    } catch (e: any) { setMsg(e.message); }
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
    setMsg("");
    try {
      await send(`/colleges/${adminModal.collegeId}/admin`, { name: adminModal.name, email: adminModal.email, password: adminModal.password, phone: adminModal.phone || undefined });
      setMsg(`Tutor Admin created for ${adminModal.collegeName}`);
      setAdminModal(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
    } catch (e: any) { setMsg(e.message); }
  };

  const createDept = async () => {
    setMsg("");
    try {
      await send("/admin/departments", { collegeId: deptModal.collegeId, name: deptModal.name, code: deptModal.code });
      setMsg(`Department "${deptModal.name}" (${deptModal.code.toUpperCase()}) added to ${deptModal.collegeName}`);
      setDeptModal(null);
      qc.invalidateQueries({ queryKey: ["colleges"] });
      qc.invalidateQueries({ queryKey: ["depts"] });
    } catch (e: any) { setMsg(e.message); }
  };

  if (isLoading) return <Skeleton h="h-48" />;
  if (error) return <ErrorBox e={error} />;

  return (
    <Page title="Tutors (Multi-Tenant)" actions={<button className="btn" onClick={() => setEditing({ name: "", code: "", domain: "", email: "", phone: "", address: "", active: true })}><Plus size={16} /> Add Tutor</button>}>
      {msg && <div className="rounded-xl bg-slate-100 p-3 text-sm dark:bg-slate-800">{msg}</div>}
      {!colleges.length ? <Empty text="No tutors registered yet" /> : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {colleges.map((c: any) => (
            <div key={c._id} className="card space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2"><Building2 size={18} className="text-brand" /><div><h3 className="font-semibold">{c.name}</h3><div className="text-xs text-slate-500">{c.code}{c.domain ? ` · ${c.domain}` : ""}</div></div></div>
                <span className={`rounded-full px-2 py-0.5 text-xs ${c.active ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>{c.active ? "Active" : "Inactive"}</span>
              </div>
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center text-xs dark:bg-slate-800/60">
                <div><div className="font-semibold text-base">{c.departmentsCount ?? 0}</div><div className="text-slate-500">Depts</div></div>
                <div><div className="font-semibold text-base">{c.usersCount ?? 0}</div><div className="text-slate-500">Users</div></div>
                <div><div className="font-semibold text-base">{c.examsCount ?? 0}</div><div className="text-slate-500">Exams</div></div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button className="btn text-xs" onClick={() => setAdminModal({ collegeId: c._id, collegeName: c.name, name: "", email: "", password: "", phone: "" })}><ShieldCheck size={13} /> Add Tutor Admin</button>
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
          <input className="input" placeholder="Tutor name" value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <input className="input" placeholder="Code (e.g. ALPHA)" value={editing.code} onChange={e => setEditing({ ...editing, code: e.target.value })} />
            <input className="input" placeholder="Domain (e.g. alpha.edu)" value={editing.domain ?? ""} onChange={e => setEditing({ ...editing, domain: e.target.value })} />
            <input className="input" placeholder="Contact email" value={editing.email ?? ""} onChange={e => setEditing({ ...editing, email: e.target.value })} />
            <input className="input" placeholder="Phone" value={editing.phone ?? ""} onChange={e => setEditing({ ...editing, phone: e.target.value })} />
          </div>
          <input className="input" placeholder="Address" value={editing.address ?? ""} onChange={e => setEditing({ ...editing, address: e.target.value })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })} /> Active</label>
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn" onClick={saveCollege}>Save</button></div>
        </Modal>
      )}

      {adminModal && (
        <Modal title={`Assign Tutor Admin — ${adminModal.collegeName}`} onClose={() => setAdminModal(null)}>
          <input className="input" placeholder="Full name" value={adminModal.name} onChange={e => setAdminModal({ ...adminModal, name: e.target.value })} />
          <input className="input" placeholder="Tutor Admin email" value={adminModal.email} onChange={e => setAdminModal({ ...adminModal, email: e.target.value })} />
          <input className="input" type="password" placeholder="Password (10+ chars)" value={adminModal.password} onChange={e => setAdminModal({ ...adminModal, password: e.target.value })} />
          <input className="input" placeholder="Phone (optional)" value={adminModal.phone} onChange={e => setAdminModal({ ...adminModal, phone: e.target.value })} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setAdminModal(null)}>Cancel</button><button className="btn" onClick={createAdmin}>Create Tutor Admin</button></div>
        </Modal>
      )}
      {deptModal && (
        <Modal title={`Add Department — ${deptModal.collegeName}`} onClose={() => setDeptModal(null)}>
          <input className="input" placeholder="Department name (e.g. Computer Science)" value={deptModal.name} onChange={e => setDeptModal({ ...deptModal, name: e.target.value })} />
          <input className="input" placeholder="Department code (e.g. CSE)" value={deptModal.code} onChange={e => setDeptModal({ ...deptModal, code: e.target.value })} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setDeptModal(null)}>Cancel</button><button className="btn" onClick={createDept}>Add department</button></div>
        </Modal>
      )}
    </Page>
  );
}
