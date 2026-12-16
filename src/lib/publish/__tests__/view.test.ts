import { describe, expect, it } from 'vitest';

import {
  defaultVersionNumber,
  draftRelation,
  isolationNotice,
  primaryActionHint,
  primaryActionLabel,
  publicUrlFor,
  publishButtonLabel,
  publishPhase,
  versionChoices,
} from '../view';
import type { PublicationSummary, VersionSummary } from '@/lib/types';

/**
 * S15-07 — the publish control's decision table, pinned without a browser.
 *
 * The parts that are easy to get wrong silently are exactly the ones protected
 * here: which button state a given row produces, whether `Version 1..N` really is
 * sorted and de-duplicated, whether the picker starts on the live version after a
 * publish, and whether the copy of the draft-isolation sentence keeps naming both
 * the draft and the live number. The interactive half (real clicks, real clipboard,
 * real 404) is proven in docs/evidence/s15-07-browser.log.
 */

const SLUG = 'AbCdEf0123_-xyzw';

function publication(overrides: Partial<PublicationSummary> = {}): PublicationSummary {
  return {
    slug: SLUG,
    liveVersionId: 'p_1__v3',
    liveVersionNumber: 3,
    isActive: true,
    publishedAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    unpublishedAt: null,
    ...overrides,
  };
}

function version(number: number, id = `p_1__v${number}`): VersionSummary {
  return {
    id,
    number,
    source: 'ai',
    label: `Version ${number}`,
    prompt: `prompt ${number}`,
    createdAt: '2026-12-16T00:00:00.000Z',
    summary: {},
  };
}

describe('S15-07 publish phase and button label', () => {
  it('treats a missing row as never published', () => {
    expect(publishPhase(null)).toBe('unpublished');
    expect(publishButtonLabel(null)).toBe('Publish');
  });

  it('treats an active row as live and names the live version', () => {
    expect(publishPhase(publication())).toBe('live');
    expect(publishButtonLabel(publication({ liveVersionNumber: 7 }))).toBe('Live · v7');
  });

  it('treats a soft-unpublished row as offline, and still offers Publish', () => {
    const offline = publication({ isActive: false, unpublishedAt: '2026-12-16T02:00:00.000Z' });
    expect(publishPhase(offline)).toBe('offline');
    // Pressing Publish here restores the same slug, so it is a publish action.
    expect(publishButtonLabel(offline)).toBe('Publish');
  });
});

describe('S15-07 version picker options', () => {
  it('lists Version 1..N in ascending order regardless of input order', () => {
    const choices = versionChoices([version(3), version(1), version(2)], null);
    expect(choices.map((choice) => choice.number)).toEqual([1, 2, 3]);
    expect(choices.map((choice) => choice.label)).toEqual([
      'Version 1',
      'Version 2',
      'Version 3',
    ]);
  });

  it('de-duplicates by version number', () => {
    const choices = versionChoices([version(1), version(2), version(2, 'p_1__v2b')], null);
    expect(choices.map((choice) => choice.number)).toEqual([1, 2]);
  });

  it('marks only the live version, and only while the link is active', () => {
    expect(versionChoices([version(1), version(2)], publication({ liveVersionNumber: 2 }))).toEqual([
      { id: 'p_1__v1', number: 1, label: 'Version 1' },
      { id: 'p_1__v2', number: 2, label: 'Version 2 · live' },
    ]);
    // Offline: nothing is live, so nothing is marked.
    const offline = versionChoices(
      [version(1), version(2)],
      publication({ liveVersionNumber: 2, isActive: false }),
    );
    expect(offline.every((choice) => !choice.label.includes('live'))).toBe(true);
  });

  it('keeps the id, so the caller can address a version by id and never by number', () => {
    const [first] = versionChoices([version(1, 'p_1__v1-custom')], null);
    expect(first.id).toBe('p_1__v1-custom');
  });

  it('skips entries whose number is not a finite value', () => {
    const broken = { ...version(9), number: Number.NaN };
    expect(versionChoices([version(1), broken], null).map((choice) => choice.number)).toEqual([1]);
  });
});

