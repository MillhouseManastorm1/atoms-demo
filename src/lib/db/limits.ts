/**
 * Shared database capacity constants.
 *
 * Kept out of `projects.ts` so both workspace project mutations (`projects.ts`)
 * and public publication remix (`publications.ts`) enforce the exact same cap
 * without creating a circular import.
 */
export const MAX_PROJECTS_PER_WORKSPACE = 15;
