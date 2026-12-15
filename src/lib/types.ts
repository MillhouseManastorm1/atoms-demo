/**
 * Wire types shared by the M1 route handlers and the workspace client.
 *
 * Blueprint v4.1 §3.1 / §3.2. Everything here is JSON-serialisable: timestamps
 * travel as ISO strings so the browser never has to reinterpret a Date.
 */

export type ProjectMode = 'engineer' | 'team';
export type VersionSource = 'ai' | 'manual' | 'restore' | 'remix' | 'seed';
export type MessageRole = 'user' | 'assistant' | 'system';

export type ProjectSummary = {
  id: string;
  title: string;
  mode: ProjectMode;
  seedKey: string | null;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  createdAt: string;
  updatedAt: string;
};

export type VersionSummary = {
  id: string;
  number: number;
  source: VersionSource;
  label: string;
  prompt: string;
  createdAt: string;
  summary: Record<string, unknown>;
};

export type ChatMessage = {
  id: string;
  role: MessageRole;
  agent: string | null;
  content: string;
  /** Real step-card events recorded when the message was produced. */
  events: RunEvent[];
  versionId: string | null;
  createdAt: string;
};

export type DiffFileStatus = 'added' | 'removed' | 'modified';

export type DiffFile = {
  path: string;
  status: DiffFileStatus;
  /** Unified diff body (no ---/+++ header, hunks start with @@). */
  patch: string;
  additions: number;
  deletions: number;
};

export type VersionDiff = {
  from: { id: string; number: number } | null;
  to: { id: string; number: number };
  files: DiffFile[];
  additions: number;
  deletions: number;
};

export type ProjectDetail = {
  project: ProjectSummary;
  version: VersionSummary | null;
  /** Full file snapshot of the current version: Record<path, contents>. */
  files: Record<string, string>;
  messages: ChatMessage[];
  versions: VersionSummary[];
  /** Current version vs the version number immediately before it. */
  diff: VersionDiff | null;
};

export type BootstrapResponse = {
  workspaceId: string;
  /** True when this call minted a brand-new token (Set-Cookie is present). */
  issuedToken: boolean;
  seeded: boolean;
  projects: ProjectSummary[];
  activeProjectId: string | null;
};

export type SaveFilesResponse = {
  version: VersionSummary;
  files: Record<string, string>;
  diff: VersionDiff | null;
};

/**
 * NDJSON run envelope (§4.1.4). M1 only *consumes* these (the producer stays
 * the M0 mock stream); M2 adds the real runtime behind the same shape.
 */
export type RunEvent = {
  type: string;
  [key: string]: unknown;
};

export type ApiErrorBody = {
  error: { code: string; message: string; requestId: string; details?: unknown };
};
