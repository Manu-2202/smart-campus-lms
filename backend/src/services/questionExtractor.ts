import path from "node:path";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import * as XLSX from "xlsx";

export interface ExtractedOption {
  id: string;
  text: string;
  isCorrect: boolean;
}

export interface ExtractedTestCase {
  input: string;
  expected: string;
  hidden: boolean;
  weight: number;
}

export interface ExtractedQuestion {
  type: "mcq" | "multi" | "truefalse" | "fill" | "short" | "descriptive" | "programming";
  text: string;
  marks: number;
  difficulty: "easy" | "medium" | "hard";
  topic?: string;
  options?: ExtractedOption[];
  answers?: string[];
  testCases?: ExtractedTestCase[];
  needsAnswerReview?: boolean;
}

const VALID_TYPES = new Set([
  "mcq",
  "multi",
  "truefalse",
  "fill",
  "short",
  "descriptive",
  "programming",
]);

function normalizeType(raw?: unknown): ExtractedQuestion["type"] {
  const s = String(raw ?? "").trim().toLowerCase();
  if (["coding", "code", "program", "programming"].includes(s)) return "programming";
  if (["multi", "multiselect", "multiple", "checkbox"].includes(s)) return "multi";
  if (["tf", "truefalse", "true/false", "boolean"].includes(s)) return "truefalse";
  if (["fill", "blank", "fillblank", "fill_in_the_blank"].includes(s)) return "fill";
  if (["short", "aptitude", "numerical", "oneword"].includes(s)) return "short";
  if (["desc", "descriptive", "long", "essay", "subjective"].includes(s)) return "descriptive";
  if (VALID_TYPES.has(s)) return s as ExtractedQuestion["type"];
  return "mcq";
}

function normalizeDifficulty(raw?: unknown): "easy" | "medium" | "hard" {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "easy" || s === "hard") return s;
  return "medium";
}

function stripRtf(input: string): string {
  return input
    .replace(/\\par[d]?\b/g, "\n")
    .replace(/\\line\b/g, "\n")
    .replace(/\\tab\b/g, "\t")
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/\r\n/g, "\n");
}

