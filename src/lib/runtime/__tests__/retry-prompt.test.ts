import { describe, expect, it } from 'vitest';
import type { AgentRunInput } from '@/lib/runtime/types';
import { alexSystemPrompt, buildAlexUserPrompt, buildRetryUserPrompt } from '@/lib/runtime/prompts';
import { buildContext } from '@/lib/runtime/context';

/**
 * The retry is the only automatic recovery in the pipeline (§4.2), so the
 * correction it sends has to match the reason the first answer was rejected:
 * a truncated file needs "write less", a missing tag needs "follow the
 * protocol", a rule violation needs "respect the limits". These assertions pin
 * that mapping down, and pin the size budget the prompt carries.
 */

const input = {
  runId: 'r1',
  requestId: 'q1',
  workspaceId: 'w1',
  projectId: 'p1',
  mode: 'team',
  trigger: 'prompt',
  prompt: 'Build a pricing section with three tiers.',
  currentFiles: { 'index.html': '<!doctype html><html><body></body></html>' },
  recentMessages: [],
  versionHistory: [],
} as AgentRunInput;

describe('retry prompt', () => {
  it('sends the truncation correction when the output hit the ceiling', () => {
    const text = buildRetryUserPrompt('unclosed <atoms_file> for index.html', 'x'.repeat(20000), 'truncated');
    expect(text).toContain('cut off by the server output ceiling');
    expect(text).toContain('characters so the block closes');
    // The excerpt is deliberately short: the retry must not spend its own
    // output budget re-reading the body it is trying to replace.
    expect(text).not.toContain('x'.repeat(600));
    expect(text).toContain('…');
  });

  it('sends the protocol correction when the answer carried no file block', () => {
    const text = buildRetryUserPrompt('the answer contained no <atoms_file> block', 'Sure! Here is a plan.', 'protocol');
    expect(text).toContain('did not contain a machine-readable <atoms_file> block');
    expect(text).toContain('must start with <atoms_plan>');
    // A short protocol miss is quoted whole — the model can see what it did.
    expect(text).toContain('Sure! Here is a plan.');
  });

  it('sends the rule correction on a validation failure', () => {
    const text = buildRetryUserPrompt('file exceeds the 80KB per-file budget', '<atoms_file path="index.html"></atoms_file>', 'validation');
    expect(text).toContain('broke a project rule');
    expect(text).not.toContain('output ceiling');
  });

  it('always states the reason it was given', () => {
    const reason = 'unclosed <atoms_file> for index.html (output 6123 chars, finish_reason=length, 81000ms)';
    expect(buildRetryUserPrompt(reason, 'partial', 'truncated')).toContain(reason);
  });
});

describe('alex prompt size budget', () => {
  it('states the output budget the truncation path depends on', () => {
    const system = alexSystemPrompt(input);
    expect(system).toContain('12,000 characters');
    expect(system).toContain('thrown away');
  });

  it('repeats the tag contract as the last block of the user turn', () => {
    const context = buildContext({ files: input.currentFiles, messages: [], versions: [] });
    const user = buildAlexUserPrompt({ input, context, brief: 'Three tiers.' });
    const tail = user.slice(user.lastIndexOf('REMINDER'));
    expect(tail).toContain('<atoms_file path="index.html">');
    expect(tail).toContain('discarded by the server');
  });
});
