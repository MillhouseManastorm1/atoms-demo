'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { cx, Spinner } from '@/components/ui';
import * as api from '@/lib/client/api';
import type { DataScope, ProjectRecordDto, RecordsOverview } from '@/lib/client/api';

/**
 * Workbench `Data` tab (Tier 1 §T1-D3 / §T1-D5 / §T1-D6).
 *
 * The tab answers one question the Preview and Code tabs cannot: **what is
 * actually in PostgreSQL right now**. It reads nothing but the workspace data
 * API (`/api/projects/:id/data/**`), so the panel is subject to exactly the
 * same ownership check as the generated app's own writes — a project from
 * another workspace is a 404 here too, and the panel holds no database handle
 * of its own (§T1-D6).
 *
 * Three behaviours are contract, not taste:
 *
 *  - **Two domains, never blended (§T1-D3).** `preview` and `public` are two
 *    separate `scope` values in `project_records`. Every request names exactly
 *    one of them, so the panel can show the sandbox's rows and the published
 *    app's rows but can never merge them.
 *  - **Writes are preview-only (§T1-D3).** `DELETE` on the workspace API is
 *    pinned server-side to `scope = 'preview'`; asking it to delete a public row
 *    is refused. So the destructive controls only appear on the `preview`
 *    domain — the `public` domain is deliberately read-only here, because those
 *    rows belong to anonymous visitors, not to the author.
 *  - **The listing limit comes from the server (§T1-D5).** The panel asks for
 *    the maximum (100) and reports the ceiling it was given in `limits`, instead
 *    of hardcoding a number that would drift from `MAX_LIST_LIMIT`.
 */

export type DataPaneProps = {
  /** The project whose `project_records` rows are being inspected. */
  projectId: string;
  /** Route-level toast, so a delete/clear reports itself where every other action does. */
  onNotice?: (message: string) => void;
};

/** §T1-D5 caps: the panel never asks for more than the server will return. */
const LIST_LIMIT = 100;

type LoadStatus = 'loading' | 'ready' | 'error';

function errorText(err: unknown): string {
  if (err instanceof api.ApiClientError) {
    return `${err.message} (${err.status} ${err.code})`;
  }
  return err instanceof Error ? err.message : String(err);
}

function shortTime(iso: string | null): string {
  if (!iso) return '—';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleString();
}

const DOMAIN_HELP: Record<DataScope, string> = {
  preview: 'Preview — what your own sandbox writes through window.atomsDb.',
  public: 'Public — what anonymous visitors of the published /p page write.',
};

