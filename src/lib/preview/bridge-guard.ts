import { z } from 'zod';

/**
 * Parent-side validation of Runtime Bridge messages (blueprint v4.1 §4.3.4).
 *
 * A message is accepted only when ALL of the following hold:
 *   1. `event.source === iframe.contentWindow`  (it really is our frame)
 *   2. `event.origin === 'null'`               (sandboxed, opaque origin)
 *   3. the payload matches the Zod schema for its `type`
 *   4. `payload.token === <the random token minted for this render>`
 *
 * Anything else is dropped and counted, never acted on.
 */

export const BRIDGE_ORIGIN = 'null';

const Base = {
  token: z.string().min(8).max(128),
  projectId: z.string().min(1).max(120).optional(),
};

const ConsoleSchema = z.object({
  ...Base,
  type: z.literal('console'),
  level: z.enum(['log', 'info', 'warn', 'error', 'debug']),
  args: z.array(z.string()),
});

const ErrorSchema = z.object({
  ...Base,
  type: z.literal('error'),
  message: z.string(),
  source: z.string(),
  line: z.number(),
  column: z.number(),
  stack: z.string(),
});

const RejectionSchema = z.object({
  ...Base,
  type: z.literal('unhandledrejection'),
  message: z.string(),
  stack: z.string(),
});

const ReadySchema = z.object({
  ...Base,
  type: z.literal('ready'),
  href: z.string(),
});

const LoadedSchema = z.object({
  ...Base,
  type: z.literal('loaded'),
});

const StorageSchema = z.object({
  ...Base,
  type: z.literal('storage'),
  kind: z.enum(['localStorage', 'sessionStorage']),
  op: z.enum(['set', 'remove', 'clear']),
  key: z.string().max(200).optional(),
  value: z.string().max(100_000).optional(),
});

/** M4 §2 P1.5: the user picked one element for a targeted change. */
const SelectionSchema = z.object({
  ...Base,
  type: z.literal('selection'),
  selector: z.string().min(1).max(500),
  tagName: z.string().min(1).max(64),
  textContent: z.string().max(4000),
  outerHTML: z.string().max(20_000),
});

/** Select Element mode was switched on or off inside the frame (incl. Escape). */
const SelectionModeSchema = z.object({
  ...Base,
  type: z.literal('selection-mode'),
  enabled: z.boolean(),
});

export const BridgeMessageSchema = z.discriminatedUnion('type', [
  ConsoleSchema,
  ErrorSchema,
  RejectionSchema,
  ReadySchema,
  LoadedSchema,
  StorageSchema,
  SelectionSchema,
  SelectionModeSchema,
]);

export type BridgeMessage = z.infer<typeof BridgeMessageSchema>;

export type BridgeRejectReason = 'source' | 'origin' | 'shape' | 'token';

export type BridgeGuardResult =
  | { ok: true; message: BridgeMessage }
  | { ok: false; reason: BridgeRejectReason; detail: string };

export type BridgeGuardInput = {
  expectedToken: string;
  expectedProjectId: string;
  iframeWindow: Window | null;
  event: { source: unknown; origin: string; data: unknown };
};

export function guardBridgeMessage(input: BridgeGuardInput): BridgeGuardResult {
  const { expectedToken, expectedProjectId, iframeWindow, event } = input;

  if (!iframeWindow || event.source !== iframeWindow) {
    return { ok: false, reason: 'source', detail: 'message source is not this preview iframe' };
  }
  if (event.origin !== BRIDGE_ORIGIN) {
    return { ok: false, reason: 'origin', detail: `unexpected origin: ${event.origin}` };
  }

  const parsed = BridgeMessageSchema.safeParse(event.data);
  if (!parsed.success) {
    return { ok: false, reason: 'shape', detail: 'payload does not match the bridge schema' };
  }
  if (parsed.data.projectId !== undefined && parsed.data.projectId !== expectedProjectId) {
    return { ok: false, reason: 'shape', detail: 'payload is for a different project' };
  }
  if (parsed.data.token !== expectedToken) {
    return { ok: false, reason: 'token', detail: 'bridge token mismatch' };
  }

  return { ok: true, message: parsed.data };
}

/** Fresh random token for one render of the sandbox. */
export function createBridgeToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
