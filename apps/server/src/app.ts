import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { MAX_FILE_BYTES, modeSchema, type ProcessEvent } from "@humanizer/protocol";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";
import { stream } from "hono/streaming";
import { loadDocument, loadPasted, UnreadableError } from "./formats/index.ts";
import { UnavailableError } from "./pipeline/correct.ts";
import { UnsupportedLanguageError } from "./pipeline/language.ts";
import { type Ask, BusyError } from "./pipeline/llm.ts";
import { processDocument, TooLongError } from "./process.ts";

/** Errors whose message is written for the person; any other is logged and replaced by a generic sentence. */
const SHOWN = [UnreadableError, TooLongError, BusyError, UnavailableError, UnsupportedLanguageError];

/** The sentence the person reads; an unexpected error is logged and never shown as is. */
function messageOf(error: unknown): string {
  if (error instanceof Error && SHOWN.some((type) => error instanceof type)) return error.message;
  console.error("Traitement en échec", error);
  return "Ce document n'a pas pu être traité. Réessaie, ou envoie-le dans un autre format.";
}

/** Cloudflare puts the visitor's address in this header; without it (local dev), everyone is one visitor. */
const visitorOf = (c: Context) =>
  c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0] ?? "local";

export function createApp(deps: { ask: Ask; allow: (visitor: string) => boolean; webDist?: string }) {
  const app = new Hono();
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        // blob: for glisse, which builds some of its glass in a worker from its own script.
        workerSrc: ["'self'", "blob:"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
      },
    }),
  );
  app.get("/api/health", (c) => c.json({ ok: true }));

  app.post(
    "/api/process",
    // A file, its name and the mode: a little over the file itself.
    bodyLimit({
      maxSize: MAX_FILE_BYTES + 64 * 1024,
      onError: (c) => c.json({ message: "Ce fichier dépasse 25 Mo." }, 413),
    }),
    async (c) => {
      const form = await c.req.formData();
      const mode = modeSchema.safeParse(form.get("mode"));
      const file = form.get("file");
      const text = form.get("text");
      if (!mode.success) return c.json({ message: "Mode inconnu." }, 400);
      if (!(file instanceof File) && typeof text !== "string") return c.json({ message: "Aucun document reçu." }, 400);
      if (!deps.allow(visitorOf(c)))
        return c.json(
          { message: "Tu as envoyé beaucoup de documents cette heure-ci. Réessaie un peu plus tard." },
          429,
        );
      const load =
        file instanceof File
          ? async () => loadDocument(file.name, new Uint8Array(await file.arrayBuffer()))
          : async () => loadPasted(String(text));
      // NDJSON lines, typed as an event stream: Traefik's compression and Cloudflare buffer anything else until the
      // end (measured: every step arrived at once after 29 s), and Cloudflare cuts a reply silent for 100 s.
      c.header("Content-Type", "text/event-stream; charset=utf-8");
      c.header("Cache-Control", "no-cache, no-transform");
      c.header("X-Accel-Buffering", "no");
      return stream(c, async (out) => {
        const send = (event: ProcessEvent) => out.write(`${JSON.stringify(event)}\n`);
        // A blank line now and then while the model thinks: the client skips it, the proxies see the line alive.
        const heartbeat = setInterval(() => void out.write("\n"), 15_000);
        out.onAbort(() => clearInterval(heartbeat));
        try {
          for await (const event of processDocument({
            load,
            mode: mode.data,
            ask: deps.ask,
            pasted: !(file instanceof File),
          }))
            await send(event);
        } catch (error) {
          await send({ type: "error", message: messageOf(error) });
        } finally {
          clearInterval(heartbeat);
        }
      });
    },
  );
  app.all("/api/*", (c) => c.json({ message: "Introuvable." }, 404));

  if (deps.webDist) {
    const webDist = deps.webDist;
    app.use("/*", compress());
    app.use("/*", serveStatic({ root: webDist }));
    app.get("/assets/*", (c) => c.text("Fichier introuvable", 404));
    app.get("/*", async (c) => c.html(await readFile(join(webDist, "index.html"), "utf8")));
  }
  return app;
}
