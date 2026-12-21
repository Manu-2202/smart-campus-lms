import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { Bookmark, ExternalLink, FileText, Maximize2, Play, Trash2, Upload, X } from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { useAuth, isStaff, isSuperAdmin } from "../lib/auth";
import { Empty, ErrorBox, Modal, Page, Skeleton, useConfirm, useToast } from "../components/ui";

function parseMedia(url?: string) {
  if (!url) return { kind: "none" as const };
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  if (yt) return { kind: "embed" as const, embedUrl: `https://www.youtube.com/embed/${yt[1]}?autoplay=1&rel=0`, thumbUrl: `https://img.youtube.com/vi/${yt[1]}/hqdefault.jpg` };
  const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vm) return { kind: "embed" as const, embedUrl: `https://player.vimeo.com/video/${vm[1]}?autoplay=1` };
  return { kind: "video" as const };
}

const isPdf = (m: any) => /\.pdf($|\?)/i.test(m?.name || "") || /\.pdf($|\?)/i.test(m?.url || "");
const isImg = (m: any) => /\.(png|jpe?g|webp|gif)($|\?)/i.test(m?.name || "") || /\.(png|jpe?g|webp|gif)($|\?)/i.test(m?.url || "");

function MaterialModal({ mat, onClose }: { mat: any; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/75 backdrop-blur-sm p-4">
      <div className="card w-full max-w-5xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold truncate">{mat.name}</h3>
          <div className="flex items-center gap-2">
            <a href={mat.url} target="_blank" rel="noreferrer" download={mat.name} className="btn-ghost text-xs"><ExternalLink size={14} /> Open / Download</a>
            <button type="button" className="btn-ghost text-xs" onClick={onClose}><X size={14} /> Close</button>
          </div>
        </div>
        {isPdf(mat) ? (
          <iframe src={mat.url} title={mat.name} className="h-[75vh] w-full rounded-xl border dark:border-slate-800" />
        ) : isImg(mat) ? (
          <img src={mat.url} alt={mat.name} className="mx-auto max-h-[75vh] rounded-xl object-contain" />
        ) : (
          <div className="rounded-xl bg-slate-50 p-6 text-center text-sm space-y-3 dark:bg-slate-800/50">
            <p>Inline preview is available for PDFs and images. Use the button below to open or download <b>{mat.name}</b>.</p>
            <a href={mat.url} target="_blank" rel="noreferrer" download={mat.name} className="btn"><ExternalLink size={14} /> Download / Open file</a>
          </div>
        )}
      </div>
    </div>
  );
}

