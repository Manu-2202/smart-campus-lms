import { useQuery } from "@tanstack/react-query";
import { get } from "../lib/api";
import { Empty, ErrorBox, Modal, Skeleton, fmt } from "./ui";

export function QuestionPaperModal({ examId, onClose }: { examId: string; onClose: () => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["exam-paper", examId], queryFn: () => get(`/examinations/${examId}/paper`) });

  return (
    <Modal title={data ? `Question Paper — ${data.title}` : "Question Paper"} onClose={onClose}>
      {isLoading ? <Skeleton h="h-40" /> : error ? <ErrorBox e={error} /> : !data ? null : (
        <div className="max-h-[70vh] space-y-3 overflow-auto pr-1 text-sm">
          <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
            <div><b>Schedule:</b> {fmt(data.startTime)} → {fmt(data.endTime)} · {data.durationMin} min · Total marks: {(data.questions ?? []).reduce((s: number, q: any) => s + Number(q.marks || 0), 0)} · Pass marks: {data.passMarks}</div>
            <div><b>Department:</b> {data.departmentId?.name ?? "All"} · <b>Questions:</b> {data.questions?.length ?? 0}</div>
          </div>
          {!data.questions?.length ? <Empty text="No questions added to this paper yet" /> : data.questions.map((q: any, idx: number) => (
            <div key={q._id} className="rounded-xl border p-3 space-y-2 dark:border-slate-800">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span><b>Q{idx + 1}.</b> [{q.type.toUpperCase()}] · {q.difficulty}</span>
                <span>{q.marks} mark(s)</span>
              </div>
              <p className="whitespace-pre-wrap font-medium">{q.text}</p>
              {q.options?.length > 0 && (
                <ul className="space-y-1 text-xs">
                  {q.options.map((o: any) => (
                    <li key={o.id} className={o.isCorrect ? "font-semibold text-green-700 dark:text-green-400" : "text-slate-600 dark:text-slate-300"}>
                      {o.isCorrect ? "✓ " : "• "}{o.text}
                    </li>
                  ))}
                </ul>
              )}
              {q.answers?.length > 0 && <div className="text-xs text-green-700 dark:text-green-400">Accepted answers: {q.answers.join(" | ")}</div>}
              {q.type === "programming" && (
                <div className="space-y-2 text-xs">
                  {q.starterCode && Object.keys(q.starterCode).length > 0 && (
                    <div className="rounded-lg bg-slate-900 p-2 font-mono text-[11px] text-slate-200 overflow-x-auto">
                      <div className="text-slate-400 mb-1">Custom driver code ({Object.keys(q.starterCode).join(", ")}):</div>
                      <pre>{Object.entries(q.starterCode).map(([k, v]) => `// ${k}\n${v}`).join("\n")}</pre>
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-600 dark:text-slate-300">Test cases ({q.testCases?.length ?? 0}):</div>
                    {(q.testCases ?? []).map((t: any, i: number) => (
                      <div key={i} className="rounded bg-slate-50 px-2 py-1 font-mono text-[11px] dark:bg-slate-800/60">
                        #{i + 1} ({t.hidden ? "Hidden" : "Sample"}, w={t.weight ?? 1}): in={JSON.stringify(t.input)} → out={JSON.stringify(t.expected)}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