function stripMarkup(input: string): string {
  return input
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<\/(p|div|li|tr|h[1-6]|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"');
}

function extractPrintableDocText(buf: Buffer): string {
  // Legacy binary .doc files can contain UTF-8/Latin-1 paragraphs or UTF-16LE runs
  const utf8 = buf.toString("utf8");
  if (utf8.trimStart().startsWith("{\\rtf")) return stripRtf(utf8);
  const asciiRuns = buf.toString("latin1").replace(/[^\x09\x0A\x0D\x20-\x7E]/g, " ");
  const cleanedAscii = asciiRuns
    .split(/\r?\n/)
    .map(l => l.replace(/\s{3,}/g, "\n").trim())
    .filter(l => /[a-zA-Z0-9]{2}/.test(l) && !/^(Microsoft Word|Word\.Document|Root Entry|Normal\.dotm|Times New Roman)/i.test(l))
    .join("\n");
  return cleanedAscii;
}

function normalizeStructuredRecord(rec: Record<string, any>): ExtractedQuestion | null {
  const lower: Record<string, any> = {};
  for (const [k, v] of Object.entries(rec)) {
    lower[k.trim().toLowerCase().replace(/[\s_-]+/g, "")] = v;
  }
  const text = String(
    lower.question ?? lower.prompt ?? lower.text ?? lower.title ?? lower.q ?? ""
  ).trim();
  if (!text) return null;

  const marksNum = Number(lower.marks ?? lower.score ?? lower.points ?? 1);
  const marks = Number.isFinite(marksNum) && marksNum > 0 ? marksNum : 1;
  const difficulty = normalizeDifficulty(lower.difficulty ?? lower.level);
  const topic = String(lower.topic ?? lower.subject ?? lower.category ?? "").trim() || undefined;

  const rawOptions: string[] = [];
  if (Array.isArray(rec.options)) {
    for (const o of rec.options) {
      const ot = typeof o === "string" ? o : String(o?.text ?? "").trim();
      if (ot) rawOptions.push(ot);
    }
  } else {
    for (const key of ["optiona", "option1", "a", "opt1", "choice1"]) {
      if (lower[key] != null && String(lower[key]).trim()) { rawOptions.push(String(lower[key]).trim()); break; }
    }
    for (const key of ["optionb", "option2", "b", "opt2", "choice2"]) {
      if (lower[key] != null && String(lower[key]).trim()) { rawOptions.push(String(lower[key]).trim()); break; }
    }
    for (const key of ["optionc", "option3", "c", "opt3", "choice3"]) {
      if (lower[key] != null && String(lower[key]).trim()) { rawOptions.push(String(lower[key]).trim()); break; }
    }
    for (const key of ["optiond", "option4", "d", "opt4", "choice4"]) {
      if (lower[key] != null && String(lower[key]).trim()) { rawOptions.push(String(lower[key]).trim()); break; }
    }
    for (const key of ["optione", "option5", "e", "opt5"]) {
      if (lower[key] != null && String(lower[key]).trim()) { rawOptions.push(String(lower[key]).trim()); break; }
    }
  }

  let type = normalizeType(lower.type ?? lower.questiontype);
  if (!lower.type && !lower.questiontype) {
    if (lower.input !== undefined || lower.expected !== undefined || lower.expectedoutput !== undefined) {
      type = "programming";
    } else if (rawOptions.length >= 2) {
      type = "mcq";
    } else if (["true", "false"].includes(String(lower.answer ?? lower.correct ?? "").trim().toLowerCase())) {
      type = "truefalse";
    } else if (lower.answer != null && String(lower.answer).trim()) {
      type = "short";
    } else {
      type = "descriptive";
    }
  }

  const ansRaw = String(
    lower.answer ?? lower.correct ?? lower.correctanswer ?? lower.correctoption ?? lower.key ?? ""
  ).trim();

  if (type === "programming") {
    const input = String(lower.input ?? lower.sampleinput ?? "").trim();
    const expected = String(lower.expected ?? lower.expectedoutput ?? lower.output ?? ansRaw ?? "OK").trim();
    return {
      type: "programming",
      text,
      marks,
      difficulty,
      topic,
      testCases: [{ input, expected, hidden: false, weight: 1 }],
    };
  }

  if (type === "truefalse") {
    const isFalse = /^f(alse)?$/i.test(ansRaw);
    return {
      type: "truefalse",
      text,
      marks,
      difficulty,
      topic,
      options: [
        { id: "t", text: "True", isCorrect: !isFalse },
        { id: "f", text: "False", isCorrect: isFalse },
      ],
      needsAnswerReview: !ansRaw,
    };
  }

  if (type === "fill" || type === "short") {
    const answers = Array.isArray(rec.answers)
      ? rec.answers.map((x: any) => String(x).trim()).filter(Boolean)
      : ansRaw
        ? ansRaw.split(/[|;]/).map(x => x.trim()).filter(Boolean)
        : [];
    return {
      type,
      text,
      marks,
      difficulty,
      topic,
      answers: answers.length ? answers : ["Answer"],
      needsAnswerReview: !answers.length,
    };
  }

  if (type === "descriptive") {
    return { type: "descriptive", text, marks, difficulty, topic };
  }

  // MCQ / Multi
  const options: ExtractedOption[] = rawOptions.length
    ? rawOptions.map((txt, idx) => ({ id: `o${idx + 1}`, text: txt, isCorrect: false }))
    : Array.isArray(rec.options)
      ? rec.options.map((o: any, idx: number) => ({
          id: `o${idx + 1}`,
          text: String(o?.text ?? o ?? "").trim(),
          isCorrect: !!o?.isCorrect,
        })).filter(o => o.text)
      : [];

  if (options.length >= 2) {
    const hasExplicitFlag = options.some(o => o.isCorrect);
    if (!hasExplicitFlag && ansRaw) {
      const tokens = ansRaw.split(/[,;&|/]+/).map(t => t.trim()).filter(Boolean);
      for (const tok of tokens) {
        const letterMatch = tok.match(/^(?:option\s*)?([A-Ea-e])$/i);
        const numMatch = tok.match(/^(?:option\s*)?([1-5])$/);
        if (letterMatch) {
          const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
          if (options[idx]) options[idx].isCorrect = true;
        } else if (numMatch) {
          const idx = Number(numMatch[1]) - 1;
          if (options[idx]) options[idx].isCorrect = true;
        } else {
          const matched = options.find(o => o.text.toLowerCase() === tok.toLowerCase());
          if (matched) matched.isCorrect = true;
        }
      }
    }
    const anyCorrect = options.some(o => o.isCorrect);
    if (!anyCorrect) options[0].isCorrect = true;
    const correctCount = options.filter(o => o.isCorrect).length;
    return {
      type: correctCount > 1 ? "multi" : "mcq",
      text,
      marks,
      difficulty,
      topic,
      options,
      needsAnswerReview: !anyCorrect && !hasExplicitFlag,
    };
  }

  return {
    type: "descriptive",
    text,
    marks,
    difficulty,
    topic,
  };
}

function splitInlineOptions(line: string): string[] | null {
  // Matches e.g.: "A) Foo  B) Bar  C) Baz  D) Qux" or "(a) Foo (b) Bar (c) Baz (d) Qux"
  const re = /(?:^|\s)(?:\(?([A-Ea-e])[).:\]]|\(([a-e])\))\s+/g;
  const matches = [...line.matchAll(re)];
  if (matches.length < 2) return null;
  const out: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? line.length) : line.length;
    const txt = line.slice(start, end).trim();
    if (txt) out.push(txt);
  }
  return out.length >= 2 ? out : null;
}