function Player({ id, onClose, onPreview, student }: { id: string; onClose: () => void; onPreview: (m: any) => void; student: boolean }) {
  const { data, error, isLoading } = useQuery({ queryKey: ["play", id], queryFn: () => get(`/videos/${id}/play`), staleTime: 0 });
  const ref = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [playErr, setPlayErr] = useState("");
  const media = parseMedia(data?.url);

  useEffect(() => {
    const v = ref.current; if (!v || !data || media.kind !== "video") return;
    setPlayErr("");
    let hls: Hls | null = null;
    if (data.hls && Hls.isSupported()) { hls = new Hls(); hls.loadSource(data.url); hls.attachMedia(v); } else v.src = data.url;
    v.onloadedmetadata = () => { v.currentTime = data.resumeAt || 0; };
    const iv = setInterval(() => { if (student && v && !v.paused) { const p = Math.floor(v.currentTime); send(`/videos/${id}/progress`, { position: p, watchedSec: p }, "PUT").catch(() => {}); } }, 15_000);
    return () => { clearInterval(iv); if (student && v) send(`/videos/${id}/progress`, { position: Math.floor(v.currentTime) }, "PUT").catch(() => {}); hls?.destroy(); };
  }, [data, id, student, media.kind]);

  const toggleFs = () => {
    const el = boxRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/75 backdrop-blur-sm p-4">
      <div ref={boxRef} className="card w-full max-w-4xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold truncate">{data?.title ?? "Loading…"}</h3>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-ghost text-xs" onClick={toggleFs}><Maximize2 size={14} /> Full screen</button>
            <button type="button" className="btn-ghost text-xs" onClick={onClose}><X size={14} /> Close</button>
          </div>
        </div>
        {error ? <ErrorBox e={error} /> : isLoading ? <Skeleton h="aspect-video" /> : !data?.url ? (
          <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">No video recording attached — open the study materials below.</div>
        ) : media.kind === "embed" ? (
          <iframe src={media.embedUrl} title={data.title} className="aspect-video w-full rounded-xl bg-black" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowFullScreen />
        ) : (
          <>
            <video ref={ref} controls controlsList="nodownload" className="aspect-video w-full rounded-xl bg-black" onError={() => setPlayErr("Unable to play this video URL. Use a direct video link (.mp4/.m3u8) or a YouTube/Vimeo link.")} />
            {playErr && <p className="text-sm text-red-600">{playErr}</p>}
          </>
        )}
        {data?.materials?.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span className="text-xs font-medium text-slate-500">PDFs & Notes:</span>
            {data.materials.map((m: any, idx: number) => (
              <button key={idx} type="button" className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => onPreview(m)}><FileText size={13} /> {m.name}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Videos() {
  const { me } = useAuth(); const qc = useQueryClient(); const toast = useToast(); const { confirm } = useConfirm(); const staff = isStaff(me?.role); const sa = isSuperAdmin(me?.role);
  const [search, setSearch] = useState(""); const [play, setPlay] = useState<string | null>(null);
  const [previewMat, setPreviewMat] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null); const [msg, setMsg] = useState("");
  const [matLink, setMatLink] = useState({ name: "", url: "" }); const [uploading, setUploading] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["videos", search], queryFn: () => get("/videos", { search }) as Promise<any[]> });
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const subjects = useQuery({ queryKey: ["subjects", editing?.collegeId], queryFn: () => get("/admin/subjects", { collegeId: editing?.collegeId }), enabled: staff });

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length || !editing) return;
    setUploading(true); setMsg("");
    try {
      const added: any[] = [];
      for (const file of Array.from(files)) {
        const up = await uploadRaw(`/videos/materials/upload?filename=${encodeURIComponent(file.name)}`, file);
        added.push({ name: up.name, key: up.key });
      }
      setEditing((p: any) => ({ ...p, materials: [...(p.materials ?? []), ...added] }));
    } catch (e: any) { setMsg(e.message); }
    setUploading(false);
  };

  const addLinkMaterial = () => {
    if (!matLink.name.trim() || !matLink.url.trim() || !editing) return;
    setEditing((p: any) => ({ ...p, materials: [...(p.materials ?? []), { name: matLink.name.trim(), key: matLink.url.trim() }] }));
    setMatLink({ name: "", url: "" });
  };

  const save = async () => {
    if (!editing) return;
    setMsg("");
    try {
      const body = {
        collegeId: editing.collegeId || (sa ? colleges.data?.[0]?._id : me?.collegeId),
        title: editing.title, description: editing.description || undefined, storageKey: editing.storageKey || "", thumbnailKey: editing.thumbnailKey || undefined,
        subjectId: editing.subjectId || undefined, unit: editing.unit || undefined,
        year: editing.year ? Number(editing.year) : undefined, semester: editing.semester ? Number(editing.semester) : undefined,
        durationSec: editing.durationSec ? Number(editing.durationSec) : undefined, published: !!editing.published,
        materials: (editing.materials ?? []).map((m: any) => ({ name: m.name, key: m.key })),
      };
      await (editing._id ? send(`/videos/${editing._id}`, body, "PATCH") : send("/videos", body));
      setMsg(editing._id ? "Class updated" : "Class created");
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["videos"] });
    } catch (e: any) { setMsg(e.message); }
  };
  const del = async (v: any) => {
    const ok = await confirm({ variant: "delete", title: `Delete "${v.title}"?`, confirmLabel: "Delete" });
    if (!ok) return;
    await send(`/videos/${v._id}`, {}, "DELETE");
    toast.success("Class deleted");
    qc.invalidateQueries({ queryKey: ["videos"] });
  };

  if (error) return <ErrorBox e={error} />;
  return (
    <Page title="Classes" actions={<div className="flex flex-wrap gap-2"><input className="input w-64" placeholder="Search recordings & PDFs…" value={search} onChange={e => setSearch(e.target.value)} />{staff && <button className="btn" onClick={() => setEditing({ title: "", description: "", storageKey: "", thumbnailKey: "", subject: "", department: "", unit: "", year: "", semester: "", durationSec: "", published: true, materials: [] })}>+ Add class / PDF</button>}</div>}>
      {msg && <div className="rounded-xl bg-slate-100 p-2.5 text-sm dark:bg-slate-800">{msg}</div>}
      {isLoading ? <Skeleton h="h-48" /> : !data!.length ? <Empty text="No classes or materials available yet" /> : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{data!.map((v: any) => {
        const pct = v.durationSec && v.progress ? Math.min(100, Math.round((v.progress.lastPosition / v.durationSec) * 100)) : 0;
        const thumb = v.thumbnailUrl || parseMedia(v.storageKey).thumbUrl;
        const hasVideo = !!v.storageKey?.trim();
        const mats = (v.materials ?? []).filter((m: any) => m.url);
        return <div key={v._id} className="card flex flex-col justify-between p-0 overflow-hidden">
          <div>
            <div className="relative grid aspect-video place-items-center bg-zinc-900 text-white cursor-pointer" onClick={() => hasVideo ? setPlay(v._id) : mats[0] && setPreviewMat(mats[0])}>
              {thumb ? <img src={thumb} className="h-full w-full object-cover" alt={v.title} /> : hasVideo ? <Play size={32} /> : <div className="flex flex-col items-center gap-1 text-slate-200"><FileText size={32} /><span className="text-xs">PDF / Study Material</span></div>}
              <span className="absolute inset-0 grid place-items-center bg-black/20 opacity-0 transition hover:opacity-100"><span className="rounded-full bg-white/90 p-3 text-navy-900 shadow">{hasVideo ? <Play size={20} /> : <FileText size={20} />}</span></span>
            </div>
            <div className="space-y-2 p-4 pb-2">
              <div className="font-semibold">{v.title}</div>
              {v.description && <p className="text-xs text-slate-500 line-clamp-2">{v.description}</p>}
              <div className="text-xs text-slate-500">{v.subject?.name}{v.unit && ` · ${v.unit}`}{!v.published && " · Draft"}</div>
              {mats.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {mats.map((m: any, idx: number) => (
                    <button key={idx} type="button" onClick={() => setPreviewMat(m)} className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300">
                      <FileText size={12} /> {m.name}
                    </button>
                  ))}
                </div>
              )}
              {!staff && hasVideo && <div className="h-1.5 rounded bg-slate-200 dark:bg-slate-800"><div className="h-1.5 rounded bg-brand" style={{ width: `${pct}%` }} /></div>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 px-4 pb-4 pt-2">
            {hasVideo && <button className="btn" onClick={() => setPlay(v._id)}><Play size={14} /> {pct ? "Resume" : "Watch"}</button>}
            {!hasVideo && mats[0] && <button className="btn" onClick={() => setPreviewMat(mats[0])}><FileText size={14} /> Open material</button>}
            {!staff && hasVideo && <button className="btn-ghost" onClick={async () => { await send(`/videos/${v._id}/progress`, { position: v.progress?.lastPosition ?? 0, bookmarked: !v.progress?.bookmarked }, "PUT"); refetch(); }}><Bookmark size={14} className={v.progress?.bookmarked ? "fill-current" : ""} /></button>}
            {staff && <><button className="btn-ghost text-xs" onClick={() => setEditing({ ...v, collegeId: v.collegeId ?? me?.collegeId ?? "", subjectId: v.subjectId?._id ?? v.subjectId ?? "", departmentId: v.departmentId?._id ?? v.departmentId ?? "", materials: v.materials ?? [] })}>Edit</button><button className="btn-ghost text-xs text-red-600" onClick={() => del(v)}>Delete</button></>}
          </div>
        </div>; })}</div>}
      {play && <Player id={play} student={!staff} onPreview={m => setPreviewMat(m)} onClose={() => { setPlay(null); refetch(); }} />}
      {previewMat && <MaterialModal mat={previewMat} onClose={() => setPreviewMat(null)} />}
      {editing && (
        <Modal title={editing._id ? "Edit class / materials" : "Add class / materials"} onClose={() => setEditing(null)}>
          <input className="input" placeholder="Title" value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
          <textarea className="input h-16" placeholder="Description" value={editing.description ?? ""} onChange={e => setEditing({ ...editing, description: e.target.value })} />
          <input className="input" placeholder="Video URL (YouTube, Vimeo, .mp4/.m3u8) — optional if sharing PDFs" value={editing.storageKey ?? ""} onChange={e => setEditing({ ...editing, storageKey: e.target.value })} />
          <input className="input" placeholder="Thumbnail URL or key (optional)" value={editing.thumbnailKey ?? ""} onChange={e => setEditing({ ...editing, thumbnailKey: e.target.value })} />
          {sa && !editing._id && <select className="input" value={editing.collegeId ?? ""} onChange={e => setEditing({ ...editing, collegeId: e.target.value })}><option value="">Select tutor</option>{colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}</select>}
          <div className="grid grid-cols-2 gap-2">
            <select className="input col-span-2" value={editing.subjectId ?? ""} onChange={e => setEditing({ ...editing, subjectId: e.target.value })}><option value="">Subject (optional)</option>{subjects.data?.map((s: any) => <option key={s._id} value={s._id}>{s.name}</option>)}</select>
            <input className="input" placeholder="Unit (e.g. Unit 1)" value={editing.unit ?? ""} onChange={e => setEditing({ ...editing, unit: e.target.value })} />
            <input className="input" type="number" placeholder="Duration (sec)" value={editing.durationSec ?? ""} onChange={e => setEditing({ ...editing, durationSec: e.target.value })} />
            <input className="input" type="number" placeholder="Year" value={editing.year ?? ""} onChange={e => setEditing({ ...editing, year: e.target.value })} />
            <input className="input" type="number" placeholder="Semester" value={editing.semester ?? ""} onChange={e => setEditing({ ...editing, semester: e.target.value })} />
          </div>

          <div className="rounded-xl border p-3 space-y-2 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">PDFs, Notes & Documents ({editing.materials?.length ?? 0})</span>
              <label className="btn-ghost !px-2.5 !py-1 text-xs cursor-pointer">
                <Upload size={13} /> {uploading ? "Uploading…" : "Upload PDF / file"}
                <input type="file" multiple accept=".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,.zip" className="hidden" disabled={uploading} onChange={e => { uploadFiles(e.target.files); e.target.value = ""; }} />
              </label>
            </div>
            <div className="flex gap-2">
              <input className="input text-xs" placeholder="Link label (e.g. Unit 1 PDF)" value={matLink.name} onChange={e => setMatLink({ ...matLink, name: e.target.value })} />
              <input className="input text-xs" placeholder="External PDF / Drive URL" value={matLink.url} onChange={e => setMatLink({ ...matLink, url: e.target.value })} />
              <button type="button" className="btn-ghost shrink-0 text-xs" onClick={addLinkMaterial}>Add</button>
            </div>
            {editing.materials?.length > 0 && (
              <div className="max-h-28 space-y-1 overflow-auto text-xs">
                {editing.materials.map((m: any, idx: number) => (
                  <div key={idx} className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 dark:bg-slate-800/60">
                    <span className="flex items-center gap-1.5 truncate"><FileText size={12} /> {m.name}</span>
                    <button type="button" className="text-red-600 hover:underline ml-2" onClick={() => setEditing((p: any) => ({ ...p, materials: p.materials.filter((_: any, i: number) => i !== idx) }))}><Trash2 size={12} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.published} onChange={e => setEditing({ ...editing, published: e.target.checked })} /> Published</label>
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn" disabled={uploading} onClick={save}>Save</button></div>
        </Modal>
      )}
    </Page>
  );
}