export default function DataPane({ projectId, onNotice }: DataPaneProps) {
  const [scope, setScope] = useState<DataScope>('preview');
  const [overview, setOverview] = useState<RecordsOverview | null>(null);
  const [overviewStatus, setOverviewStatus] = useState<LoadStatus>('loading');
  const [overviewError, setOverviewError] = useState('');
  const [collection, setCollection] = useState<string | null>(null);
  const [records, setRecords] = useState<ProjectRecordDto[]>([]);
  const [recordsStatus, setRecordsStatus] = useState<LoadStatus>('loading');
  const [recordsError, setRecordsError] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<'delete' | 'clear' | null>(null);
  /**
   * Bumped to re-read both the census and the selected collection. A refresh and
   * a successful write share it, so there is exactly one reload path and the
   * panel can never show a count that disagrees with the rows underneath it.
   */
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => setReloadToken((value) => value + 1), []);

  /**
   * The census of the selected domain. It is also what decides which collection
   * is selected: the current one when it still exists, otherwise the first one,
   * otherwise none — never a name the domain does not have, which would leave
   * the panel asking for a 200-with-zero-rows list of a collection that is gone.
   */
  useEffect(() => {
    let active = true;
    setOverviewStatus('loading');
    setOverviewError('');
    api
      .getDataOverview(projectId, scope)
      .then((next) => {
        if (!active) return;
        setOverview(next);
        setOverviewStatus('ready');
        setCollection((previous) =>
          previous && next.collections.some((entry) => entry.collection === previous)
            ? previous
            : (next.collections[0]?.collection ?? null),
        );
      })
      .catch((err: unknown) => {
        if (!active) return;
        setOverview(null);
        setOverviewStatus('error');
        setOverviewError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [projectId, scope, reloadToken]);

  /** The rows of the selected collection, newest first, capped by §T1-D5. */
  useEffect(() => {
    if (!collection) {
      setRecords([]);
      setRecordsStatus('ready');
      setRecordsError('');
      return;
    }
    let active = true;
    setRecordsStatus('loading');
    setRecordsError('');
    api
      .listDataRecords(projectId, collection, { scope, limit: LIST_LIMIT })
      .then((body) => {
        if (!active) return;
        setRecords(body.records);
        setRecordsStatus('ready');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setRecords([]);
        setRecordsStatus('error');
        setRecordsError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [projectId, scope, collection, reloadToken]);

  /**
   * Switching domain is a hard reset of the selection, not a re-read: the two
   * domains do not share collection names, so carrying a name across would ask
   * the server for a collection that belongs to the other side.
   */
  const switchScope = useCallback((next: DataScope) => {
    setScope((previous) => {
      if (previous === next) return previous;
      setCollection(null);
      setRecords([]);
      setFilter('');
      return next;
    });
  }, []);

  const stats = overview?.collections.find((entry) => entry.collection === collection) ?? null;

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return records;
    return records.filter((record) => {
      if (record.id.toLowerCase().includes(needle)) return true;
      if (record.collection.toLowerCase().includes(needle)) return true;
      try {
        return JSON.stringify(record.data).toLowerCase().includes(needle);
      } catch {
        return false;
      }
    });
  }, [filter, records]);

  /**
   * Refresh is the same single reload path a successful write uses, so the
   * census and the rows can never disagree. The button's own "Refreshing…" state
   * is derived from the two read statuses rather than kept a third time.
   */
  const loading = overviewStatus === 'loading' || recordsStatus === 'loading';

  /** One record out of the preview domain (§T1-D3: public rows are not ours to delete). */
  const handleDeleteRecord = useCallback(
    async (record: ProjectRecordDto) => {
      if (!collection || busy !== null) return;
      if (
        !window.confirm(
          `Delete record ${record.id} from "${collection}" (preview)? This cannot be undone.`,
        )
      ) {
        return;
      }
      setBusy('delete');
      try {
        await api.deleteDataRecord(projectId, collection, record.id);
        onNotice?.(`Deleted ${record.id} from ${collection}`);
        reload();
      } catch (err) {
        onNotice?.(errorText(err));
      } finally {
        setBusy(null);
      }
    },
    [busy, collection, onNotice, projectId, reload],
  );

  /** Empty the whole collection — the one-call "clear the test data" action. */
  const handleClear = useCallback(async () => {
    if (!collection || busy !== null) return;
    const count = stats?.count ?? 0;
    if (
      !window.confirm(
        `Delete all ${count} preview record${count === 1 ? '' : 's'} in "${collection}"? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBusy('clear');
    try {
      const result = await api.clearDataCollection(projectId, collection);
      onNotice?.(`Cleared ${result.deleted} record${result.deleted === 1 ? '' : 's'} from ${collection}`);
      reload();
    } catch (err) {
      onNotice?.(errorText(err));
    } finally {
      setBusy(null);
    }
  }, [busy, collection, onNotice, projectId, reload, stats]);

  const totals = {
    records: overview?.totalRecords ?? 0,
    collections: overview?.collectionCount ?? 0,
    recordLimit: overview?.limits.records ?? 0,
    collectionLimit: overview?.limits.collections ?? 0,
    listLimit: overview?.limits.listLimit ?? LIST_LIMIT,
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="data-pane">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] bg-[#FAFAF8] px-3 py-2">
        <div
          className="flex items-center gap-0.5 rounded-full border border-[#E5E7EB] bg-white p-0.5"
          role="group"
          aria-label="Data domain"
          data-testid="data-scope-toggle"
        >
          {(['preview', 'public'] as const).map((entry) => (
            <button
              key={entry}
              type="button"
              onClick={() => switchScope(entry)}
              aria-pressed={scope === entry}
              title={DOMAIN_HELP[entry]}
              data-testid={`data-scope-${entry}`}
              className={cx(
                'rounded-full px-3 py-1 text-xs font-medium capitalize transition',
                scope === entry
                  ? 'bg-[#EBF0FF] text-[#4F6BFF]'
                  : 'text-neutral-500 hover:text-neutral-900',
              )}
            >
              {entry}
            </button>
          ))}
        </div>

        <p className="text-[11px] text-neutral-500" data-testid="data-scope-help">
          {DOMAIN_HELP[scope]}
        </p>

        <div className="ml-auto flex items-center gap-2">
          <span className="font-mono text-[10px] text-neutral-400" data-testid="data-totals">
            {totals.records}/{totals.recordLimit} records · {totals.collections}/
            {totals.collectionLimit} collections
          </span>
          <button
            type="button"
            onClick={reload}
            disabled={busy !== null || loading}
            data-testid="data-refresh"
            title="Re-read the census and the selected collection from PostgreSQL"
            className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300 disabled:opacity-40"
          >
            {loading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: '15rem minmax(0, 1fr)' }}>
        <aside className="min-h-0 overflow-y-auto border-r border-[#E5E7EB] bg-white p-2">
          <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
            Collections
          </p>
          {overviewStatus === 'loading' && overview === null ? (
            <p className="flex items-center gap-2 px-1 py-2 text-xs text-neutral-500">
              <Spinner /> Reading…
            </p>
          ) : overviewStatus === 'error' ? (
            <p className="px-1 py-2 font-mono text-[11px] text-red-600" data-testid="data-error">
              {overviewError}
            </p>
          ) : (overview?.collections.length ?? 0) === 0 ? (
            <p className="px-1 py-2 text-xs text-neutral-400" data-testid="data-empty">
              No {scope} data yet.
              {scope === 'preview'
                ? ' Run the app in Preview — atomsDb.create() writes here.'
                : ' Open the published link and use the app to write here.'}
            </p>
          ) : (
            <ul className="space-y-1">
              {overview?.collections.map((entry) => (
                <li key={entry.collection}>
                  <button
                    type="button"
                    onClick={() => setCollection(entry.collection)}
                    data-testid="data-collection"
                    data-collection={entry.collection}
                    data-count={entry.count}
                    aria-pressed={collection === entry.collection}
                    className={cx(
                      'w-full rounded-xl border px-2 py-1.5 text-left transition',
                      collection === entry.collection
                        ? 'border-[#4F6BFF] bg-[#EBF0FF]'
                        : 'border-[#E5E7EB] bg-white hover:border-neutral-300',
                    )}
                  >
                    <span className="flex items-baseline gap-1">
                      <span className="truncate font-mono text-[11px] text-neutral-900">
                        {entry.collection}
                      </span>
                      <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#4F6BFF]">
                        {entry.count}
                      </span>
                    </span>
                    <span className="mt-0.5 block font-mono text-[10px] text-neutral-400">
                      {shortTime(entry.latestAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="flex min-h-0 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] bg-white px-3 py-2">
            <label
              htmlFor="data-record-filter"
              className="text-[11px] font-medium text-neutral-500"
            >
              Filter
            </label>
            <input
              id="data-record-filter"
              name="recordFilter"
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="id, key or value"
              autoComplete="off"
              data-testid="data-filter"
              className="w-48 rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-700 outline-none focus:border-[#4F6BFF]"
            />
            <span className="font-mono text-[10px] text-neutral-400" data-testid="data-record-count">
              {records.length === 0
                ? '0 records'
                : `${visible.length}/${records.length} shown${
                    records.length >= totals.listLimit ? ` (newest ${totals.listLimit})` : ''
                  }`}
            </span>
            {scope === 'preview' && collection !== null ? (
              <button
                type="button"
                onClick={() => void handleClear()}
                disabled={busy !== null || (stats?.count ?? 0) === 0}
                data-testid="data-clear"
                title={`Delete every preview record in "${collection}"`}
                className="ml-auto rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-red-600 hover:border-red-300 disabled:opacity-40"
              >
                {busy === 'clear' ? 'Clearing…' : `Clear ${collection}`}
              </button>
            ) : (
              <span className="ml-auto text-[11px] text-neutral-400" data-testid="data-readonly">
                {/* §T1-D3: workspace writes are pinned to preview, so public rows are read-only here. */}
                Public data is written by visitors — read-only in this panel.
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-[#FAFAF8] p-3">
            {recordsStatus === 'loading' ? (
              <p className="flex items-center gap-2 text-xs text-neutral-500">
                <Spinner /> Reading {collection}…
              </p>
            ) : recordsStatus === 'error' ? (
              <p className="font-mono text-[11px] text-red-600" data-testid="data-error">
                {recordsError}
              </p>
            ) : collection === null ? (
              <p className="text-xs text-neutral-400">Select a collection to see its records.</p>
            ) : visible.length === 0 ? (
              <p className="text-xs text-neutral-400" data-testid="data-no-records">
                {records.length === 0
                  ? `"${collection}" is empty.`
                  : `No record in "${collection}" matches "${filter}".`}
              </p>
            ) : (
              <ol className="space-y-2" data-testid="data-records">
                {visible.map((record) => (
                  <li
                    key={record.id}
                    data-testid="data-record"
                    data-record-id={record.id}
                    className="rounded-2xl border border-[#E5E7EB] bg-white p-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-neutral-900">{record.id}</span>
                      <span className="font-mono text-[10px] text-neutral-400">
                        created {shortTime(record.createdAt)}
                      </span>
                      {record.updatedAt !== record.createdAt ? (
                        <span className="font-mono text-[10px] text-neutral-400">
                          updated {shortTime(record.updatedAt)}
                        </span>
                      ) : null}
                      {scope === 'preview' ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteRecord(record)}
                          disabled={busy !== null}
                          data-testid="data-record-delete"
                          title={`Delete ${record.id}`}
                          className="ml-auto rounded-full border border-[#E5E7EB] bg-white px-2.5 py-0.5 text-[11px] text-red-600 hover:border-red-300 disabled:opacity-40"
                        >
                          {busy === 'delete' ? 'Deleting…' : 'Delete'}
                        </button>
                      ) : null}
                    </div>
                    <pre
                      data-testid="data-record-json"
                      className="mt-1 max-h-48 overflow-auto rounded-xl bg-[#F5F4F0] p-2 font-mono text-[11px] leading-relaxed text-neutral-800"
                    >
                      {JSON.stringify(record.data, null, 2)}
                    </pre>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