function cleanOptionText(raw: string): { text: string; markedCorrect: boolean } {
  let markedCorrect = false;
  let text = raw.trim();
  if (/^\*\s*/.test(text) || /\s*\*$/.test(text) || /\[(correct|ans|right)\]|\((correct|ans|right)\)|✓|✔/i.test(text)) {
    markedCorrect = true;
    text = text
      .replace(/^\*\s*/, "")
      .replace(/\s*\*$/, "")
      .replace(/\[(correct|ans|right)\]|\((correct|ans|right)\)|✓|✔/gi, "")
      .trim();
  }
  return { text, markedCorrect };
}

function applyAnswerToken(options: ExtractedOption[], ansRaw: string): boolean {
  if (!ansRaw.trim() || !options.length) return false;
  const tokens = ansRaw.split(/[,;&|/]+|\band\b/i).map(t => t.trim()).filter(Boolean);
  let matchedAny = false;
  for (const tok of tokens) {
    const cleanTok = tok.replace(/^[(\[]|[)\].:]$/g, "").trim();
    const letterMatch = cleanTok.match(/^(?:option|opt|choice)?\s*([A-Ea-e])$/i);
    const numMatch = cleanTok.match(/^(?:option|opt|choice)?\s*([1-5])$/);
    if (letterMatch) {
      const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
      if (options[idx]) { options[idx].isCorrect = true; matchedAny = true; }
    } else if (numMatch) {
      const idx = Number(numMatch[1]) - 1;
      if (options[idx]) { options[idx].isCorrect = true; matchedAny = true; }
    } else {
      const byPrefix = options.find(o => o.text.toLowerCase() === cleanTok.toLowerCase() || o.text.toLowerCase().includes(cleanTok.toLowerCase()));
      if (byPrefix) { byPrefix.isCorrect = true; matchedAny = true; }
    }
  }
  return matchedAny;
}