describe('S15-07 picker default selection', () => {
  const choices = versionChoices([version(1), version(2), version(3)], null);

  it('returns null when there is nothing to pick', () => {
    expect(defaultVersionNumber([], null)).toBeNull();
  });

  it('opens on the live version when the link is active', () => {
    expect(defaultVersionNumber(choices, publication({ liveVersionNumber: 2 }))).toBe(2);
  });

  it('opens on the newest draft when the project was never published', () => {
    expect(defaultVersionNumber(choices, null)).toBe(3);
  });

  it('opens on the newest draft when the recorded live version is no longer listed', () => {
    expect(defaultVersionNumber(choices, publication({ liveVersionNumber: 42 }))).toBe(3);
  });
});

describe('S15-07 public URL', () => {
  it('builds <origin>/p/<slug>', () => {
    expect(publicUrlFor('http://10.184.224.47:3107', SLUG)).toBe(
      `http://10.184.224.47:3107/p/${SLUG}`,
    );
  });

  it('trims a trailing slash so the URL never doubles it', () => {
    expect(publicUrlFor('https://atoms.example/', SLUG)).toBe(`https://atoms.example/p/${SLUG}`);
  });

  it('refuses a slug that cannot be a public path segment', () => {
    expect(publicUrlFor('http://host', 'short')).toBeNull();
    expect(publicUrlFor('http://host', 'has:colon:inside')).toBeNull();
    expect(publicUrlFor('http://host', null)).toBeNull();
  });

  it('refuses to render a link before the origin is known', () => {
    expect(publicUrlFor('', SLUG)).toBeNull();
  });
});

describe('S15-07 draft vs live separation', () => {
  it('classifies the four relations', () => {
    expect(draftRelation(null, 4)).toBe('no-draft');
    expect(draftRelation(publication({ isActive: false }), 4)).toBe('offline');
    expect(draftRelation(publication({ liveVersionNumber: 3 }), 3)).toBe('in-sync');
    expect(draftRelation(publication({ liveVersionNumber: 3 }), 4)).toBe('draft-ahead');
    expect(draftRelation(publication({ liveVersionNumber: 3 }), 2)).toBe('draft-behind');
  });

  it('names both numbers when the draft is ahead, so "not live yet" is unmistakable', () => {
    const notice = isolationNotice(publication({ liveVersionNumber: 3 }), 4);
    expect(notice).toContain('v4');
    expect(notice).toContain('v3');
    expect(notice).toMatch(/Update/);
  });

  it('says the link is offline instead of claiming a draft is live', () => {
    expect(isolationNotice(publication({ isActive: false }), 5)).toMatch(/offline/i);
  });

  it('asks for a run when there is no version at all', () => {
    expect(isolationNotice(null, null)).toMatch(/version/i);
  });

  it('warns that Update would roll the page back when the workbench is older', () => {
    expect(isolationNotice(publication({ liveVersionNumber: 3 }), 2)).toMatch(/roll/i);
  });
});

describe('S15-07 primary action copy', () => {
  it('labels the primary action Publish or Update', () => {
    expect(primaryActionLabel(null)).toBe('Publish');
    expect(primaryActionLabel(publication({ isActive: false }))).toBe('Publish');
    expect(primaryActionLabel(publication())).toBe('Update');
  });

  it('tells the user to pick a version before anything else', () => {
    expect(primaryActionHint(publication(), null)).toMatch(/pick a version/i);
  });

  it('states which version the action will point the link at', () => {
    expect(primaryActionHint(publication({ liveVersionNumber: 3 }), 4)).toContain('v4');
    expect(primaryActionHint(null, 1)).toContain('v1');
  });
});
