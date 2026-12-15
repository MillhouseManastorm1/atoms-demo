/**
 * The three preset prompts (blueprint v4.1 §3 "Home 态输入框下方预设示例 Prompt
 * 卡片" + §3 "快捷追问 Chips").
 *
 * One list feeds both surfaces — the Home composer and the workspace composer —
 * so what the reviewer can click is exactly what M4 measured against the live
 * pipeline. Every entry is a real, self-contained follow-up that the Engineer
 * can satisfy inside the output ceiling without touching anything outside the
 * project (no clipboard, no downloads, no external assets).
 */
export const PRESET_PROMPTS: readonly string[] = [
  'Add a dark mode toggle that remembers the choice',
  'Add keyboard shortcuts: N focuses the new-talk form, / focuses the filters, Esc resets them',
  'Add an Export panel that shows all talks as JSON in a read-only textarea',
];
