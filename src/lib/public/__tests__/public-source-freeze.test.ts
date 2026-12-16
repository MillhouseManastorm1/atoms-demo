import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * §S15-06 freezes that are cheaper to prove by reading the source than by
 * running it: the public route must stay dynamic and uncached, its sandbox must
 * stay origin-less, and the three public files must not mention the author's
 * preview namespace or any workspace API.
 *
 * A grep would do the same thing, but a grep is not run by `npm test`. This is.
 */

const REPO = process.cwd();

const PUBLIC_FILES = {
  page: 'src/app/p/[slug]/page.tsx',
  view: 'src/components/public/PublicAppView.tsx',
  storage: 'src/lib/public/storage.ts',
} as const;

function source(relativePath: string): string {
  return readFileSync(resolve(REPO, relativePath), 'utf8');
}

/** Spelled out here (and only here) so the negative assertion is literal. */
const AUTHOR_PREVIEW_PREFIX = 'atoms_preview_storage:';

describe('the public page is force-dynamic and never prerendered', () => {
  it("declares export const dynamic = 'force-dynamic'", () => {
    expect(source(PUBLIC_FILES.page)).toContain("export const dynamic = 'force-dynamic'");
  });

  it('declares revalidate = 0 as the second lock on the same door', () => {
    expect(source(PUBLIC_FILES.page)).toContain('export const revalidate = 0');
  });

  it('renders 404 through notFound() when the snapshot is missing or inactive', () => {
    const page = source(PUBLIC_FILES.page);
    expect(page).toContain('notFound()');
    expect(page).toContain('getPublicPageSnapshot');
  });
});

describe('the public sandbox is the strict preview sandbox', () => {
  it('passes PREVIEW_SANDBOX (allow-scripts/form/modals) to the iframe', () => {
    expect(source(PUBLIC_FILES.view)).toContain('sandbox={PREVIEW_SANDBOX}');
  });

  it('builds the document with buildSrcDoc, so the strict meta CSP is injected', () => {
    expect(source(PUBLIC_FILES.view)).toContain('buildSrcDoc(');
  });

  it('never mentions allow-same-origin', () => {
    for (const path of Object.values(PUBLIC_FILES)) {
      expect(source(path)).not.toContain('allow-same-origin');
    }
  });
});

describe('public storage is isolated from the author preview bucket', () => {
  it('none of the public files mention the preview namespace at all', () => {
    for (const path of Object.values(PUBLIC_FILES)) {
      expect(source(path)).not.toContain(AUTHOR_PREVIEW_PREFIX);
      expect(source(path)).not.toContain('atoms_preview_storage');
    }
  });

  it('the public view persists storage through the public module only', () => {
    const view = source(PUBLIC_FILES.view);
    expect(view).toContain('writePublicStorageSeed');
    expect(view).toContain('readPublicStorageSeed');
    expect(view).not.toContain('window.localStorage.setItem');
    expect(view).not.toContain('window.localStorage.getItem');
  });
});

describe('the public page mounts no workspace API', () => {
  it('page and storage modules make no request to /api/* at all', () => {
    for (const path of [PUBLIC_FILES.page, PUBLIC_FILES.storage]) {
      const text = source(path);
      expect(text).not.toContain('/api/');
      expect(text).not.toContain('@/lib/client/api');
      expect(text).not.toContain('WorkspaceApp');
      expect(text).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it('public view imports no workspace client and calls only the public remix endpoint', () => {
    const view = source(PUBLIC_FILES.view);
    expect(view).not.toContain('@/lib/client/api');
    expect(view).not.toContain('WorkspaceApp');
    expect(view).not.toContain('/api/projects');
    expect(view).not.toContain('/api/bootstrap');
    expect(view).not.toContain('/api/health');

    // Every `/api/...` literal in PublicAppView must be the public remix endpoint (§S15-08).
    const apiMentions = view.match(/\/api\/[a-zA-Z0-9_/${}()[\].-]+/g) ?? [];
    expect(apiMentions.length).toBeGreaterThan(0);
    for (const mention of apiMentions) {
      expect(mention).toMatch(/^\/api\/public\/publications\//);
    }
  });

  it('does not read the workspace cookie or session helpers', () => {
    for (const path of Object.values(PUBLIC_FILES)) {
      const text = source(path);
      expect(text).not.toContain('requireWorkspaceId');
      expect(text).not.toContain('resolveWorkspaceId');
      expect(text).not.toContain('atoms_workspace_token');
    }
  });
});

/**
 * Tier 1 (T1-D1 / T1-D3 / T1-D6) — the `window.atomsDb` relay.
 *
 * The sandbox must keep no network path of its own (§T1-D1), each surface must
 * reach exactly one data domain (§T1-D3), and the public surface must name
 * nothing but the public data API (§T1-D6). All three are properties of the
 * source, so they are frozen here next to the S15-06 freezes.
 */
const DB_RELAY = 'src/lib/preview/db-bridge.ts';
const PREVIEW_PANE = 'src/components/workspace/PreviewPane.tsx';

describe('the sandbox data channel stays a parent-side relay (T1-D1)', () => {
  it("keeps connect-src 'none' and a sandbox attribute without same-origin", () => {
    const srcdoc = source('src/lib/preview/srcdoc.ts');
    expect(srcdoc).toContain("connect-src 'none'");
    // The comment above the constant is allowed to explain what is omitted; the
    // value itself must stay exactly the three allowances.
    expect(srcdoc).toMatch(/export const PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-modals';/);
  });

  it('the shared relay names no concrete endpoint — each surface passes its own base', () => {
    const relay = source(DB_RELAY);
    // A quoted endpoint literal is a code path; the prose in the header comment
    // may name the surfaces it serves.
    expect(relay).not.toMatch(/['"]\/api\/(projects|public)/);
  });

  it('the public view relays through the shared module instead of fetching itself', () => {
    const view = source(PUBLIC_FILES.view);
    expect(view).toContain('runDbRequest');
    expect(view).toContain('dbResponse');
    // The one data endpoint it may build is the public one (T1-D6), pinned to
    // the public domain (T1-D3).
    expect(view).toContain("scope: 'public'");
    expect(view).toContain('/api/public/publications/');
    expect(view).not.toContain('/api/projects');
  });
});

describe('the two surfaces reach opposite data domains (T1-D3)', () => {
  it('the preview pane pins scope=preview and the workspace data API', () => {
    const pane = source(PREVIEW_PANE);
    expect(pane).toContain('runDbRequest');
    expect(pane).toContain("scope: 'preview'");
    expect(pane).toContain('/api/projects/');
    expect(pane).not.toContain('/api/public/publications/');
  });
});
