import * as core from "@actions/core";
import * as github from "@actions/github";
import AdmZip from "adm-zip";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import OpenAI from "openai";
import { buildPatchPrompt, parsePatchPlan, trimFileContent, type AffectedFile, type PatchPlan } from "./patching";

interface ShellResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface ActionInputs {
  githubToken: string;
  openAiApiKey: string;
  model: string;
  failureLogPath: string;
  affectedPaths: string[];
  verifyCommand: string;
  baseBranch: string;
  branchPrefix: string;
  firebaseProjectId: string;
  useFirebaseEmulators: boolean;
  dryRun: boolean;
  maxFiles: number;
  prTitle: string;
}

async function run() {
  const inputs = readInputs();
  const octokit = github.getOctokit(inputs.githubToken);
  const { owner, repo } = github.context.repo;
  const logs = await loadFailureLogs(inputs, octokit, owner, repo);
  const affectedFiles = collectAffectedFiles(inputs);

  core.info(`Loaded ${logs.length} log characters and ${affectedFiles.length} affected files.`);

  const plan = await askCodexForPatch(inputs, logs, affectedFiles);
  core.setOutput("analysis", plan.analysis);
  core.setOutput("confidence", String(plan.confidence));

  if (!plan.patch.trim()) {
    throw new Error(`Codex did not return a patch. Analysis: ${plan.analysis}`);
  }

  applyPatch(plan.patch);
  const verification = verifyPatch(inputs);

  if (verification.status !== 0) {
    core.error(verification.stdout);
    core.error(verification.stderr);
    throw new Error(`Verification failed with exit code ${verification.status}.`);
  }

  if (inputs.dryRun) {
    core.info("Dry run enabled; patch applied and verified without creating a pull request.");
    return;
  }

  const branchName = createBranchName(inputs, github.context.runId);
  const prUrl = await commitPushAndOpenPullRequest({
    analysis: plan.analysis,
    baseBranch: inputs.baseBranch,
    branchName,
    confidence: plan.confidence,
    octokit,
    owner,
    prTitle: inputs.prTitle,
    repo,
    tests: plan.tests,
    verification,
  });

  core.setOutput("branch", branchName);
  core.setOutput("pull-request-url", prUrl);
}

function readInputs(): ActionInputs {
  const affectedPaths = core
    .getInput("affected-paths")
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    githubToken: core.getInput("github-token", { required: true }),
    openAiApiKey: core.getInput("openai-api-key", { required: true }),
    model: core.getInput("model") || "gpt-5",
    failureLogPath: core.getInput("failure-log-path"),
    affectedPaths,
    verifyCommand: core.getInput("verify-command") || "npm test",
    baseBranch:
      core.getInput("base-branch") ||
      github.context.payload.workflow_run?.head_branch ||
      github.context.payload.repository?.default_branch ||
      "main",
    branchPrefix: core.getInput("branch-prefix") || "gh-fix-patcher",
    firebaseProjectId: core.getInput("firebase-project-id"),
    useFirebaseEmulators: core.getBooleanInput("use-firebase-emulators"),
    dryRun: core.getBooleanInput("dry-run"),
    maxFiles: Number.parseInt(core.getInput("max-files") || "18", 10),
    prTitle: core.getInput("pr-title") || "fix: autonomous CI/CD failure patch",
  };
}

async function loadFailureLogs(
  inputs: ActionInputs,
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
) {
  if (inputs.failureLogPath) {
    const absolutePath = path.resolve(inputs.failureLogPath);
    core.info(`Reading failure logs from ${absolutePath}`);
    return fs.readFileSync(absolutePath, "utf8");
  }

  const workflowRunId = github.context.payload.workflow_run?.id;

  if (workflowRunId) {
    core.info(`Downloading logs for workflow_run ${workflowRunId}`);
    const response = await octokit.rest.actions.downloadWorkflowRunLogs({
      owner,
      repo,
      run_id: workflowRunId,
    });
    const zip = new AdmZip(toBuffer(response.data));
    return zip
      .getEntries()
      .filter((entry) => !entry.isDirectory)
      .map((entry) => `--- ${entry.entryName} ---\n${entry.getData().toString("utf8")}`)
      .join("\n\n");
  }

  const fallbackPath = path.join(process.cwd(), "failure.log");

  if (fs.existsSync(fallbackPath)) {
    core.info("Reading fallback failure.log from repository root.");
    return fs.readFileSync(fallbackPath, "utf8");
  }

  throw new Error("No failure logs found. Provide failure-log-path or trigger this action from workflow_run.");
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }

  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer);
  }

  if (typeof data === "string") {
    return Buffer.from(data);
  }

  throw new Error("Unsupported workflow log payload returned by GitHub.");
}

function collectAffectedFiles(inputs: ActionInputs): AffectedFile[] {
  const paths = inputs.affectedPaths.length > 0 ? inputs.affectedPaths : discoverChangedFiles(inputs.baseBranch);
  const uniquePaths = [...new Set(paths)].slice(0, inputs.maxFiles);

  return uniquePaths
    .filter((filePath) => fs.existsSync(filePath) && fs.statSync(filePath).isFile())
    .map((filePath) => ({
      path: filePath,
      content: trimFileContent(fs.readFileSync(filePath, "utf8")),
    }));
}

