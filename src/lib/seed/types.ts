/**
 * Seed fixture value types (blueprint v4.1 §6-M1).
 *
 * Kept in their own module so the generated `crewboard.ts` can type itself
 * without importing the hand-written fixtures module that imports it.
 */

import type { RunEvent, VersionSource } from '@/lib/types';

export type SeedVersion = {
  number: number;
  /** `seed` for the scaffold, `ai` for a snapshot the real pipeline produced. */
  source: VersionSource;
  label: string;
  prompt: string;
  files: Record<string, string>;
  summary: Record<string, unknown>;
};

export type SeedMessage = {
  role: 'user' | 'assistant' | 'system';
  agent: string | null;
  content: string;
  events: RunEvent[];
  /** Version number this message produced, if any. */
  versionNumber: number | null;
};

export type SeedProject = {
  seedKey: string;
  title: string;
  mode: 'engineer' | 'team';
  versions: SeedVersion[];
  messages: SeedMessage[];
};
