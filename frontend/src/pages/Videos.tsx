import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import Hls from "hls.js";
import {
  AlertCircle, CheckCircle2, ExternalLink, FileText, Film, Globe2,
  Maximize2, Play, Trash2, Upload, Video, X,
} from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import {
  EmptyState, ErrorBox, Modal, Page, Skeleton, StatusBadge, useConfirm, useToast,
} from "../components/ui";
import { StudentAssigner } from "../components/StudentAssigner";

function fmtDurSec(sec?: number) {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

const fmtDate = (v?: string) =>
  v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const fmtTime = (v?: string) =>
  v ? new Date(v).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "—";

function parseMedia(url?: string) {
  if (!url) return { kind: "none" as const };
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  if (yt) return { kind: "embed" as const, embedUrl: `https://www.youtube.com/embed/${yt[1]}?autoplay=1&rel=0` };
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
            <a href={mat.url} target="_blank" rel="noreferrer" download={mat.name} className="btn-ghost text-xs">
              <ExternalLink size={14} /> Open / Download
            </a>
            <button type="button" className="btn-ghost text-xs" onClick={onClose}>
              <X size={14} /> Close
            </button>
          </div>
        </div>
        {isPdf(mat) ? (
          <iframe src={mat.url} title={mat.name} className="h-[75vh] w-full rounded-xl border dark:border-slate-800" />
        ) : isImg(mat) ? (
          <img src={mat.url} alt={mat.name} className="mx-auto max-h-[75vh] rounded-xl object-contain" />
        ) : (
          <div className="rounded-xl bg-slate-50 p-6 text-center text-sm space-y-3 dark:bg-slate-800/50">
            <p>Inline preview is available for PDFs and images. Use the button below to open or download <b>{mat.name}</b>.</p>
            <a href={mat.url} target="_blank" rel="noreferrer" download={mat.name} className="btn">
              <ExternalLink size={14} /> Download / Open file
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

function Player({ id, onClose, onPreview }: { id: string; onClose: () => void; onPreview: (m: any) => void }) {
  const { data, error, isLoading } = useQuery({ queryKey: ["play", id], queryFn: () => get(`/videos/${id}/play`), staleTime: 0 });
  const ref = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [playErr, setPlayErr] = useState("");
  const media = parseMedia(data?.url);

  useEffect(() => {
    const v = ref.current;
    if (!v || !data || media.kind !== "video") return;
    setPlayErr("");
    let hls: Hls | null = null;
    if (data.hls && Hls.isSupported()) {
      hls = new Hls();
      hls.loadSource(data.url);
      hls.attachMedia(v);
    } else {
      v.src = data.url;
    }
    return () => { hls?.destroy(); };
  }, [data, media.kind]);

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
          <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            No video recording attached — open the study materials below.
          </div>
        ) : media.kind === "embed" ? (
          <iframe
            src={media.embedUrl}
            title={data.title}
            className="aspect-video w-full rounded-xl bg-black"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
          />
        ) : (
          <>
            <video
              ref={ref}
              controls
              controlsList="nodownload"
              className="aspect-video w-full rounded-xl bg-black"
              onError={() => setPlayErr("Unable to play this video URL. Use a direct video link (.mp4/.m3u8) or a YouTube/Vimeo link.")}
            />
            {playErr && <p className="text-sm text-red-600">{playErr}</p>}
          </>
        )}
        {data?.materials?.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span className="text-xs font-medium text-slate-500">PDFs & Notes:</span>
            {data.materials.map((m: any, idx: number) => (
              <button key={idx} type="button" className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => onPreview(m)}>
                <FileText size={13} /> {m.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Videos() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const [collegeId, setCollegeId] = useState("");
  const activeCol = sa ? collegeId : (me?.collegeId ?? "");
  const [search, setSearch] = useState("");

  // Add class / PDF modal state (kept identical)
  const [play, setPlay] = useState<string | null>(null);
  const [previewMat, setPreviewMat] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const [matLink, setMatLink] = useState({ name: "", url: "" });
  const [uploading, setUploading] = useState(false);

  // Publishing Class state (moved from removed Publish Class tab)
  const [targetMap, setTargetMap] = useState<Record<string, string[]>>({});
  const [pubBusyId, setPubBusyId] = useState<string | null>(null);
  const [uploadingForId, setUploadingForId] = useState<string | null>(null);
  const [publishModalClass, setPublishModalClass] = useState<any>(null);
  const [publishUsersSelection, setPublishUsersSelection] = useState<string[]>([]);
  const [publishModalError, setPublishModalError] = useState("");
  const [watchRec, setWatchRec] = useState<{ title: string; subtitle?: string; url: string } | null>(null);

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const subjects = useQuery({ queryKey: ["subjects", editing?.collegeId], queryFn: () => get("/admin/subjects", { collegeId: editing?.collegeId }), enabled: staff });
  const studentsQuery = useQuery({
    queryKey: ["oc-students", sa ? "all" : activeCol || "all"],
    queryFn: () => get("/admin/users", { ...(!sa && activeCol ? { collegeId: activeCol } : {}), role: "student", pageSize: 500 }),
    enabled: staff,
  });

  // Already published online classes (visible to both users and staff)
  const publishedRecordings = useQuery({
    queryKey: ["online-classes-published-recordings", activeCol || "all"],
    queryFn: () => get("/online-classes/recordings/published", staff && activeCol ? { collegeId: activeCol } : {}),
    enabled: !!me,
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  // All recorded classes + live classes awaiting recording (for staff publishing access)
  const staffRecordings = useQuery({
    queryKey: ["online-classes-recordings", activeCol || "all"],
    queryFn: () => get("/online-classes/recordings/list", activeCol ? { collegeId: activeCol } : {}),
    enabled: staff,
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  const classesQuery = useQuery({
    queryKey: ["online-classes", activeCol || "all"],
    queryFn: () => get("/online-classes", activeCol ? { collegeId: activeCol } : {}),
    enabled: staff,
    refetchInterval: 10_000,
  });

  // Added PDFs / Materials via "+ Add class / PDF"
  const { data: videoItems = [], error: videoErr } = useQuery({
    queryKey: ["videos", search],
    queryFn: () => get("/videos", { search }) as Promise<any[]>,
  });

  const matchSearch = (c: any) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const hay = `${c.title ?? ""} ${c.subject ?? ""} ${c.instructorName ?? ""} ${c.instructor?.name ?? ""} ${c.collegeId?.name ?? ""}`.toLowerCase();
    return hay.includes(q);
  };

  const publishedClassesList = useMemo(() => {
    const base: any[] = staff
      ? (staffRecordings.data ?? []).filter((c: any) => !!c.recordingPublished)
      : (publishedRecordings.data ?? []);
    return base.filter(matchSearch);
  }, [staff, staffRecordings.data, publishedRecordings.data, search]);

  const unpublishedRecordedClasses = useMemo(() => {
    if (!staff) return [];
    return (staffRecordings.data ?? []).filter((c: any) => !c.recordingPublished && matchSearch(c));
  }, [staff, staffRecordings.data, search]);

  const awaitingClasses = useMemo(() => {
    if (!staff) return [];
    const recordedIds = new Set((staffRecordings.data ?? []).map((x: any) => String(x._id)));
    return (classesQuery.data ?? []).filter((r: any) => !recordedIds.has(String(r._id)) && r.status !== "cancelled" && matchSearch(r));
  }, [staff, staffRecordings.data, classesQuery.data, search]);

  // Target Colleges & Publish helpers (moved from Publish Class tab)
  const getSelectedCollegesForClass = (c: any): string[] => {
    const homeId = String(c.collegeId?._id ?? c.collegeId ?? "");
    const stored = targetMap[c._id] ?? (c.publishedCollegeIds ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    return [...new Set([homeId, ...stored].filter(Boolean))];
  };

  const toggleExtraCollege = (classObj: any, colId: string) => {
    const homeId = String(classObj.collegeId?._id ?? classObj.collegeId ?? "");
    if (colId === homeId) return;
    const cur = getSelectedCollegesForClass(classObj);
    const next = cur.includes(colId) ? cur.filter(x => x !== colId) : [...cur, colId];
    setTargetMap(prev => ({ ...prev, [classObj._id]: [...new Set([homeId, ...next])] }));
  };

  const openPublishModal = (c: any) => {
    const existingUsers = (c.publishedUserIds ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    const enrolledUsers = (c.assignedUsers ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    setPublishUsersSelection(existingUsers.length ? existingUsers : enrolledUsers);
    setPublishModalError("");
    setPublishModalClass(c);
  };

  const publishRecording = async (c: any, published: boolean, targetUserIdsOverride?: string[]) => {
    setPublishModalError("");
    const targetCollegeIds = sa ? getSelectedCollegesForClass(c) : [String(c.collegeId?._id ?? c.collegeId)];
    if (published && targetUserIdsOverride && targetUserIdsOverride.length > 0) {
      const stuList: any[] = studentsQuery.data ?? [];
      const stuMap = new Map(stuList.map((s: any) => [String(s._id), s]));
      const colSet = new Set(targetCollegeIds.map(String));
      const mismatched = targetUserIdsOverride
        .map(id => stuMap.get(String(id)))
        .filter((s: any) => {
          if (!s) return false;
          const scid = String(s.collegeId?._id ?? s.collegeId ?? "");
          return !scid || !colSet.has(scid);
        });
      if (mismatched.length > 0) {
        const selectedColNames = targetCollegeIds
          .map(cid => {
            if (String(c.collegeId?._id ?? c.collegeId) === cid) return c.collegeId?.name;
            return (colleges.data ?? []).find((col: any) => String(col._id) === cid)?.name;
          })
          .filter(Boolean)
          .join(", ") || "selected college";
        const stuSummary = mismatched
          .slice(0, 3)
          .map((s: any) => `${s.name} (${s.collegeId?.name || "other college"})`)
          .join(", ");
        setPublishModalError(
          `You selected college (${selectedColNames}), but selected student(s) belong to another college: ${stuSummary}${mismatched.length > 3 ? ` +${mismatched.length - 3} more` : ""}. Check their college above or pick students from ${selectedColNames}.`
        );
        return;
      }
    }

    setPubBusyId(c._id);
    try {
      await send(`/online-classes/${c._id}/publish-recording`, {
        published,
        targetCollegeIds,
        ...(targetUserIdsOverride !== undefined ? { targetUserIds: targetUserIdsOverride } : {}),
      }, "PATCH");
      const targetCount = targetUserIdsOverride?.length ?? 0;
      toast.success(
        published ? "Class recording published" : "Class recording unpublished",
        published
          ? targetCount > 0
            ? `Published to ${targetCount} selected student(s).`
            : "Visible in Classes & PDFs for selected tutor(s)."
          : "Hidden from student Classes & PDFs."
      );
      setPublishModalClass(null);
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes-published-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) {
      const m = e?.message || "Could not update publish settings";
      if (publishModalClass) setPublishModalError(m);
      else toast.error("Publish failed", m);
    } finally {
      setPubBusyId(null);
    }
  };

  const deleteRecording = async (c: any, recId: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete class recording?", confirmLabel: "Delete Recording" });
    if (!ok) return;
    try {
      await send(`/online-classes/${c._id}/recording/${recId}`, {}, "DELETE");
      toast.success("Recording deleted");
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes-published-recordings"] });
    } catch (e: any) {
      toast.error("Delete failed", e?.message || "Could not delete recording");
    }
  };

  const uploadRecordingFile = async (c: any, file: File) => {
    if (!file || uploadingForId) return;
    setUploadingForId(c._id);
    try {
      await uploadRaw(`/online-classes/${c._id}/recording?filename=${encodeURIComponent(file.name)}`, file);
      toast.success("Recording uploaded", `"${c.title}" is now ready to publish.`);
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) {
      toast.error("Upload failed", e?.message || "Could not upload class recording");
    } finally {
      setUploadingForId(null);
    }
  };

  // "+ Add class / PDF" modal actions
  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length || !editing) return;
    setUploading(true);
    setMsg("");
    try {
      const added: any[] = [];
      for (const file of Array.from(files)) {
        const up = await uploadRaw(`/videos/materials/upload?filename=${encodeURIComponent(file.name)}`, file);
        added.push({ name: up.name, key: up.key });
      }
      setEditing((p: any) => ({ ...p, materials: [...(p.materials ?? []), ...added] }));
    } catch (e: any) {
      setMsg(e.message);
    }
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
        title: editing.title,
        description: editing.description || undefined,
        storageKey: editing.storageKey || "",
        thumbnailKey: editing.thumbnailKey || undefined,
        subjectId: editing.subjectId || undefined,
        unit: editing.unit || undefined,
        year: editing.year ? Number(editing.year) : undefined,
        semester: editing.semester ? Number(editing.semester) : undefined,
        durationSec: editing.durationSec ? Number(editing.durationSec) : undefined,
        published: !!editing.published,
        materials: (editing.materials ?? []).map((m: any) => ({ name: m.name, key: m.key })),
      };
      await (editing._id ? send(`/videos/${editing._id}`, body, "PATCH") : send("/videos", body));
      toast.success(editing._id ? "Class / PDF updated" : "Class / PDF added");
      setEditing(null);
      qc.invalidateQueries({ queryKey: ["videos"] });
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  const delVideoItem = async (v: any) => {
    const ok = await confirm({ variant: "delete", title: `Delete "${v.title}"?`, confirmLabel: "Delete" });
    if (!ok) return;
    await send(`/videos/${v._id}`, {}, "DELETE");
    toast.success("Material deleted");
    qc.invalidateQueries({ queryKey: ["videos"] });
  };

  const renderStaffRecordingCard = (c: any) => {
    const recs: any[] = [...(c.recordings ?? [])].sort(
      (a, b) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
    );
    const latest = recs[0];
    const homeColId = String(c.collegeId?._id ?? c.collegeId ?? "");
    const homeColName = c.collegeId?.name ?? "Created College";
    const selectedCols = getSelectedCollegesForClass(c);
    const remainingCols = (colleges.data ?? []).filter((col: any) => String(col._id) !== homeColId);
    const selectedStuCount = (c.publishedUserIds ?? []).length;
    const busyPub = pubBusyId === c._id;

    return (
      <div key={c._id} className="card space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-semibold text-base text-zinc-900 dark:text-white">{c.title}</h3>
              <StatusBadge label={c.recordingPublished ? "Published" : "Unpublished"} tone={c.recordingPublished ? "success" : "warning"} />
              {selectedStuCount > 0 && (
                <StatusBadge label={`${selectedStuCount} Selected Student(s)`} tone="indigo" />
              )}
            </div>
            <div className="mt-0.5 text-xs text-zinc-500">
              {c.subject ? `${c.subject} · ` : ""}{c.instructorName || c.instructor?.name || "Instructor"} · Home: <b>{homeColName}</b>
            </div>
          </div>
          {latest?._id && (
            <button
              type="button"
              onClick={() => deleteRecording(c, latest._id)}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
              title="Delete latest recording"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>

        {latest?.url && (
          <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
            <video src={latest.url} controls preload="metadata" className="aspect-video w-full" />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
          <span>Latest: {fmtDate(latest?.recordedAt || c.scheduledAt)} · {fmtTime(latest?.recordedAt || c.scheduledAt)} · {fmtDurSec(latest?.durationSec)}</span>
          <span>{recs.length} clip(s) · {((latest?.sizeBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB</span>
        </div>

        {recs.length > 1 && (
          <div className="space-y-1.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">All Recordings (Newest First)</div>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {recs.map((rec: any, idx: number) => (
                <div key={rec._id || idx} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 dark:bg-zinc-900">
                  <div className="min-w-0 truncate text-zinc-700 dark:text-zinc-200">
                    <span className="font-medium">{idx === 0 ? "Latest Clip" : `Clip #${recs.length - idx}`}</span>
                    {" · "}{fmtDate(rec.recordedAt)} {fmtTime(rec.recordedAt)} · {fmtDurSec(rec.durationSec)}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {rec.url && (
                      <button
                        type="button"
                        onClick={() => setWatchRec({ title: `${c.title} (${idx === 0 ? "Latest" : `Clip #${recs.length - idx}`})`, subtitle: fmtDate(rec.recordedAt), url: rec.url })}
                        className="rounded px-2 py-0.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                      >
                        Play
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => deleteRecording(c, rec._id)}
                      className="rounded p-1 text-zinc-400 hover:text-red-600"
                      title="Delete clip"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
          <div className="flex items-center gap-1.5 font-semibold text-zinc-700 dark:text-zinc-200">
            <Globe2 size={13} className="text-indigo-500" />
            <span>Publish Target Tutor / College Scope</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-xs font-medium text-indigo-800 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
              <input type="checkbox" checked readOnly className="h-3.5 w-3.5 accent-indigo-600" />
              <span>{homeColName}</span>
              <span className="text-[10px] opacity-75">(Default)</span>
            </label>
            {sa && remainingCols.map((col: any) => {
              const checked = selectedCols.includes(String(col._id));
              return (
                <label
                  key={col._id}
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
                    onChange={() => toggleExtraCollege(c, String(col._id))}
                  />
                  <span>{col.name}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
          {c.recordingPublished && (
            <button
              type="button"
              disabled={busyPub}
              onClick={() => publishRecording(c, false)}
              className="btn-ghost text-xs text-red-600"
            >
              Unpublish
            </button>
          )}
          <button
            type="button"
            disabled={busyPub}
            onClick={() => openPublishModal(c)}
            className="btn text-xs"
          >
            <CheckCircle2 size={14} />
            {busyPub ? "Saving…" : c.recordingPublished ? "Update Publish & Students" : "Publish Class Recording"}
          </button>
        </div>
      </div>
    );
  };

  if (videoErr && publishedRecordings.error) return <ErrorBox e={publishedRecordings.error} />;

  const loadingMain = staff ? staffRecordings.isLoading : publishedRecordings.isLoading;

  return (
    <Page
      title="Classes & PDFs"
      subtitle={
        staff
          ? "View already published classes, manage publishing access for recorded classes, and share study PDFs"
          : "Watch published recorded classes and open shared PDFs & study materials"
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {sa && (
            <select
              className="input !w-44 text-xs"
              value={collegeId}
              onChange={e => setCollegeId(e.target.value)}
            >
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          <input
            className="input w-64 text-xs"
            placeholder="Search classes & PDFs…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {staff && (
            <button
              type="button"
              className="btn text-xs"
              onClick={() => setEditing({ title: "", description: "", storageKey: "", thumbnailKey: "", subject: "", unit: "", year: "", semester: "", durationSec: "", published: true, materials: [] })}
            >
              + Add class / PDF
            </button>
          )}
        </div>
      }
    >
      {msg && <div className="rounded-xl bg-slate-100 p-2.5 text-sm dark:bg-slate-800">{msg}</div>}

      {/* Already Published Classes Section */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#111114]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Already Published Classes</h2>
            <p className="text-xs text-zinc-500">
              {staff
                ? "Classes already published to tutors and students. Update target colleges, select students, or unpublish right here."
                : "Published online class recordings available for you to watch."}
            </p>
          </div>
          <StatusBadge label={`${publishedClassesList.length} Published`} tone="success" />
        </div>

        {loadingMain ? (
          <Skeleton h="h-48" />
        ) : !publishedClassesList.length ? (
          <EmptyState
            text={staff ? "No classes have been published yet. Publish a recorded class below or add a class / PDF." : "No published classes available for you yet."}
            icon={Film}
          />
        ) : staff ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {publishedClassesList.map(renderStaffRecordingCard)}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {publishedClassesList.map((c: any) => {
              const recs: any[] = [...(c.recordings ?? [])].sort(
                (a, b) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
              );
              const latest = recs[0];
              return (
                <div key={c._id} className="card flex flex-col justify-between space-y-3">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-semibold text-base text-zinc-900 dark:text-white">{c.title}</h3>
                        <div className="text-xs text-zinc-500">
                          {c.subject || "Recorded Lecture"}{c.collegeId?.name ? ` · ${c.collegeId.name}` : ""}
                        </div>
                      </div>
                      <StatusBadge label="Published" tone="success" />
                    </div>
                    {latest?.url && (
                      <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
                        <video src={latest.url} controls preload="metadata" className="aspect-video w-full" />
                      </div>
                    )}
                    <div className="space-y-0.5 text-xs text-zinc-500">
                      <div><b>Instructor:</b> {c.instructorName || c.instructor?.name || "Faculty"}</div>
                      <div><b>Duration:</b> {fmtDurSec(latest?.durationSec)} · <b>Recorded:</b> {fmtDate(latest?.recordedAt || c.publishedAt)}</div>
                    </div>
                    {recs.length > 1 && (
                      <div className="space-y-1 rounded-lg border border-zinc-200/70 bg-zinc-50 p-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">More Clips (Newest First)</div>
                        {recs.slice(1).map((rec: any, idx: number) => (
                          <div key={rec._id || idx} className="flex items-center justify-between gap-2">
                            <span className="truncate text-zinc-600 dark:text-zinc-300">Clip #{recs.length - 1 - idx} · {fmtDurSec(rec.durationSec)}</span>
                            {rec.url && (
                              <button
                                type="button"
                                className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                                onClick={() => setWatchRec({
                                  title: `${c.title} — Clip #${recs.length - 1 - idx}`,
                                  subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                                  url: rec.url,
                                })}
                              >
                                Watch
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {latest?.url && (
                    <button
                      type="button"
                      className="btn w-full text-xs"
                      onClick={() => setWatchRec({
                        title: c.title,
                        subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                        url: latest.url,
                      })}
                    >
                      <Play size={13} /> Watch Fullscreen Player
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Staff Publishing Class Access (Ready to Publish & Classes Awaiting Recording) */}
      {staff && unpublishedRecordedClasses.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#111114]">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Ready to Publish (Recorded Classes)</h2>
              <p className="text-xs text-zinc-500">
                Select target tutors/colleges and specific students to publish these auto-recorded classes.
              </p>
            </div>
            <StatusBadge label={`${unpublishedRecordedClasses.length} Ready`} tone="warning" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {unpublishedRecordedClasses.map(renderStaffRecordingCard)}
          </div>
        </div>
      )}

      {staff && awaitingClasses.length > 0 && (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#111114]">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">Classes Awaiting Recording ({awaitingClasses.length})</h3>
            <p className="text-xs text-zinc-500">Launch a class in the LMS to auto-record, or upload a recorded video file directly to publish it.</p>
          </div>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {awaitingClasses.map((c: any) => (
              <div key={c._id} className="rounded-xl border border-zinc-200/70 bg-zinc-50/70 p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-sm text-zinc-900 dark:text-white">{c.title}</div>
                    <div className="truncate text-[11px] text-zinc-500">
                      {c.subject ? `${c.subject} · ` : ""}{c.instructorName || "Instructor"} · {c.collegeId?.name || ""}
                    </div>
                  </div>
                  <StatusBadge label={c.status || "Scheduled"} tone={c.status === "live" ? "success" : "info"} />
                </div>
                <div className="text-[11px] text-zinc-500">
                  Scheduled: {fmtDate(c.scheduledAt)} · {fmtTime(c.scheduledAt)}
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Link to={`/class/${c._id}`} className="btn flex-1 justify-center !py-1.5 text-xs">
                    <Video size={13} /> Launch & Record
                  </Link>
                  <label className="btn-ghost cursor-pointer !py-1.5 text-xs">
                    <Upload size={13} />
                    {uploadingForId === c._id ? "Uploading…" : "Upload"}
                    <input
                      type="file"
                      accept="video/webm,video/mp4,video/*"
                      className="hidden"
                      disabled={!!uploadingForId}
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (file) void uploadRecordingFile(c, file);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Study PDFs & Materials added via "+ Add class / PDF" */}
      {videoItems.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#111114]">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Shared PDFs & Class Materials</h2>
              <p className="text-xs text-zinc-500">Documents, PDFs, and study resources added via Add class / PDF.</p>
            </div>
            <StatusBadge label={`${videoItems.length} Item(s)`} tone="indigo" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {videoItems.map((v: any) => {
              const hasVideo = !!v.storageKey?.trim();
              const mats = (v.materials ?? []).filter((m: any) => m.url);
              return (
                <div key={v._id} className="card flex flex-col justify-between space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-sm text-zinc-900 dark:text-white">{v.title}</div>
                        <div className="text-xs text-zinc-500">
                          {v.subject?.name}{v.unit ? ` · ${v.unit}` : ""}{!v.published ? " · Draft" : ""}
                        </div>
                      </div>
                      <StatusBadge label={v.published ? "Published" : "Draft"} tone={v.published ? "success" : "neutral"} />
                    </div>
                    {v.description && <p className="text-xs text-zinc-500 line-clamp-2">{v.description}</p>}
                    {mats.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {mats.map((m: any, idx: number) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setPreviewMat(m)}
                            className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                          >
                            <FileText size={12} /> {m.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
                    {hasVideo && (
                      <button type="button" className="btn !px-3 !py-1.5 text-xs" onClick={() => setPlay(v._id)}>
                        <Play size={13} /> Watch
                      </button>
                    )}
                    {!hasVideo && mats[0] && (
                      <button type="button" className="btn !px-3 !py-1.5 text-xs" onClick={() => setPreviewMat(mats[0])}>
                        <FileText size={13} /> Open PDF
                      </button>
                    )}
                    {staff && (
                      <>
                        <button
                          type="button"
                          className="btn-ghost !px-2.5 !py-1 text-xs"
                          onClick={() => setEditing({ ...v, collegeId: v.collegeId ?? me?.collegeId ?? "", subjectId: v.subjectId?._id ?? v.subjectId ?? "", materials: v.materials ?? [] })}
                        >
                          Edit
                        </button>
                        <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs text-red-600" onClick={() => delVideoItem(v)}>
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Video & Material Preview Modals */}
      {play && <Player id={play} onPreview={m => setPreviewMat(m)} onClose={() => setPlay(null)} />}
      {previewMat && <MaterialModal mat={previewMat} onClose={() => setPreviewMat(null)} />}

      {/* Watch Published Class Recording Fullscreen Modal */}
      {watchRec && (
        <Modal onClose={() => setWatchRec(null)} title={watchRec.title} subtitle={watchRec.subtitle} size="xl">
          <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
            <video src={watchRec.url} controls autoPlay className="max-h-[70vh] w-full" />
          </div>
        </Modal>
      )}

      {/* Publish Recording Modal (with Target College & Universal Student Search) */}
      {publishModalClass && (
        <Modal
          onClose={() => { if (!pubBusyId) setPublishModalClass(null); }}
          title={`Publish Recording — ${publishModalClass.title}`}
          subtitle="Select target colleges/tutors and optionally search & pick specific students."
          size="md"
        >
          <div className="space-y-4">
            <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex items-center gap-1.5 font-semibold text-zinc-700 dark:text-zinc-200">
                <Globe2 size={13} className="text-indigo-500" />
                <span>Tutor / College Scope</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {(() => {
                  const homeColId = String(publishModalClass.collegeId?._id ?? publishModalClass.collegeId ?? "");
                  const homeColName = publishModalClass.collegeId?.name ?? "Created College";
                  const selectedCols = getSelectedCollegesForClass(publishModalClass);
                  const remainingCols = (colleges.data ?? []).filter((col: any) => String(col._id) !== homeColId);
                  return (
                    <>
                      <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-xs font-medium text-indigo-800 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
                        <input type="checkbox" checked readOnly className="h-3.5 w-3.5 accent-indigo-600" />
                        <span>{homeColName}</span>
                        <span className="text-[10px] opacity-75">(Default)</span>
                      </label>
                      {sa && remainingCols.map((col: any) => {
                        const checked = selectedCols.includes(String(col._id));
                        return (
                          <label
                            key={col._id}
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
                              onChange={() => toggleExtraCollege(publishModalClass, String(col._id))}
                            />
                            <span>{col.name}</span>
                          </label>
                        );
                      })}
                    </>
                  );
                })()}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Universal Student Search ({publishUsersSelection.length > 0 ? `${publishUsersSelection.length} selected` : "All eligible students"})
                </label>
                {publishUsersSelection.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPublishUsersSelection([])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Reset to all students
                  </button>
                )}
              </div>
              <p className="text-[11px] text-zinc-500">
                Search by student name, email, roll no, or tutor. Leave unselected to publish to everyone in the selected college(s).
              </p>
              <StudentAssigner
                selected={publishUsersSelection}
                onChange={ids => { setPublishModalError(""); setPublishUsersSelection(ids); }}
                collegeId={sa ? undefined : (publishModalClass.collegeId?._id ?? publishModalClass.collegeId ?? undefined)}
                maxHeight="max-h-56"
              />
            </div>

            {publishModalError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>{publishModalError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={pubBusyId === publishModalClass._id}
                onClick={() => setPublishModalClass(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn text-xs"
                disabled={pubBusyId === publishModalClass._id}
                onClick={() => publishRecording(publishModalClass, true, publishUsersSelection)}
              >
                <CheckCircle2 size={14} />
                {pubBusyId === publishModalClass._id
                  ? "Publishing…"
                  : publishUsersSelection.length > 0
                    ? `Publish to ${publishUsersSelection.length} Student(s)`
                    : "Publish to College(s)"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Keep exact "+ Add class / PDF" modal */}
      {editing && (
        <Modal title={editing._id ? "Edit class / materials" : "Add class / materials"} onClose={() => setEditing(null)}>
          <input className="input" placeholder="Title" value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
          <textarea className="input h-16" placeholder="Description" value={editing.description ?? ""} onChange={e => setEditing({ ...editing, description: e.target.value })} />
          <input className="input" placeholder="Video URL (YouTube, Vimeo, .mp4/.m3u8) — optional if sharing PDFs" value={editing.storageKey ?? ""} onChange={e => setEditing({ ...editing, storageKey: e.target.value })} />
          <input className="input" placeholder="Thumbnail URL or key (optional)" value={editing.thumbnailKey ?? ""} onChange={e => setEditing({ ...editing, thumbnailKey: e.target.value })} />
          {sa && !editing._id && (
            <select className="input" value={editing.collegeId ?? ""} onChange={e => setEditing({ ...editing, collegeId: e.target.value })}>
              <option value="">Select tutor</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          <div className="grid grid-cols-2 gap-2">
            <select className="input col-span-2" value={editing.subjectId ?? ""} onChange={e => setEditing({ ...editing, subjectId: e.target.value })}>
              <option value="">Subject (optional)</option>
              {subjects.data?.map((s: any) => <option key={s._id} value={s._id}>{s.name}</option>)}
            </select>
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

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!editing.published} onChange={e => setEditing({ ...editing, published: e.target.checked })} /> Published
          </label>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn" disabled={uploading} onClick={save}>Save</button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
