import { z } from "zod";

const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  WEB_DIST: z.string().optional(),
  /** Documents one visitor may send per hour: the app has no accounts, this is what keeps it from being drained. */
  DOCS_PER_HOUR: z.coerce.number().int().positive().default(30),
  /** Model calls running at once over the whole server. */
  PARALLEL_CALLS: z.coerce.number().int().positive().default(6),
});
export type Config = z.infer<typeof configSchema>;

/** Empty variables (as in .env.example) count as unset. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const parsed = configSchema.safeParse(set);
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")} : ${i.message}`).join("\n"));
  return parsed.data;
}