function discoverChangedFiles(baseBranch: string) {
  try {
    execFileSync("git", ["fetch", "origin", baseBranch, "--depth=1"], { stdio: "ignore" });
  } catch {
    core.warning(`Could not fetch origin/${baseBranch}; using local git diff context.`);
  }

  const candidates = [
    ["diff", "--name-only", `origin/${baseBranch}...HEAD`],
    ["diff", "--name-only", "HEAD~1..HEAD"],
    ["ls-files", "src", "app", "pages", "components", "lib", "functions"],
  ];

  for (const args of candidates) {
    try {
      const output = execFileSync("git", args, { encoding: "utf8" });
      const files = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((filePath) => !filePath.includes("node_modules/") && !filePath.includes("dist/"));

      if (files.length > 0) {
        return files;
      }
    } catch {
      continue;
    }
  }

  return [];
}

async function askCodexForPatch(inputs: ActionInputs, logs: string, affectedFiles: AffectedFile[]): Promise<PatchPlan> {
  const client = new OpenAI({ apiKey: inputs.openAiApiKey });
  const prompt = buildPatchPrompt({
    logs,
    affectedFiles,
    verifyCommand: inputs.verifyCommand,
  });

  core.info(`Requesting patch from ${inputs.model}.`);
  const response = await client.responses.create({
    model: inputs.model,
    input: [
      {
        role: "system",
        content:
          "You are Codex in an autonomous CI repair workflow. Respond with valid JSON only and include a git-apply compatible unified diff.",
      },
      {
        role: "user",
        content: prompt,
      },
    ],
  });

  return parsePatchPlan(response.output_text ?? "");
}

function applyPatch(patch: string) {
  const patchPath = path.join(os.tmpdir(), `gh-fix-patcher-${Date.now()}.patch`);
  fs.writeFileSync(patchPath, patch, "utf8");

  try {
    execFileSync("git", ["apply", "--whitespace=fix", patchPath], { stdio: "inherit" });
  } catch (error) {
    throw new Error(`Patch could not be applied with git apply: ${String(error)}`, { cause: error });
  } finally {
    fs.rmSync(patchPath, { force: true });
  }
}

function verifyPatch(inputs: ActionInputs): ShellResult {
  const command =
    inputs.useFirebaseEmulators && fs.existsSync("firebase.json")
      ? buildFirebaseEmulatorCommand(inputs.verifyCommand, inputs.firebaseProjectId)
      : inputs.verifyCommand;

  core.info(`Running verification command: ${command}`);
  return runShell(command);
}

function buildFirebaseEmulatorCommand(verifyCommand: string, firebaseProjectId: string) {
  const projectPart = firebaseProjectId ? ` --project ${shellQuote(firebaseProjectId)}` : "";
  return `firebase emulators:exec${projectPart} ${shellQuote(verifyCommand)}`;
}

function runShell(command: string): ShellResult {
  const shell = process.platform === "win32" ? "powershell.exe" : "bash";
  const args = process.platform === "win32" ? ["-NoProfile", "-Command", command] : ["-lc", command];
  const result = spawnSync(shell, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    env: process.env,
    maxBuffer: 1024 * 1024 * 16,
  });

  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function shellQuote(value: string) {
  if (process.platform === "win32") {
    return `"${value.replaceAll('"', '`"')}"`;
  }

  return `'${value.replaceAll("'", "'\\''")}'`;
}

function createBranchName(inputs: ActionInputs, runId: number) {
  return `${inputs.branchPrefix}/${runId}-${Date.now().toString(36)}`.replace(/[^a-zA-Z0-9/_-]/g, "-");
}

async function commitPushAndOpenPullRequest({
  analysis,
  baseBranch,
  branchName,
  confidence,
  octokit,
  owner,
  prTitle,
  repo,
  tests,
  verification,
}: {
  analysis: string;
  baseBranch: string;
  branchName: string;
  confidence: number;
  octokit: ReturnType<typeof github.getOctokit>;
  owner: string;
  prTitle: string;
  repo: string;
  tests: string[];
  verification: ShellResult;
}) {
  const status = execFileSync("git", ["status", "--short"], { encoding: "utf8" });

  if (!status.trim()) {
    throw new Error("Patch applied cleanly but produced no working tree changes.");
  }

  execFileSync("git", ["config", "user.name", "gh-fix-patcher[bot]"], { stdio: "inherit" });
  execFileSync("git", ["config", "user.email", "github-actions[bot]@users.noreply.github.com"], { stdio: "inherit" });
  execFileSync("git", ["checkout", "-B", branchName], { stdio: "inherit" });
  execFileSync("git", ["add", "-A"], { stdio: "inherit" });
  execFileSync("git", ["commit", "-m", prTitle], { stdio: "inherit" });
  execFileSync("git", ["push", "--set-upstream", "origin", branchName], { stdio: "inherit" });

  const body = [
    "## Autonomous CI/CD Failure Patch",
    "",
    analysis,
    "",
    `Confidence: ${confidence}%`,
    "",
    "### Verification",
    "",
    `Command exited with ${verification.status}.`,
    "",
    "```text",
    `${verification.stdout.slice(-3000)}${verification.stderr ? `\n${verification.stderr.slice(-2000)}` : ""}`,
    "```",
    "",
    tests.length > 0 ? `Suggested tests: ${tests.join(", ")}` : "Suggested tests: verification command above.",
  ].join("\n");

  const pullRequest = await octokit.rest.pulls.create({
    owner,
    repo,
    title: prTitle,
    head: branchName,
    base: baseBranch,
    body,
  });

  core.info(`Opened pull request: ${pullRequest.data.html_url}`);
  return pullRequest.data.html_url;
}

void run().catch((error: Error) => {
  core.setFailed(error.message);
});