const UNSUPPORTED_BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".ico", ".tiff",
  ".mp3", ".wav", ".ogg", ".flac", ".aac", ".mp4", ".webm", ".avi", ".mov", ".mkv",
  ".zip", ".rar", ".7z", ".tar", ".gz", ".exe", ".dll", ".so", ".bin", ".apk", ".iso",
]);

const QUESTION_CUE_RX = /(\?|_____|\b(what|which|who|whom|whose|when|where|why|how|explain|describe|define|calculate|compute|find|solve|prove|write|implement|differentiate|compare|list|state|derive|evaluate|convert|design|analyze)\b)/i;

export function parseQuestionsFromText(rawText: string): ExtractedQuestion[] {
  const normalized = rawText
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u00A0/g, " ");

  const allLines = normalized.split("\n").map(l => l.trim()).filter(l => l.length > 0);
  if (!allLines.length) return [];

  // Extract trailing Answer Key map if present (e.g. "Answer Key", "1. B", "2) C")
  const answerKeyMap = new Map<string, string>();
  let mainLines = allLines;
  const keyHeaderIdx = allLines.findIndex(l => /^(?:answer\s*key|answers|correct\s*answers?)\s*:?$/i.test(l));
  if (keyHeaderIdx >= 0 && keyHeaderIdx >= Math.floor(allLines.length * 0.35)) {
    const keyLines = allLines.slice(keyHeaderIdx + 1);
    mainLines = allLines.slice(0, keyHeaderIdx);
    const pairRx = /(?:^|\s)(?:Q\.?\s*)?(\d+)\s*[.):\-–]\s*([A-Ea-e1-5](?:\s*,\s*[A-Ea-e1-5])*|True|False|[A-Za-z0-9_ .-]{1,40})(?=\s+(?:Q\.?\s*)?\d+\s*[.):\-–]|$)/gi;
    for (const kl of keyLines) {
      for (const m of kl.matchAll(pairRx)) {
        answerKeyMap.set(m[1], m[2].trim());
      }
    }
  }

  // Group lines into question blocks
  const qStartRx = /^(?:(?:Question|Ques|Q)\.?\s*(\d+)|(\d+))\s*[.):\-–]\s+(.+)$/i;
  const qHeaderOnlyRx = /^(?:Question|Ques|Q)\.?\s*(\d+)\s*[:.)\-–]?\s*$/i;
  const qExplicitPrefixRx = /^(?:Question|Ques|Q)\.?\s*\d+/i;
  const blocks: { num?: string; explicitPrefix?: boolean; lines: string[] }[] = [];

  for (let i = 0; i < mainLines.length; i++) {
    const line = mainLines[i];
    const m1 = line.match(qStartRx);
    if (m1) {
      const qNum = m1[1] || m1[2];
      const qBody = m1[3].trim();
      blocks.push({ num: qNum, explicitPrefix: qExplicitPrefixRx.test(line), lines: [qBody] });
      continue;
    }
    const m2 = line.match(qHeaderOnlyRx);
    if (m2) {
      blocks.push({ num: m2[1], explicitPrefix: true, lines: [] });
      continue;
    }
    if (blocks.length > 0) {
      blocks[blocks.length - 1].lines.push(line);
    }
  }

  // Fallback for unnumbered files: group by blank lines in raw normalized text
  if (!blocks.length) {
    const paras = normalized.split(/\n\s*\n+/).map(p => p.split("\n").map(x => x.trim()).filter(Boolean)).filter(p => p.length > 0);
    for (let i = 0; i < paras.length; i++) {
      blocks.push({ num: String(i + 1), explicitPrefix: false, lines: paras[i] });
    }
  }

  const optLineRx = /^(?:\(?([A-Ea-e])[).:\]]|\[([A-Ea-e])\]|([A-Ea-e])\s*[-–])\s+(.+)$/;
  const ansLineRx = /^(?:Ans(?:wer)?|Correct(?:\s+Answer|\s+Option)?|Key|Solution)\s*[:=\-–]\s*(.+)$/i;
  const marksTagRx = /(?:\[\s*Marks?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*\]|\(\s*(\d+(?:\.\d+)?)\s*(?:marks?|pts?|points?|m)\s*\)|^Marks?\s*[:=]\s*(\d+(?:\.\d+)?)$)/i;
  const diffTagRx = /\b(easy|medium|hard)\b/i;

  const results: ExtractedQuestion[] = [];

  for (const blk of blocks) {
    if (!blk.lines.length) continue;
    const promptLines: string[] = [];
    const options: ExtractedOption[] = [];
    let ansText = "";
    let explicitType: ExtractedQuestion["type"] | undefined;
    let marks = 1;
    let hasExplicitMarks = false;
    let difficulty: "easy" | "medium" | "hard" = "medium";
    let topic: string | undefined;
    let codingInput: string | undefined;
    let codingExpected: string | undefined;
    let sawOptions = false;

    for (const rawLine of blk.lines) {
      let line = rawLine;

      // Extract inline metadata tags like [Marks: 2], (5 marks)
      const mm = line.match(marksTagRx);
      if (mm) {
        const parsedM = Number(mm[1] || mm[2] || mm[3]);
        if (Number.isFinite(parsedM) && parsedM > 0) { marks = parsedM; hasExplicitMarks = true; }
        line = line.replace(marksTagRx, "").trim();
        if (!line) continue;
      }

      const typeM = line.match(/^(?:Type|Category)\s*[:=]\s*(.+)$/i);
      if (typeM) { explicitType = normalizeType(typeM[1]); continue; }

      const topicM = line.match(/^(?:Topic|Subject|Module)\s*[:=]\s*(.+)$/i);
      if (topicM) { topic = topicM[1].trim(); continue; }

      const diffM = line.match(/^Difficulty\s*[:=]\s*(.+)$/i);
      if (diffM) { difficulty = normalizeDifficulty(diffM[1]); continue; }

      const inM = line.match(/^(?:Sample\s+)?Input(?:\s*\(stdin\))?\s*[:=]\s*(.*)$/i);
      if (inM) { codingInput = inM[1].trim(); continue; }

      const outM = line.match(/^(?:Sample\s+|Expected\s+)?Output(?:\s*\(stdout\))?\s*[:=]\s*(.+)$/i);
      if (outM) { codingExpected = outM[1].trim(); continue; }

      const ansM = line.match(ansLineRx);
      if (ansM) { ansText = ansM[1].trim(); continue; }

      // Inline multiple options on a single line
      const inlineOpts = splitInlineOptions(line);
      if (inlineOpts) {
        sawOptions = true;
        for (const rawOpt of inlineOpts) {
          const { text, markedCorrect } = cleanOptionText(rawOpt);
          if (text) options.push({ id: `o${options.length + 1}`, text, isCorrect: markedCorrect });
        }
        continue;
      }

      const optM = line.match(optLineRx);
      if (optM) {
        sawOptions = true;
        const { text, markedCorrect } = cleanOptionText(optM[4]);
        if (text) options.push({ id: `o${options.length + 1}`, text, isCorrect: markedCorrect });
        continue;
      }

      // Line attached to prompt if options haven't started yet
      if (!sawOptions) {
        const inlineDiff = line.match(/\[(Easy|Medium|Hard)\]/i);
        if (inlineDiff) {
          difficulty = normalizeDifficulty(inlineDiff[1]);
          line = line.replace(inlineDiff[0], "").trim();
        }
        if (line) promptLines.push(line);
      } else if (options.length > 0) {
        // Multi-line continuation of last option
        options[options.length - 1].text = `${options[options.length - 1].text} ${line}`.trim();
      }
    }

    const text = promptLines.join(" ").trim();
    if (!text || text.length < 3) continue;

    if (!ansText && blk.num && answerKeyMap.has(blk.num)) {
      ansText = answerKeyMap.get(blk.num)!;
    }

    // Coding detection
    if (explicitType === "programming" || codingExpected !== undefined) {
      results.push({
        type: "programming",
        text,
        marks,
        difficulty: diffTagRx.test(text) ? normalizeDifficulty(text.match(diffTagRx)?.[1]) : difficulty,
        topic,
        testCases: [{ input: codingInput ?? "", expected: codingExpected || ansText || "OK", hidden: false, weight: 1 }],
      });
      continue;
    }

    // True/False detection
    if (
      explicitType === "truefalse" ||
      (options.length === 2 && options.every(o => /^(true|false)$/i.test(o.text))) ||
      (!options.length && /^(true|false)$/i.test(ansText))
    ) {
      const isFalse = /^f(alse)?$/i.test(ansText);
      results.push({
        type: "truefalse",
        text,
        marks,
        difficulty,
        topic,
        options: [
          { id: "t", text: "True", isCorrect: !isFalse },
          { id: "f", text: "False", isCorrect: isFalse },
        ],
        needsAnswerReview: !ansText && !options.some(o => o.isCorrect),
      });
      continue;
    }

    // MCQ / Multi-select
    if (options.length >= 2) {
      let hasExplicitAnswer = options.some(o => o.isCorrect);
      if (ansText && !hasExplicitAnswer) {
        hasExplicitAnswer = applyAnswerToken(options, ansText);
      } else if (ansText && hasExplicitAnswer) {
        applyAnswerToken(options, ansText);
      }
      if (!options.some(o => o.isCorrect)) options[0].isCorrect = true;
      const correctCount = options.filter(o => o.isCorrect).length;
      results.push({
        type: explicitType === "multi" || correctCount > 1 ? "multi" : "mcq",
        text,
        marks,
        difficulty,
        topic,
        options,
        needsAnswerReview: !hasExplicitAnswer,
      });
      continue;
    }

    // Short / Fill / Descriptive fallback
    if (explicitType === "fill" || explicitType === "short" || (ansText && explicitType !== "descriptive")) {
      const type = explicitType === "fill" || /_{3,}/.test(text) ? "fill" : "short";
      const answers = ansText ? ansText.split(/[|;]/).map(s => s.trim()).filter(Boolean) : ["Answer"];
      results.push({
        type,
        text,
        marks,
        difficulty,
        topic,
        answers,
        needsAnswerReview: !ansText,
      });
      continue;
    }

    results.push({
      type: "descriptive",
      text,
      marks,
      difficulty,
      topic,
    });
    // Ensure a fallback descriptive block actually matches a question signal rather than arbitrary prose
    const last = results[results.length - 1];
    const hasQuestionSignal = !!(
      blk.explicitPrefix ||
      explicitType ||
      hasExplicitMarks ||
      QUESTION_CUE_RX.test(text)
    );
    if (!hasQuestionSignal) results.pop();
  }

  return results;
}

