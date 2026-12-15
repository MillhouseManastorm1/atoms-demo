import type { RunEvent } from '@/lib/types';

/**
 * Turns raw run events (persisted in `messages.events_json`, or arriving live
 * from the NDJSON stream) into the Activity Card step rows.
 *
 * Only what an event actually asserts becomes a row: `file.end` is a completed
 * write, `version.created` is a committed version. Heartbeats are counted
 * separately and never rendered as progress (§4.1.4 real-event separation).
 */

export type StepKind = 'plan' | 'write' | 'switch' | 'version' | 'note';

export type StepCard = {
  key: string;
  kind: StepKind;
  title: string;
  detail?: string;
  /** File the step touched, so the row can jump to the Code panel. */
  path?: string;
};

export type StepCards = {
  cards: StepCard[];
  heartbeats: number;
};

function text(value: unknown, limit = 160): string {
  const raw = typeof value === 'string' ? value : '';
  return raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw;
}

export function stepCardsFromEvents(events: RunEvent[]): StepCards {
  const cards: StepCard[] = [];
  let heartbeats = 0;

  events.forEach((event, index) => {
    const key = `${event.type}-${index}`;
    switch (event.type) {
      case 'plan':
        cards.push({
          key,
          kind: 'plan',
          title: 'Plan',
          detail: text(event.text ?? event.plan ?? ''),
        });
        break;
      case 'file.start': {
        const path = text(event.path, 120);
        cards.push({ key, kind: 'write', title: `Write file ${path}`, detail: 'streaming', path });
        break;
      }
      case 'file.end': {
        const path = text(event.path, 120);
        const existing = cards.findIndex((card) => card.kind === 'write' && card.path === path);
        if (existing >= 0) {
          cards[existing] = { ...cards[existing], detail: 'written' };
        } else {
          cards.push({ key, kind: 'write', title: `Write file ${path}`, detail: 'written', path });
        }
        break;
      }
      case 'agent.switch':
        cards.push({
          key,
          kind: 'switch',
          title: `${text(event.agent, 40) || 'Agent'} · ${text(event.role, 40) || 'Engineer'}`,
        });
        break;
      case 'version.created':
        cards.push({
          key,
          kind: 'version',
          title: `Version ${String(event.number ?? '?')} created`,
          detail: text(event.source, 24),
        });
        break;
      case 'run.started':
        cards.push({ key, kind: 'note', title: 'Run started' });
        break;
      case 'run.completed':
        cards.push({
          key,
          kind: 'note',
          title: 'Run completed',
          detail: event.mock === true ? 'mock stream — no DB write in M1' : undefined,
        });
        break;
      case 'run.failed':
        cards.push({ key, kind: 'note', title: 'Run failed', detail: text(event.message) });
        break;
      case 'run.aborted':
        cards.push({ key, kind: 'note', title: 'Stopped by user', detail: text(event.reason, 40) });
        break;
      case 'heartbeat':
        heartbeats += 1;
        break;
      default:
        break;
    }
  });

  return { cards, heartbeats };
}
