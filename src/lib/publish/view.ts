/**
 * Presentation logic for the Workbench publish control (§S15-07).
 *
 * The popover has to answer four questions the JSX should not be inventing inline,
 * because each of them is part of the frozen contract and each of them is easy to
 * get subtly wrong:
 *
 *   - what does the top-bar button say (`Publish` vs `Live · vN`);
 *   - which versions may be picked (`Version 1..N`, sorted, no duplicates);
 *   - which version the picker starts on (the live one when already published, the
 *     newest draft otherwise);
 *   - how the draft/live separation is worded, since publishing must never imply
 *     that the workbench draft went live.
 *
 * Everything here is pure: no React, no fetch, no database.
 */

import { isPublicSlug } from '@/lib/public/storage';
import type { PublicationSummary, VersionSummary } from '@/lib/types';

/** Never published, live right now, or published once and then taken offline. */
export type PublishPhase = 'unpublished' | 'live' | 'offline';

export function publishPhase(publication: PublicationSummary | null): PublishPhase {
  if (publication === null) return 'unpublished';
  return publication.isActive ? 'live' : 'offline';
}

/**
 * Top-bar button text.
 *
 * `Publish` (electric blue) covers both "never published" and "taken offline" — in
 * the second case pressing it restores the very same slug, so it is still a publish
 * action from the user's point of view. Only an active publication says `Live · vN`.
 */
export function publishButtonLabel(publication: PublicationSummary | null): string {
  const phase = publishPhase(publication);
  if (phase !== 'live' || publication === null) return 'Publish';
  return `Live · v${publication.liveVersionNumber}`;
}

export type VersionChoice = {
  id: string;
  number: number;
  /** `Version 3`, plus ` · live` when this is the version the public page serves. */
  label: string;
};

/**
 * The picker's options. Sorted ascending and de-duplicated by version number, so
 * `Version 1..N` really is 1..N even if the server ever sends the list unsorted.
 */
export function versionChoices(
  versions: VersionSummary[],
  publication: PublicationSummary | null,
): VersionChoice[] {
  const liveNumber =
    publication !== null && publication.isActive ? publication.liveVersionNumber : null;
  const byNumber = new Map<number, VersionChoice>();
  for (const version of versions) {
    if (!Number.isFinite(version.number)) continue;
    byNumber.set(version.number, {
      id: version.id,
      number: version.number,
      label:
        liveNumber !== null && version.number === liveNumber
          ? `Version ${version.number} · live`
          : `Version ${version.number}`,
    });
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/**
 * Which option is selected when the popover opens.
 *
 * A published project opens on the live version (because `Update` is the action the
 * user is most likely to want); an unpublished one opens on the newest draft. The
 * answer is always a number that exists in `choices`, otherwise `null` for "nothing
 * to pick yet".
 */
export function defaultVersionNumber(
  choices: VersionChoice[],
  publication: PublicationSummary | null,
): number | null {
  if (choices.length === 0) return null;
  if (publication !== null && publication.isActive) {
    const live = choices.find((choice) => choice.number === publication.liveVersionNumber);
    if (live) return live.number;
  }
  return choices[choices.length - 1].number;
}

/** `https://host/p/slug`, or `null` when the slug cannot be a public path segment. */
export function publicUrlFor(origin: string, slug: string | null): string | null {
  if (slug === null || !isPublicSlug(slug)) return null;
  const base = origin.replace(/\/+$/, '');
  if (base.length === 0) return null;
  return `${base}/p/${slug}`;
}

export type DraftRelation = 'no-draft' | 'offline' | 'in-sync' | 'draft-ahead' | 'draft-behind';

/**
 * How the selected draft relates to what the public page serves. Drives the one
 * sentence that keeps the user from believing an unpublished edit is already live.
 */
export function draftRelation(
  publication: PublicationSummary | null,
  draftNumber: number | null,
): DraftRelation {
  const phase = publishPhase(publication);
  if (phase === 'offline') return 'offline';
  if (phase === 'unpublished' || publication === null) return 'no-draft';
  if (draftNumber === null) return 'in-sync';
  if (draftNumber === publication.liveVersionNumber) return 'in-sync';
  return draftNumber > publication.liveVersionNumber ? 'draft-ahead' : 'draft-behind';
}

/**
 * The isolation sentence shown above the picker. Deliberately concrete about which
 * version is where: "the page keeps v3" beats "drafts are not published".
 */
export function isolationNotice(
  publication: PublicationSummary | null,
  draftNumber: number | null,
): string {
  const relation = draftRelation(publication, draftNumber);
  const live = publication === null ? null : publication.liveVersionNumber;
  switch (relation) {
    case 'no-draft':
      return draftNumber === null
        ? 'Publishing needs at least one version. Run a prompt first.'
        : `Publishing copies version ${draftNumber} to a public page with its own storage. Your workbench stays where it is.`;
    case 'offline':
      return 'This link is offline. Publishing again restores the same URL from the version you pick.';
    case 'in-sync':
      return `The public page already serves v${live}. Further edits stay in the workbench until you press Update.`;
    case 'draft-ahead':
      return `Your draft is v${draftNumber}. The public page keeps v${live} until you press Update — drafts are never published automatically.`;
    case 'draft-behind':
      return `Your workbench is on v${draftNumber}, older than the live v${live}. Update would roll the public page back.`;
  }
}

/** Primary action label inside the popover. */
export function primaryActionLabel(publication: PublicationSummary | null): string {
  return publishPhase(publication) === 'live' ? 'Update' : 'Publish';
}

/**
 * The line under the picker: what pressing the primary action will actually do.
 */
export function primaryActionHint(
  publication: PublicationSummary | null,
  selectedNumber: number | null,
): string {
  if (selectedNumber === null) return 'Pick a version first.';
  const phase = publishPhase(publication);
  if (phase === 'live') {
    if (publication !== null && publication.liveVersionNumber === selectedNumber) {
      return `v${selectedNumber} is already live. Update re-publishes it (same link, new snapshot of that version).`;
    }
    return `Update points the public link at v${selectedNumber}.`;
  }
  if (phase === 'offline') return `Bring the link back online with v${selectedNumber}.`;
  return `Publish v${selectedNumber} to a new public link.`;
}

/** Human-readable copy feedback, kept short enough for a 11px button. */
export function copyFeedback(strategy: 'clipboard-api' | 'exec-command' | 'none'): string {
  if (strategy === 'none') return 'Copy failed — select the link';
  return 'Copied';
}
