export interface AffectedFile {
  path: string;
  content: string;
}

export interface PatchPlan {
  analysis: string;
  patch: string;
  tests: string[];
  confidence: number;
}

export interface PromptInput {
  logs: string;
  affectedFiles: AffectedFile[];
  verifyCommand: string;
}

const MAX_LOG_CHARS = 52000;
const MAX_FILE_CHARS = 14000;
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function compactLogs(logs: string) {
  const cleanLogs = logs.replace(ANSI_PATTERN, "").trim();

  if (cleanLogs.length <= MAX_LOG_CHARS) {
    return cleanLogs;
  }

  const head = cleanLogs.slice(0, 16000);
  const tail = cleanLogs.slice(-36000);
  return `${head}\n\n[... ${cleanLogs.length - head.length - tail.length} log characters omitted ...]\n\n${tail}`;
}

export function extractSignalLines(logs: string, limit = 80) {
  return logs
    .replace(ANSI_PATTERN, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /(error|failed|exception|timeout|cannot find|not found|permission denied|typeerror|referenceerror)/i.test(line))
    .slice(0, limit);
}

export function trimFileContent(content: string) {
  if (content.length <= MAX_FILE_CHARS) {
    return content;
  }

  return `${content.slice(0, MAX_FILE_CHARS)}\n\n/* file truncated for prompt budget */`;
}

export function buildPatchPrompt(input: PromptInput) {
  const signals = extractSignalLines(input.logs, 36);
  const filesBlock = input.affectedFiles
    .map(
      (file) => `--- FILE: ${file.path} ---\n${trimFileContent(file.content)}`,
    )
    .join("\n\n");

  return `You are Codex operating inside a GitHub Action named gh-fix-patcher.

Goal:
Create the smallest safe code patch that fixes this failed CI/CD run.

Rules:
- Return only strict JSON with keys: analysis, patch, tests, confidence.
- patch must be a unified diff that git apply can apply from the repository root.
- Do not invent files that are unrelated to the failure.
- Prefer a narrow, testable fix over a broad refactor.
- Preserve user code style.
- If no safe patch can be inferred, return an empty patch and explain why in analysis.

Verification command:
${input.verifyCommand}

Important signal lines:
${signals.length > 0 ? signals.join("\n") : "No extracted signal lines."}

Logs:
${compactLogs(input.logs)}

Affected files:
${filesBlock || "No affected files were supplied or discovered."}`;
}

export function parsePatchPlan(rawOutput: string): PatchPlan {
  const cleaned = rawOutput
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  const jsonText = firstBrace >= 0 && lastBrace > firstBrace ? cleaned.slice(firstBrace, lastBrace + 1) : cleaned;
  const parsed = JSON.parse(jsonText) as Partial<PatchPlan>;

  return {
    analysis: typeof parsed.analysis === "string" ? parsed.analysis : "No analysis returned.",
    patch: typeof parsed.patch === "string" ? parsed.patch : "",
    tests: Array.isArray(parsed.tests) ? parsed.tests.filter((test): test is string => typeof test === "string") : [],
    confidence:
      typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(100, parsed.confidence))
        : 0,
  };
}
