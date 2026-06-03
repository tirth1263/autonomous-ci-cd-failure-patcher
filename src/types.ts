import type { Timestamp } from "firebase/firestore";

export type ThemeMode = "default" | "light" | "dark";

export type IncidentStatus =
  | "failed"
  | "analyzing"
  | "patching"
  | "testing"
  | "pr-ready"
  | "closed";

export type PatchStatus =
  | "analyzing"
  | "patching"
  | "testing"
  | "pr-ready"
  | "needs-review";

export type Severity = "low" | "medium" | "high" | "critical";

export interface RepositoryRecord {
  id: string;
  ownerUid: string;
  name: string;
  provider: "github";
  defaultBranch: string;
  productionWorkflow: string;
  verifyCommand: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface IncidentRecord {
  id: string;
  ownerUid: string;
  repoId: string;
  repoName: string;
  workflowName: string;
  workflowUrl: string;
  branch: string;
  status: IncidentStatus;
  severity: Severity;
  failureType: string;
  logExcerpt: string;
  logDownloadUrl?: string;
  affectedFiles: string[];
  verifyCommand: string;
  signals: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface PatchStage {
  label: string;
  state: "done" | "running" | "queued";
}

export interface PatchRecord {
  id: string;
  ownerUid: string;
  incidentId: string;
  repoName: string;
  status: PatchStatus;
  branchName: string;
  prUrl: string;
  confidence: number;
  summary: string;
  verification: string;
  stages: PatchStage[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}
