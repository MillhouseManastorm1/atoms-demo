import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = process.cwd();

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === '__tests__') continue;
      results.push(...collectTsxFiles(full));
    } else if (entry.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

describe('S15-10 UI & accessibility polish contracts', () => {
  it('every form field (<input>, <textarea>, <select>) in src/components has both id and name', () => {
    const files = collectTsxFiles(resolve(REPO, 'src/components'));
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    const tagRe = /<(input|textarea|select)\b([\s\S]*?)>/g;

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(tagRe)) {
        const tag = match[1];
        const attrs = match[2] ?? '';
        const hasId = /\bid\s*=/.test(attrs);
        const hasName = /\bname\s*=/.test(attrs);
        if (!hasId || !hasName) {
          const line = content.slice(0, match.index ?? 0).split('\n').length;
          violations.push(`${file}:${line} <${tag}> missing ${!hasId ? 'id' : ''}${!hasId && !hasName ? '+' : ''}${!hasName ? 'name' : ''}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('ChatPane keeps the Plan label non-shrinking and hides horizontal chips scrollbar', () => {
    const chatPane = readFileSync(resolve(REPO, 'src/components/chat/ChatPane.tsx'), 'utf8');
    expect(chatPane).toContain('shrink-0 whitespace-nowrap');
    expect(chatPane).toContain('[scrollbar-width:none]');
    expect(chatPane).toContain('[&::-webkit-scrollbar]:hidden');
  });

  it('WorkspaceApp keys PublishPopover by project id so switching projects resets popover state', () => {
    const app = readFileSync(resolve(REPO, 'src/components/WorkspaceApp.tsx'), 'utf8');
    expect(app).toContain('<PublishPopover\n              key={detail.project.id}');
  });
});
