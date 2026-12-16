/**
 * Prompt suggestions for both composers (blueprint v4.1 §3 "Home 态输入框下方预设
 * 示例 Prompt 卡片" + §3 "快捷追问 Chips").
 *
 * Three separate lists, because the two surfaces answer different questions:
 *
 *  - `HOME_EXAMPLES` start a project from nothing, so they name a whole small app.
 *  - `CREWBOARD_CHIPS` are follow-ups that only make sense on the seeded Crewboard
 *    project; they used to be shown on every project (including Crash Lab and
 *    brand-new ones), which is what QA flagged.
 *  - `GENERIC_CHIPS` are honest follow-ups for any project.
 *
 * The model also returns three suggestions with every committed version
 * (`version.created.suggestions`), and those win when present — they belong to the
 * code that was just written. Everything below is a fallback for "no AI suggestion
 * available yet".
 */

/** Long enough to be an instruction, short enough to stay a single pill. */
const CHIP_LIMIT = 40;

export const HOME_EXAMPLES: readonly string[] = [
  'Minimal Pomodoro timer',
  'Interactive tip calculator',
  'Daily habit tracker',
];

export const CREWBOARD_CHIPS: readonly string[] = [
  'Add dark mode toggle',
  'Add keyboard shortcuts',
  'Add JSON export panel',
];

export const GENERIC_CHIPS: readonly string[] = [
  'Refine layout & spacing',
  'Add dark mode',
  'Persist state locally',
];

/**
 * Kept as the Crewboard list under its original name: M4 measured exactly these
 * three prompts against the live pipeline, and the seed project is still the one
 * they describe.
 */
export const PRESET_PROMPTS: readonly string[] = CREWBOARD_CHIPS;

/** Collapse whitespace and hard-cap a chip so it cannot wrap the row. */
export function compactChip(value: string, limit: number = CHIP_LIMIT): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= limit) return collapsed;
  const cut = collapsed.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace >= Math.floor(limit / 2) ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`;
}

export type ChipContext = {
  /** `seedKey` of the open project (`null` for a user-created project). */
  seedKey: string | null;
  /** The three follow-ups the last committed version came with, if any. */
  suggestions?: readonly string[] | null;
  /** True while the preview is showing an unresolved runtime error. */
  runtimeErrorActive?: boolean;
};

export type ChipSet = {
  chips: string[];
  /** One line of guidance shown instead of chips when there is nothing to click. */
  hint: string | null;
};

/**
 * Which chips the workspace composer shows, in priority order:
 * model suggestions -> (Crash Lab: Resolve hint, else generic) -> Crewboard -> generic.
 */
export function chipsFor(context: ChipContext): ChipSet {
  const suggested = (context.suggestions ?? [])
    .map((entry) => compactChip(entry))
    .filter((entry) => entry.length > 0)
    .slice(0, 3);
  if (suggested.length === 3) return { chips: suggested, hint: null };

  if (context.seedKey === 'crash-lab') {
    // The only useful next action on an erroring preview is the Issue Report.
    if (context.runtimeErrorActive) {
      return { chips: [], hint: 'Use Issue Report → Resolve to fix the runtime error.' };
    }
    return { chips: [...GENERIC_CHIPS], hint: null };
  }

  if (context.seedKey === 'crewboard') return { chips: [...CREWBOARD_CHIPS], hint: null };
  return { chips: [...GENERIC_CHIPS], hint: null };
}
