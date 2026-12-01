import type { Options, query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

/** One model call: a system prompt and a user message in, the reply's text out; `onText` hears it as it is written. */
export type Ask = (system: string, prompt: string, onText?: (delta: string) => void) => Promise<string>;
export type QueryFn = typeof sdkQuery;

/** `sonnet` or `opus`; the alias follows the newest model of each family. */
export const modelSchema = z.enum(["sonnet", "opus"]).default("sonnet");

export class BusyError extends Error {
  constructor() {
    super("Le correcteur est très demandé en ce moment. Réessaie dans quelques minutes.");
  }
}

type Credential = { name: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"; value: string };

/** Each token of CLAUDE_CODE_OAUTH_TOKEN (comma-separated), then ANTHROPIC_API_KEY: each run gets exactly one. */
export function credentialsOf(env: NodeJS.ProcessEnv): Credential[] {
  const tokens = (env.CLAUDE_CODE_OAUTH_TOKEN ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((value): Credential => ({ name: "CLAUDE_CODE_OAUTH_TOKEN", value }));
  const key = env.ANTHROPIC_API_KEY?.trim();
  return key ? [...tokens, { name: "ANTHROPIC_API_KEY", value: key }] : tokens;
}

/** The model's process gets what it runs on and its credential, never the server's other variables. */
const ALLOWED_ENV = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "LANG",
]);
function sdkEnv(env: NodeJS.ProcessEnv, credential: Credential | undefined): Record<string, string> {
  const set = Object.fromEntries(
    Object.entries(env).filter(
      (e): e is [string, string] => Boolean(e[1]) && (ALLOWED_ENV.has(e[0].toUpperCase()) || e[0].startsWith("NODE_")),
    ),
  );
  return credential ? { ...set, [credential.name]: credential.value } : set;
}

function options(system: string, env: NodeJS.ProcessEnv, credential: Credential | undefined): Options {
  return {
    systemPrompt: system,
    model: modelSchema.parse(env.HUMANIZER_MODEL || undefined),
    effort: "medium",
    maxTurns: 1,
    tools: [],
    permissionMode: "dontAsk",
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    // The reply as it is written: the progress follows the paragraph the model is on.
    includePartialMessages: true,
    env: sdkEnv(env, credential),
  };
}

// The SDK's messages arrive untyped: validate what is read.
const resultSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
});
const rateLimitSchema = z.object({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.object({ status: z.string(), resetsAt: z.number().optional() }),
});
const accountErrorSchema = z.object({
  type: z.literal("assistant"),
  error: z.enum(["rate_limit", "authentication_failed", "oauth_org_not_allowed", "account_on_hold", "billing_error"]),
});

/** This account cannot answer now; `resetsAt` in ms when the SDK says. */
class LimitError extends Error {
  constructor(readonly resetsAt?: number) {
    super("compte à sa limite");
  }
}

/** The limit this message announces, if any. */
function limitOf(message: unknown): LimitError | undefined {
  const limit = rateLimitSchema.safeParse(message);
  if (limit.success && limit.data.rate_limit_info.status === "rejected") {
    const at = limit.data.rate_limit_info.resetsAt;
    return new LimitError(at === undefined ? undefined : at * 1000);
  }
  return accountErrorSchema.safeParse(message).success ? new LimitError() : undefined;
}

const deltaSchema = z.object({
  type: z.literal("stream_event"),
  event: z.object({
    type: z.literal("content_block_delta"),
    delta: z.object({ type: z.literal("text_delta"), text: z.string() }),
  }),
});

async function run(query: QueryFn, prompt: string, opts: Options, onText?: (delta: string) => void): Promise<string> {
  let limited: LimitError | undefined;
  for await (const message of query({ prompt, options: opts })) {
    limited ??= limitOf(message);
    const delta = deltaSchema.safeParse(message);
    if (delta.success) onText?.(delta.data.event.delta.text);
    const result = resultSchema.safeParse(message);
    if (!result.success) continue;
    if (limited) throw limited;
    if (result.data.subtype !== "success" || result.data.is_error || result.data.result === undefined)
      throw new Error(`Le modèle s'est arrêté : ${result.data.subtype}`);
    return result.data.result;
  }
  throw limited ?? new Error("Le modèle n'a rien répondu");
}

const PAUSE_MS = 15 * 60_000;

/**
 * Calls the model through the Agent SDK, the same accounts as Annarrivé. An account at its limit rests until its
 * reset and the call goes to the next one. `query` is injected so tests never reach the network.
 */
export function createAsk(query: QueryFn, env: NodeJS.ProcessEnv = process.env, now: () => number = Date.now): Ask {
  const found = credentialsOf(env);
  // No account: the developer machine's own Claude Code login.
  const accounts: (Credential | undefined)[] = found.length > 0 ? found : [undefined];
  const restsUntil = new Map<number, number>();
  return async (system, prompt, onText) => {
    for (const [i, account] of accounts.entries()) {
      if ((restsUntil.get(i) ?? 0) > now()) continue;
      try {
        return await run(query, prompt, options(system, env, account), onText);
      } catch (error) {
        if (!(error instanceof LimitError)) throw error;
        const until = error.resetsAt ?? now() + PAUSE_MS;
        restsUntil.set(i, until);
        // A position, never the token: logs are not a place for secrets.
        console.error(`Compte ${i + 1} à sa limite jusqu'à ${new Date(until).toISOString()}`);
      }
    }
    throw new BusyError();
  };
}
