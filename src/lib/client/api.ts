import type {
  ApiErrorBody,
  BootstrapResponse,
  ProjectDetail,
  ProjectSummary,
  PublishResponse,
  SaveFilesResponse,
} from '@/lib/types';

/** Typed client for the M1 REST surface (§3.2). Always same-origin + cookies. */

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const body = payload as ApiErrorBody | null;
    throw new ApiClientError(
      response.status,
      body?.error?.code ?? 'INTERNAL',
      body?.error?.message ?? `Request failed with status ${response.status}`,
      body?.error?.requestId,
    );
  }

  return payload as T;
}

export function bootstrapWorkspace(): Promise<BootstrapResponse> {
  return request<BootstrapResponse>('/api/bootstrap', { method: 'POST' });
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const body = await request<{ projects: ProjectSummary[] }>('/api/projects');
  return body.projects;
}

export function getProject(id: string): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`);
}

export function createProject(input: { title: string; mode?: 'engineer' | 'team' }): Promise<ProjectDetail> {
  return request<ProjectDetail>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteProject(id: string): Promise<{ deleted: string }> {
  return request<{ deleted: string }>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/**
 * Change a project's execution mode (QA P0#3). Returns the refreshed detail, so the
 * caller replaces `detail` with the server's answer instead of patching local state.
 */
export function updateProjectMode(
  id: string,
  mode: 'engineer' | 'team',
): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ mode }),
  });
}

export function saveProjectFiles(
  id: string,
  files: Record<string, string>,
  label?: string,
): Promise<SaveFilesResponse> {
  return request<SaveFilesResponse>(`/api/projects/${encodeURIComponent(id)}/files`, {
    method: 'POST',
    body: JSON.stringify({ files, label }),
  });
}

export type RestoreResponse = SaveFilesResponse & {
  restoredFrom: { id: string; number: number };
};

/** M3: append-only restore (copies the snapshot into `Version N+1 (restore)`). */
export function restoreVersion(id: string, versionId: string): Promise<RestoreResponse> {
  return request<RestoreResponse>(
    `/api/projects/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST' },
  );
}

/** M3: fork a snapshot into an independent project with a clean conversation. */
export function remixProject(
  id: string,
  input: { versionId?: string; title?: string } = {},
): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}/remix`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * S15-05/S15-07: publish, or move the live pointer to another version.
 *
 * Omitting `versionId` publishes the project's current version; passing one moves
 * the public link to exactly that version. Re-publishing an unpublished project
 * reuses its slug, so `Update` and "publish again" are the same call.
 */
export function publishProject(id: string, versionId?: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/projects/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
    body: JSON.stringify(versionId === undefined ? {} : { versionId }),
  });
}

/** S15-05/S15-07: soft unpublish — the slug survives, `/p/[slug]` starts 404ing. */
export function unpublishProject(id: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/projects/${encodeURIComponent(id)}/publish`, {
    method: 'DELETE',
  });
}
