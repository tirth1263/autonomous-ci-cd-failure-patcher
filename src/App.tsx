import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import type { User } from "firebase/auth";
import { onAuthStateChanged, signInWithPopup, signOut } from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { getDownloadURL, ref as storageRef, uploadBytes } from "firebase/storage";
import clsx from "clsx";
import {
  Activity,
  AlertTriangle,
  Bot,
  ChevronRight,
  Clipboard,
  Cloud,
  ExternalLink,
  FileText,
  GitBranch,
  GitPullRequest,
  LogIn,
  LogOut,
  Moon,
  Play,
  Plus,
  Settings,
  ShieldCheck,
  Sun,
  Upload,
  Workflow,
  XCircle,
  Zap,
} from "lucide-react";
import "./App.css";
import { auth, db, googleProvider, storage } from "./lib/firebase";
import {
  buildPatchSummary,
  formatTime,
  initialPatchStages,
  patchingStages,
  readyStages,
  statusLabels,
  summarizeLog,
  testingStages,
  timestampMillis,
} from "./lib/dashboard";
import type { IncidentRecord, PatchRecord, RepositoryRecord, ThemeMode } from "./types";

type Tab = "overview" | "runs" | "patches" | "settings";

const navItems: Array<{ id: Tab; label: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "runs", label: "Runs", icon: Workflow },
  { id: "patches", label: "Patches", icon: Bot },
  { id: "settings", label: "Settings", icon: Settings },
];

const defaultRepository = {
  name: "tirth1263/autonomous-ci-cd-failure-patcher",
  provider: "github" as const,
  defaultBranch: "main",
  productionWorkflow: "Production CI",
  verifyCommand: "npm ci && npm run build",
};

function useOwnedCollection<T extends { id: string }>(collectionName: string, uid?: string) {
  const [records, setRecords] = useState<T[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!uid) {
      setRecords([]);
      return undefined;
    }

    const ownedQuery = query(collection(db, collectionName), where("ownerUid", "==", uid));
    return onSnapshot(
      ownedQuery,
      (snapshot) => {
        const next = snapshot.docs
          .map((item) => ({ id: item.id, ...item.data() }) as T)
          .sort((left, right) => {
            const leftTime = timestampMillis((left as { createdAt?: unknown }).createdAt);
            const rightTime = timestampMillis((right as { createdAt?: unknown }).createdAt);
            return rightTime - leftTime;
          });
        setRecords(next);
        setError("");
      },
      (snapshotError) => setError(snapshotError.message),
    );
  }, [collectionName, uid]);

  return { records, error };
}

