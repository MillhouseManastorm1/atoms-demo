import WorkspaceApp from '@/components/WorkspaceApp';

/**
 * The workbench is a client application: the anonymous workspace session is
 * created by `POST /api/bootstrap` on mount, which is what sets the HttpOnly
 * cookie. No server-side session state is assumed here.
 */
export default function Page() {
  return <WorkspaceApp />;
}