export async function extractQuestionsFromBuffer(buf: Buffer, filename: string): Promise<{
  fileType: string;
  rawTextLength: number;
  questions: ExtractedQuestion[];
}> {
  const ext = path.extname(filename || "").toLowerCase();
  if (UNSUPPORTED_BINARY_EXTS.has(ext)) {
    throw new Error("Invalid document");
  }

  // 1. JSON array / { questions: [...] }
  if (ext === ".json") {
    let parsed: any;
    try {
      parsed = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new Error("Invalid document");
    }
    const list: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.questions) ? parsed.questions : [];
    const questions = list.map(normalizeStructuredRecord).filter(Boolean) as ExtractedQuestion[];
    if (!questions.length) throw new Error("Invalid document");
    return { fileType: "JSON", rawTextLength: buf.length, questions };
  }

  // 2. Spreadsheets (.xlsx, .xls, .csv, .ods)
  if ([".xlsx", ".xls", ".csv", ".ods"].includes(ext)) {
    let wb: XLSX.WorkBook;
    try {
      wb = XLSX.read(buf, { type: "buffer" });
    } catch {
      throw new Error("Invalid document");
    }
    const structured: ExtractedQuestion[] = [];
    const textChunks: string[] = [];

    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, { defval: "" });
      for (const r of rows) {
        const q = normalizeStructuredRecord(r);
        if (q) structured.push(q);
      }
      const csvText = XLSX.utils.sheet_to_csv(sheet);
      if (csvText) textChunks.push(csvText);
    }

    if (structured.length > 0) {
      return { fileType: ext.replace(".", "").toUpperCase(), rawTextLength: textChunks.join("\n").length, questions: structured };
    }
    const rawText = textChunks.join("\n");
    const questions = parseQuestionsFromText(rawText);
    if (!questions.length) throw new Error("Invalid document");
    return { fileType: ext.replace(".", "").toUpperCase(), rawTextLength: rawText.length, questions };
  }

  // 3. PDF
  if (ext === ".pdf") {
    const parser = new PDFParse({ data: buf });
    try {
      const result = await parser.getText();
      const rawText = result?.text ?? "";
      const questions = parseQuestionsFromText(rawText);
      if (!questions.length) throw new Error("Invalid document");
      return { fileType: "PDF", rawTextLength: rawText.length, questions };
    } catch {
      throw new Error("Invalid document");
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  // 4. Word .docx
  if (ext === ".docx") {
    try {
      const res = await mammoth.extractRawText({ buffer: buf });
      const rawText = res.value ?? "";
      const questions = parseQuestionsFromText(rawText);
      if (!questions.length) throw new Error("Invalid document");
      return { fileType: "Word (.docx)", rawTextLength: rawText.length, questions };
    } catch {
      throw new Error("Invalid document");
    }
  }

  // 5. Legacy Word .doc
  if (ext === ".doc") {
    const rawText = extractPrintableDocText(buf);
    const questions = parseQuestionsFromText(rawText);
    if (!questions.length) throw new Error("Invalid document");
    return { fileType: "Word (.doc)", rawTextLength: rawText.length, questions };
  }

  // 6. RTF
  if (ext === ".rtf") {
    const rawText = stripRtf(buf.toString("utf8"));
    const questions = parseQuestionsFromText(rawText);
    if (!questions.length) throw new Error("Invalid document");
    return { fileType: "RTF", rawTextLength: rawText.length, questions };
  }

  // 7. HTML / XML
  if ([".html", ".htm", ".xml"].includes(ext)) {
    const rawText = stripMarkup(buf.toString("utf8"));
    const questions = parseQuestionsFromText(rawText);
    if (!questions.length) throw new Error("Invalid document");
    return { fileType: ext.replace(".", "").toUpperCase(), rawTextLength: rawText.length, questions };
  }

  // 8. Any text / markdown / unknown document fallback (reject binary files)
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  let nonTextBytes = 0;
  for (const b of sample) {
    if (b === 0 || (b < 32 && b !== 9 && b !== 10 && b !== 13)) nonTextBytes += 1;
  }
  if (sample.length > 0 && nonTextBytes / sample.length > 0.15) {
    throw new Error("Invalid document");
  }

  const utf8 = buf.toString("utf8");
  const clean = utf8.trimStart().startsWith("{\\rtf")
    ? stripRtf(utf8)
    : /<html|<body|<p>/i.test(utf8.slice(0, 500))
      ? stripMarkup(utf8)
      : utf8.replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, " ");

  const questions = parseQuestionsFromText(clean);
  if (!questions.length) throw new Error("Invalid document");
  return {
    fileType: ext ? ext.replace(".", "").toUpperCase() : "TEXT",
    rawTextLength: clean.length,
    questions,
  };
}
