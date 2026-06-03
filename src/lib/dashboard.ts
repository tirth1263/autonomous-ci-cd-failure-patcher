import type { IncidentRecord, IncidentStatus, PatchStage, Severity } from "../types";

const ERROR_PATTERNS = [
  /error/i,
  /failed/i,
  /exception/i,
  /timeout/i,
  /cannot find/i,
  /firebase/i,
  /permission denied/i,
  /typeerror/i,
  /referenceerror/i,
];

export const statusLabels: Record<IncidentStatus, string> = {
  failed: "Failed",
  analyzing: "Analyzing",
  patching: "Patching",
  testing: "Testing",
  "pr-ready": "PR Ready",
  closed: "Closed",
};

export const statusRank: Record<IncidentStatus, number> = {
  failed: 1,
  analyzing: 2,
  patching: 3,
  testing: 4,
  "pr-ready": 5,
  closed: 6,
};

export function timestampMillis(value: unknown): number {
  if (!value || typeof value !== "object") {
    return 0;
  }

  if ("toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  if ("seconds" in value && typeof value.seconds === "number") {
    return value.seconds * 1000;
  }

  return 0;
}

export function formatTime(value: unknown): string {
  const millis = timestampMillis(value);

  if (!millis) {
    return "just now";
  }

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(millis));
}

export function summarizeLog(log: string): {
  failureType: string;
  severity: Severity;
  signals: string[];
  summary: string;
} {
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const signals = lines.filter((line) => ERROR_PATTERNS.some((pattern) => pattern.test(line))).slice(0, 8);
  const lowered = log.toLowerCase();

  let failureType = "Build failure";
  if (lowered.includes("firebase") || lowered.includes("firestore") || lowered.includes("emulator")) {
    failureType = "Firebase integration";
  } else if (lowered.includes("vitest") || lowered.includes("jest") || lowered.includes("expect(")) {
    failureType = "Test failure";
  } else if (lowered.includes("eslint") || lowered.includes("lint")) {
    failureType = "Static analysis";
  } else if (lowered.includes("npm") || lowered.includes("dependency") || lowered.includes("package")) {
    failureType = "Dependency failure";
  } else if (lowered.includes("deploy") || lowered.includes("hosting")) {
    failureType = "Deployment failure";
  }

  let severity: Severity = "medium";
  if (lowered.includes("production") || lowered.includes("deploy failed") || lowered.includes("permission denied")) {
    severity = "critical";
  } else if (signals.length >= 5 || lowered.includes("timeout")) {
    severity = "high";
  } else if (signals.length <= 1) {
    severity = "low";
  }

  return {
    failureType,
    severity,
    signals,
    summary: signals[0] ?? lines[0] ?? "Failure log captured and queued for autonomous triage.",
  };
}

export function buildPatchSummary(incident: IncidentRecord): string {
  const topSignal = incident.signals[0] ?? incident.logExcerpt.split(/\r?\n/).find(Boolean) ?? "No signal line found.";
  const files =
    incident.affectedFiles.length > 0 ? incident.affectedFiles.slice(0, 3).join(", ") : "the changed files";

  return `Codex patch plan targets ${files}. Primary signal: ${topSignal}`;
}

export function initialPatchStages(): PatchStage[] {
  return [
    { label: "Log intake", state: "done" },
    { label: "Codex analysis", state: "running" },
    { label: "Patch synthesis", state: "queued" },
    { label: "Firebase sandbox", state: "queued" },
    { label: "Pull request", state: "queued" },
  ];
}

export function patchingStages(): PatchStage[] {
  return [
    { label: "Log intake", state: "done" },
    { label: "Codex analysis", state: "done" },
    { label: "Patch synthesis", state: "running" },
    { label: "Firebase sandbox", state: "queued" },
    { label: "Pull request", state: "queued" },
  ];
}

export function testingStages(): PatchStage[] {
  return [
    { label: "Log intake", state: "done" },
    { label: "Codex analysis", state: "done" },
    { label: "Patch synthesis", state: "done" },
    { label: "Firebase sandbox", state: "running" },
    { label: "Pull request", state: "queued" },
  ];
}

export function readyStages(): PatchStage[] {
  return [
    { label: "Log intake", state: "done" },
    { label: "Codex analysis", state: "done" },
    { label: "Patch synthesis", state: "done" },
    { label: "Firebase sandbox", state: "done" },
    { label: "Pull request", state: "done" },
  ];
}