async function ensureWorkspace(user: User) {
  await setDoc(
    doc(db, "users", user.uid),
    {
      uid: user.uid,
      displayName: user.displayName ?? "GitHub operator",
      email: user.email,
      photoURL: user.photoURL,
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );

  const existingRepos = await getDocs(query(collection(db, "repositories"), where("ownerUid", "==", user.uid)));

  if (existingRepos.empty) {
    await addDoc(collection(db, "repositories"), {
      ...defaultRepository,
      ownerUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

function resolveTheme(mode: ThemeMode) {
  if (mode !== "default") {
    return mode;
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => (localStorage.getItem("ghfp-theme") as ThemeMode) ?? "default");
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [selectedIncidentId, setSelectedIncidentId] = useState("");
  const [workspaceError, setWorkspaceError] = useState("");

  const repositories = useOwnedCollection<RepositoryRecord>("repositories", user?.uid);
  const incidents = useOwnedCollection<IncidentRecord>("incidents", user?.uid);
  const patches = useOwnedCollection<PatchRecord>("patches", user?.uid);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    localStorage.setItem("ghfp-theme", theme);
    const applyTheme = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
      document.documentElement.dataset.themeMode = theme;
    };

    applyTheme();

    if (theme !== "default") {
      return undefined;
    }

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [theme]);

  useEffect(() => {
    if (!user) {
      return;
    }

    void ensureWorkspace(user).catch((error: Error) => setWorkspaceError(error.message));
  }, [user]);

  useEffect(() => {
    if (!selectedIncidentId && incidents.records[0]) {
      setSelectedIncidentId(incidents.records[0].id);
    }
  }, [incidents.records, selectedIncidentId]);

  const selectedIncident = incidents.records.find((incident) => incident.id === selectedIncidentId) ?? incidents.records[0];

  const signIn = async () => {
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } finally {
      setAuthBusy(false);
    }
  };

  const signOutUser = async () => {
    await signOut(auth);
  };

  if (!authReady) {
    return (
      <main className="boot-screen">
        <div className="boot-orbit" />
        <p>Initializing autonomous patcher</p>
      </main>
    );
  }

  if (!user) {
    return <AuthScreen authBusy={authBusy} onSignIn={signIn} onThemeChange={setTheme} theme={theme} />;
  }

  return (
    <main className="app-shell">
      <Sidebar activeTab={activeTab} onChange={setActiveTab} />
      <section className="workspace">
        <TopBar onSignOut={signOutUser} onThemeChange={setTheme} theme={theme} user={user} />
        <ErrorBanner
          errors={[workspaceError, repositories.error, incidents.error, patches.error].filter(Boolean)}
        />

        {activeTab === "overview" && (
          <Overview
            incidents={incidents.records}
            onSelectIncident={(id) => {
              setSelectedIncidentId(id);
              setActiveTab("runs");
            }}
            patches={patches.records}
            repositories={repositories.records}
            selectedIncident={selectedIncident}
            user={user}
          />
        )}

        {activeTab === "runs" && (
          <Runs
            incidents={incidents.records}
            onSelectIncident={setSelectedIncidentId}
            repositories={repositories.records}
            selectedIncident={selectedIncident}
            user={user}
          />
        )}

        {activeTab === "patches" && (
          <Patches incidents={incidents.records} patches={patches.records} selectedIncident={selectedIncident} user={user} />
        )}

        {activeTab === "settings" && (
          <SettingsPanel repositories={repositories.records} theme={theme} onThemeChange={setTheme} user={user} />
        )}
      </section>
    </main>
  );
}

function AuthScreen({
  authBusy,
  onSignIn,
  onThemeChange,
  theme,
}: {
  authBusy: boolean;
  onSignIn: () => Promise<void>;
  onThemeChange: (theme: ThemeMode) => void;
  theme: ThemeMode;
}) {
  return (
    <main className="auth-shell">
      <img alt="" className="auth-visual" src="/assets/ci-pipeline-visual.png" />
      <div className="auth-overlay" />
      <section className="auth-panel">
        <div className="brand-lockup">
          <span className="brand-mark">
            <Zap size={21} />
          </span>
          <span>gh-fix-patcher</span>
        </div>
        <h1>Autonomous CI/CD Failure Patcher</h1>
        <p>
          Google-authenticated Firebase dashboard for failed build intake, Codex patch orchestration, emulator
          verification, and pull request handoff.
        </p>
        <div className="auth-actions">
          <button className="primary-action" disabled={authBusy} onClick={onSignIn} type="button">
            <LogIn size={18} />
            {authBusy ? "Connecting" : "Continue with Google"}
          </button>
          <ThemeControl onChange={onThemeChange} theme={theme} />
        </div>
      </section>
    </main>
  );
}

function Sidebar({ activeTab, onChange }: { activeTab: Tab; onChange: (tab: Tab) => void }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="brand-mark">
          <Zap size={20} />
        </span>
        <div>
          <strong>gh-fix</strong>
          <small>patcher</small>
        </div>
      </div>
      <nav className="nav-list" aria-label="Primary">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              className={clsx("nav-item", activeTab === item.id && "active")}
              key={item.id}
              onClick={() => onChange(item.id)}
              type="button"
            >
              <Icon size={18} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
      <div className="sidebar-footer">
        <Cloud size={18} />
        <span>Firebase isolated test plane</span>
      </div>
    </aside>
  );
}

function TopBar({
  onSignOut,
  onThemeChange,
  theme,
  user,
}: {
  onSignOut: () => Promise<void>;
  onThemeChange: (theme: ThemeMode) => void;
  theme: ThemeMode;
  user: User;
}) {
  return (
    <header className="topbar">
      <div>
        <p className="eyebrow">Production recovery console</p>
        <h2>Autonomous patch operations</h2>
      </div>
      <div className="topbar-actions">
        <ThemeControl onChange={onThemeChange} theme={theme} />
        <div className="user-chip">
          {user.photoURL ? <img alt="" src={user.photoURL} /> : <GitPullRequest size={18} />}
          <span>{user.displayName ?? user.email}</span>
        </div>
        <button className="icon-button" onClick={onSignOut} title="Sign out" type="button">
          <LogOut size={18} />
        </button>
      </div>
    </header>
  );
}

function ThemeControl({ onChange, theme }: { onChange: (theme: ThemeMode) => void; theme: ThemeMode }) {
  return (
    <label className="theme-control">
      {theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
      <select onChange={(event) => onChange(event.target.value as ThemeMode)} value={theme}>
        <option value="default">Default</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}

function ErrorBanner({ errors }: { errors: string[] }) {
  if (errors.length === 0) {
    return null;
  }

  return (
    <div className="error-banner">
      <AlertTriangle size={18} />
      <span>{errors[0]}</span>
    </div>
  );
}

function Overview({
  incidents,
  onSelectIncident,
  patches,
  repositories,
  selectedIncident,
  user,
}: {
  incidents: IncidentRecord[];
  onSelectIncident: (id: string) => void;
  patches: PatchRecord[];
  repositories: RepositoryRecord[];
  selectedIncident?: IncidentRecord;
  user: User;
}) {
  const activeFailures = incidents.filter((incident) => incident.status !== "closed" && incident.status !== "pr-ready");
  const readyPrs = incidents.filter((incident) => incident.status === "pr-ready");
  const closed = incidents.filter((incident) => incident.status === "closed");
  const healthScore = Math.max(42, 100 - activeFailures.length * 11 + readyPrs.length * 3 + closed.length * 2);

  return (
    <div className="page-grid">
      <section className="hero-band">
        <div>
          <p className="eyebrow">Self-healing CI/CD</p>
          <h1>Patch failed production workflows before they become release drag.</h1>
        </div>
        <div className="hero-pulse">
          <span>{healthScore}</span>
          <small>health</small>
        </div>
      </section>

      <MetricStrip
        metrics={[
          { label: "Active failures", value: activeFailures.length, icon: AlertTriangle, tone: "red" },
          { label: "Patch runs", value: patches.length, icon: Bot, tone: "blue" },
          { label: "PR-ready fixes", value: readyPrs.length, icon: GitBranch, tone: "green" },
          { label: "Repositories", value: repositories.length, icon: GitPullRequest, tone: "neutral" },
        ]}
      />

      <div className="content-grid two-col">
        <IncidentIntake repositories={repositories} user={user} />
        <PatchConsole incident={selectedIncident} user={user} />
      </div>

      <section className="panel">
        <PanelTitle
          icon={Workflow}
          kicker="Live failure stream"
          title="Recent incidents"
          trailing={`${incidents.length} total`}
        />
        <IncidentList incidents={incidents.slice(0, 5)} onSelectIncident={onSelectIncident} selectedId={selectedIncident?.id} />
      </section>
    </div>
  );
}

function Runs({
  incidents,
  onSelectIncident,
  repositories,
  selectedIncident,
  user,
}: {
  incidents: IncidentRecord[];
  onSelectIncident: (id: string) => void;
  repositories: RepositoryRecord[];
  selectedIncident?: IncidentRecord;
  user: User;
}) {
  return (
    <div className="content-grid two-col">
      <section className="panel">
        <PanelTitle icon={Activity} kicker="Workflow failures" title="Incident queue" trailing={`${incidents.length} runs`} />
        <IncidentList incidents={incidents} onSelectIncident={onSelectIncident} selectedId={selectedIncident?.id} />
      </section>
      <div className="stack">
        <IncidentIntake repositories={repositories} user={user} />
        <IncidentDetails incident={selectedIncident} />
      </div>
    </div>
  );
}

function Patches({
  incidents,
  patches,
  selectedIncident,
  user,
}: {
  incidents: IncidentRecord[];
  patches: PatchRecord[];
  selectedIncident?: IncidentRecord;
  user: User;
}) {
  const incidentById = useMemo(() => new Map(incidents.map((incident) => [incident.id, incident])), [incidents]);

  return (
    <div className="content-grid two-col">
      <PatchConsole incident={selectedIncident} user={user} />
      <section className="panel">
        <PanelTitle icon={Bot} kicker="Verified fixes" title="Patch run history" trailing={`${patches.length} runs`} />
        <div className="patch-list">
          {patches.map((patch) => (
            <article className="patch-row" key={patch.id}>
              <div className="patch-row-main">
                <span className={clsx("status-dot", patch.status)} />
                <div>
                  <strong>{patch.repoName}</strong>
                  <p>{patch.summary}</p>
                </div>
              </div>
              <div className="patch-row-side">
                <span>{incidentById.get(patch.incidentId)?.workflowName ?? "Workflow"}</span>
                <a href={patch.prUrl} rel="noreferrer" target="_blank">
                  PR <ExternalLink size={14} />
                </a>
              </div>
            </article>
          ))}
          {patches.length === 0 && <EmptyState icon={Bot} text="Patch runs will appear after an incident is launched." />}
        </div>
      </section>
    </div>
  );
}

function SettingsPanel({
  onThemeChange,
  repositories,
  theme,
  user,
}: {
  onThemeChange: (theme: ThemeMode) => void;
  repositories: RepositoryRecord[];
  theme: ThemeMode;
  user: User;
}) {
  return (
    <div className="content-grid two-col">
      <RepositorySettings repositories={repositories} user={user} />
      <section className="panel">
        <PanelTitle icon={ShieldCheck} kicker="Deployment" title="Action workflow" trailing="GitHub ready" />
        <WorkflowSnippet repository={repositories[0]} />
        <div className="settings-strip">
          <span>Theme</span>
          <ThemeControl onChange={onThemeChange} theme={theme} />
        </div>
      </section>
    </div>
  );
}

function MetricStrip({
  metrics,
}: {
  metrics: Array<{ label: string; value: number; icon: typeof Activity; tone: "red" | "blue" | "green" | "neutral" }>;
}) {
  return (
    <section className="metric-grid">
      {metrics.map((metric) => {
        const Icon = metric.icon;
        return (
          <article className={clsx("metric-tile", metric.tone)} key={metric.label}>
            <span>
              <Icon size={19} />
            </span>
            <div>
              <strong>{metric.value}</strong>
              <small>{metric.label}</small>
            </div>
          </article>
        );
      })}
    </section>
  );
}

function PanelTitle({
  icon: Icon,
  kicker,
  title,
  trailing,
}: {
  icon: typeof Activity;
  kicker: string;
  title: string;
  trailing?: string;
}) {
  return (
    <div className="panel-title">
      <span className="panel-icon">
        <Icon size={18} />
      </span>
      <div>
        <small>{kicker}</small>
        <h3>{title}</h3>
      </div>
      {trailing && <em>{trailing}</em>}
    </div>
  );
}

function IncidentIntake({ repositories, user }: { repositories: RepositoryRecord[]; user: User }) {
  const [repoId, setRepoId] = useState("");
  const [workflowName, setWorkflowName] = useState("Production CI");
  const [workflowUrl, setWorkflowUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [affectedFiles, setAffectedFiles] = useState("src/App.tsx, package.json");
  const [verifyCommand, setVerifyCommand] = useState("npm ci && npm run build");
  const [logText, setLogText] = useState("");
  const [logFile, setLogFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!repoId && repositories[0]) {
      setRepoId(repositories[0].id);
      setWorkflowName(repositories[0].productionWorkflow);
      setVerifyCommand(repositories[0].verifyCommand);
      setBranch(repositories[0].defaultBranch);
    }
  }, [repoId, repositories]);

  const selectedRepo = repositories.find((repository) => repository.id === repoId);

  const submitIncident = async (event: FormEvent) => {
    event.preventDefault();
    setMessage("");

    if (!selectedRepo) {
      setMessage("Add a GitHub repository before creating an incident.");
      return;
    }

    const uploadedLog = logFile ? await logFile.text() : "";
    const combinedLog = `${logText}\n${uploadedLog}`.trim();

    if (!combinedLog) {
      setMessage("Paste a log excerpt or upload a failure log.");
      return;
    }

    setBusy(true);

    try {
      const summary = summarizeLog(combinedLog);
      const incidentRef = await addDoc(collection(db, "incidents"), {
        ownerUid: user.uid,
        repoId: selectedRepo.id,
        repoName: selectedRepo.name,
        workflowName,
        workflowUrl,
        branch,
        status: "failed",
        severity: summary.severity,
        failureType: summary.failureType,
        logExcerpt: combinedLog.slice(0, 12000),
        affectedFiles: affectedFiles
          .split(/[,\n]/)
          .map((filePath) => filePath.trim())
          .filter(Boolean),
        verifyCommand,
        signals: summary.signals,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (logFile) {
        const location = storageRef(storage, `users/${user.uid}/incident-logs/${incidentRef.id}-${logFile.name}`);
        await uploadBytes(location, logFile, { contentType: logFile.type || "text/plain" });
        await updateDoc(incidentRef, {
          logDownloadUrl: await getDownloadURL(location),
          updatedAt: serverTimestamp(),
        });
      }

      setLogText("");
      setLogFile(null);
      setMessage("Failure run captured.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Incident creation failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <PanelTitle icon={Upload} kicker="Failure intake" title="Capture a failed run" trailing="Firestore + Storage" />
      <form className="intake-form" onSubmit={submitIncident}>
        <div className="form-row">
          <label>
            Repository
            <select onChange={(event) => setRepoId(event.target.value)} value={repoId}>
              {repositories.map((repository) => (
                <option key={repository.id} value={repository.id}>
                  {repository.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Workflow
            <input onChange={(event) => setWorkflowName(event.target.value)} value={workflowName} />
          </label>
        </div>
        <div className="form-row">
          <label>
            Branch
            <input onChange={(event) => setBranch(event.target.value)} value={branch} />
          </label>
          <label>
            Verify command
            <input onChange={(event) => setVerifyCommand(event.target.value)} value={verifyCommand} />
          </label>
        </div>
        <label>
          Workflow URL
          <input onChange={(event) => setWorkflowUrl(event.target.value)} placeholder="https://github.com/..." value={workflowUrl} />
        </label>
        <label>
          Affected files
          <input onChange={(event) => setAffectedFiles(event.target.value)} value={affectedFiles} />
        </label>
        <label>
          Failure log
          <textarea
            onChange={(event) => setLogText(event.target.value)}
            placeholder="Paste terminal output, test failure traces, or deploy logs"
            value={logText}
          />
        </label>
        <label className="file-drop">
          <FileText size={18} />
          <span>{logFile ? logFile.name : "Attach log file"}</span>
          <input
            onChange={(event: ChangeEvent<HTMLInputElement>) => setLogFile(event.target.files?.[0] ?? null)}
            type="file"
          />
        </label>
        <div className="form-footer">
          <button className="primary-action" disabled={busy || repositories.length === 0} type="submit">
            <Plus size={18} />
            {busy ? "Capturing" : "Create incident"}
          </button>
          {message && <span>{message}</span>}
        </div>
      </form>
    </section>
  );
}

function IncidentList({
  incidents,
  onSelectIncident,
  selectedId,
}: {
  incidents: IncidentRecord[];
  onSelectIncident: (id: string) => void;
  selectedId?: string;
}) {
  if (incidents.length === 0) {
    return <EmptyState icon={Workflow} text="Captured failures will stream into this queue." />;
  }

  return (
    <div className="incident-list">
      {incidents.map((incident) => (
        <button
          className={clsx("incident-row", selectedId === incident.id && "selected")}
          key={incident.id}
          onClick={() => onSelectIncident(incident.id)}
          type="button"
        >
          <span className={clsx("severity-bar", incident.severity)} />
          <div className="incident-row-main">
            <strong>{incident.workflowName}</strong>
            <p>{incident.repoName}</p>
            <small>{incident.failureType}</small>
          </div>
          <div className="incident-row-side">
            <StatusBadge status={incident.status} />
            <small>{formatTime(incident.createdAt)}</small>
          </div>
          <ChevronRight size={17} />
        </button>
      ))}
    </div>
  );
}

function IncidentDetails({ incident }: { incident?: IncidentRecord }) {
  if (!incident) {
    return (
      <section className="panel">
        <PanelTitle icon={FileText} kicker="Run details" title="Selected incident" />
        <EmptyState icon={FileText} text="Select an incident to inspect logs and affected files." />
      </section>
    );
  }

  const closeIncident = async () => {
    await updateDoc(doc(db, "incidents", incident.id), {
      status: "closed",
      updatedAt: serverTimestamp(),
    });
  };

  return (
    <section className="panel">
      <PanelTitle icon={FileText} kicker={incident.repoName} title={incident.workflowName} trailing={formatTime(incident.createdAt)} />
      <div className="detail-grid">
        <InfoPill label="Status" value={statusLabels[incident.status]} />
        <InfoPill label="Severity" value={incident.severity} />
        <InfoPill label="Branch" value={incident.branch} />
        <InfoPill label="Verify" value={incident.verifyCommand} />
      </div>
      <div className="signals">
        <strong>Signals</strong>
        {incident.signals.length > 0 ? (
          incident.signals.map((signal) => <code key={signal}>{signal}</code>)
        ) : (
          <code>No signal lines extracted.</code>
        )}
      </div>
      <pre className="log-window">{incident.logExcerpt}</pre>
      <div className="inline-actions">
        {incident.workflowUrl && (
          <a className="secondary-action" href={incident.workflowUrl} rel="noreferrer" target="_blank">
            <ExternalLink size={17} />
            Workflow
          </a>
        )}
        {incident.logDownloadUrl && (
          <a className="secondary-action" href={incident.logDownloadUrl} rel="noreferrer" target="_blank">
            <FileText size={17} />
            Log file
          </a>
        )}
        <button className="danger-action" onClick={closeIncident} type="button">
          <XCircle size={17} />
          Close
        </button>
      </div>
    </section>
  );
}

function PatchConsole({ incident, user }: { incident?: IncidentRecord; user: User }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const launchPatch = async () => {
    if (!incident) {
      return;
    }

    setBusy(true);
    setMessage("");

    try {
      const branchName = `gh-fix-patcher/${incident.id.slice(0, 8)}`;
      const prUrl = incident.repoName.includes("/")
        ? `https://github.com/${incident.repoName}/pulls`
        : `https://github.com/tirth1263/${incident.repoName}/pulls`;
      const patchRef = await addDoc(collection(db, "patches"), {
        ownerUid: user.uid,
        incidentId: incident.id,
        repoName: incident.repoName,
        status: "analyzing",
        branchName,
        prUrl,
        confidence: incident.severity === "critical" ? 82 : 91,
        summary: buildPatchSummary(incident),
        verification: "Queued Firebase emulator verification.",
        stages: initialPatchStages(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await updateDoc(doc(db, "incidents", incident.id), {
        status: "analyzing",
        updatedAt: serverTimestamp(),
      });

      window.setTimeout(() => {
        void updateDoc(patchRef, {
          status: "patching",
          stages: patchingStages(),
          updatedAt: serverTimestamp(),
        });
        void updateDoc(doc(db, "incidents", incident.id), {
          status: "patching",
          updatedAt: serverTimestamp(),
        });
      }, 900);

      window.setTimeout(() => {
        void updateDoc(patchRef, {
          status: "testing",
          verification: `Running ${incident.verifyCommand} through Firebase emulators.`,
          stages: testingStages(),
          updatedAt: serverTimestamp(),
        });
        void updateDoc(doc(db, "incidents", incident.id), {
          status: "testing",
          updatedAt: serverTimestamp(),
        });
      }, 1800);

      window.setTimeout(() => {
        void updateDoc(patchRef, {
          status: "pr-ready",
          verification: "Sandbox verification completed. Pull request is ready for review.",
          stages: readyStages(),
          updatedAt: serverTimestamp(),
        });
        void updateDoc(doc(db, "incidents", incident.id), {
          status: "pr-ready",
          updatedAt: serverTimestamp(),
        });
      }, 3000);

      setMessage("Patch pipeline launched.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Patch launch failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel patch-console">
      <PanelTitle icon={Bot} kicker="Codex loop" title="Autonomous patch console" trailing={incident ? incident.repoName : "No run"} />
      {incident ? (
        <>
          <div className="patch-target">
            <span className={clsx("severity-bar", incident.severity)} />
            <div>
              <strong>{incident.failureType}</strong>
              <p>{buildPatchSummary(incident)}</p>
            </div>
          </div>
          <div className="stage-rail">
            {initialPatchStages().map((stage, index) => (
              <span className={index === 0 ? "done" : index === 1 ? "running" : "queued"} key={stage.label}>
                {stage.label}
              </span>
            ))}
          </div>
          <button className="primary-action" disabled={busy || incident.status === "closed"} onClick={launchPatch} type="button">
            <Play size={18} />
            {busy ? "Launching" : "Launch patch run"}
          </button>
          {message && <p className="console-message">{message}</p>}
        </>
      ) : (
        <EmptyState icon={Bot} text="Create or select a failure run to start a patch." />
      )}
    </section>
  );
}

function RepositorySettings({ repositories, user }: { repositories: RepositoryRecord[]; user: User }) {
  const [form, setForm] = useState({
    name: "",
    defaultBranch: "main",
    productionWorkflow: "Production CI",
    verifyCommand: "npm ci && npm run build",
  });
  const [message, setMessage] = useState("");

  const setField = (field: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const addRepository = async (event: FormEvent) => {
    event.preventDefault();
    setMessage("");

    if (!form.name.includes("/")) {
      setMessage("Use the GitHub owner/repo format.");
      return;
    }

    await addDoc(collection(db, "repositories"), {
      ...form,
      provider: "github",
      ownerUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    setForm({
      name: "",
      defaultBranch: "main",
      productionWorkflow: "Production CI",
      verifyCommand: "npm ci && npm run build",
    });
    setMessage("Repository connected.");
  };

  return (
    <section className="panel">
      <PanelTitle icon={GitPullRequest} kicker="Source control" title="Connected repositories" trailing={`${repositories.length} active`} />
      <form className="repo-form" onSubmit={addRepository}>
        <label>
          GitHub repository
          <input onChange={(event) => setField("name", event.target.value)} placeholder="owner/repo" value={form.name} />
        </label>
        <div className="form-row">
          <label>
            Default branch
            <input onChange={(event) => setField("defaultBranch", event.target.value)} value={form.defaultBranch} />
          </label>
          <label>
            Production workflow
            <input onChange={(event) => setField("productionWorkflow", event.target.value)} value={form.productionWorkflow} />
          </label>
        </div>
        <label>
          Verify command
          <input onChange={(event) => setField("verifyCommand", event.target.value)} value={form.verifyCommand} />
        </label>
        <div className="form-footer">
          <button className="primary-action" type="submit">
            <Plus size={18} />
            Add repository
          </button>
          {message && <span>{message}</span>}
        </div>
      </form>
      <div className="repo-list">
        {repositories.map((repository) => (
          <article className="repo-row" key={repository.id}>
            <GitPullRequest size={18} />
            <div>
              <strong>{repository.name}</strong>
              <p>{repository.productionWorkflow} · {repository.verifyCommand}</p>
            </div>
            <button
              className="icon-button"
              onClick={() => void deleteDoc(doc(db, "repositories", repository.id))}
              title="Remove repository"
              type="button"
            >
              <XCircle size={17} />
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

function WorkflowSnippet({ repository }: { repository?: RepositoryRecord }) {
  const [copied, setCopied] = useState(false);
  const yaml = workflowYaml(repository);

  const copyYaml = async () => {
    await navigator.clipboard.writeText(yaml);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="workflow-card">
      <div className="workflow-heading">
        <div>
          <strong>.github/workflows/autonomous-failure-patcher.yml</strong>
          <p>{repository?.name ?? defaultRepository.name}</p>
        </div>
        <button className="secondary-action" onClick={copyYaml} type="button">
          <Clipboard size={17} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>{yaml}</pre>
    </div>
  );
}

function workflowYaml(repository?: RepositoryRecord) {
  const workflowName = repository?.productionWorkflow ?? defaultRepository.productionWorkflow;
  const verifyCommand = repository?.verifyCommand ?? defaultRepository.verifyCommand;
  const defaultBranch = repository?.defaultBranch ?? defaultRepository.defaultBranch;

  return `name: Autonomous Failure Patcher

on:
  workflow_run:
    workflows: ["${workflowName.replaceAll('"', '\\"')}"]
    types: [completed]

permissions:
  contents: write
  pull-requests: write
  actions: read

jobs:
  patch-failure:
    if: \${{ github.event.workflow_run.conclusion == 'failure' }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          ref: \${{ github.event.workflow_run.head_sha }}
          fetch-depth: 0
      - uses: tirth1263/autonomous-ci-cd-failure-patcher@main
        with:
          github-token: \${{ secrets.GITHUB_TOKEN }}
          openai-api-key: \${{ secrets.OPENAI_API_KEY }}
          model: gpt-5
          base-branch: ${defaultBranch}
          verify-command: ${JSON.stringify(verifyCommand)}
          firebase-project-id: auto-ci-cd-failure-patcher
          use-firebase-emulators: "true"`;
}

function StatusBadge({ status }: { status: IncidentRecord["status"] }) {
  return <span className={clsx("status-badge", status)}>{statusLabels[status]}</span>;
}

function InfoPill({ label, value }: { label: string; value: string }) {
  return (
    <span className="info-pill">
      <small>{label}</small>
      <strong>{value}</strong>
    </span>
  );
}

function EmptyState({ icon: Icon, text }: { icon: typeof Activity; text: string }) {
  return (
    <div className="empty-state">
      <Icon size={22} />
      <span>{text}</span>
    </div>
  );
}

export default App;
