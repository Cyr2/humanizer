import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProcessEvent, processEventSchema } from "@humanizer/protocol";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { Ask } from "../src/pipeline/llm.ts";

/** Fixes "fautive" in the first pass; the review agrees. */
const ask: Ask = async (_system, prompt) => {
  const items = JSON.parse(prompt) as { id: number; text?: string; original?: string; proposition?: string }[];
  const edits = items
    .filter((i) => i.text?.includes("fautive"))
    .map((i) => ({ id: i.id, text: (i.text ?? "").replace("fautive", "juste"), reason: "Faute" }));
  const unchanged = items.map((i) => i.id).filter((id) => !edits.some((e) => e.id === id));
  return JSON.stringify({ edits, unchanged });
};

const events = async (response: Response): Promise<ProcessEvent[]> =>
  (await response.text())
    .trim()
    .split("\n")
    .map((line) => processEventSchema.parse(JSON.parse(line)));

const post = (app: ReturnType<typeof createApp>, fields: Record<string, string | File>, headers = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return app.request("/api/process", { method: "POST", body: form, headers });
};

describe("POST /api/process", () => {
  const app = createApp({ ask, allow: () => true });

  it("streams the steps and the corrected pasted text", async () => {
    const response = await post(app, { mode: "humaniser", text: "Une phrase fautive.\n\nUne autre." });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const all = await events(response);
    expect(all.map((e) => (e.type === "step" ? e.step : e.type))).toEqual([
      "lecture",
      "start",
      "reecriture",
      "reecriture",
      "relecture",
      "fichier",
      "done",
    ]);
    const done = all.at(-1);
    expect(done?.type === "done" && done.text).toBe("Une phrase juste.\n\nUne autre.");
    expect(done?.type === "done" && done.changes[0]?.parts).toContainEqual({ kind: "added", text: "juste" });
  });

  it("returns a file under a new name", async () => {
    const file = new File(["Texte fautive."], "mot.txt", { type: "text/plain" });
    const done = (await events(await post(app, { mode: "fautes", file }))).at(-1);
    expect(done?.type === "done" && done.files[0]?.name).toBe("mot-relu.txt");
    expect(done?.type === "done" && Buffer.from(done.files[0]?.base64 ?? "", "base64").toString()).toBe("Texte juste.");
  });

  it("refuses a language it does not support, without touching the text", async () => {
    const text = "El equipo trabajó durante tres meses en el proyecto, pero los resultados no están claros todavía.";
    const last = (await events(await post(app, { mode: "humaniser", text }))).at(-1);
    expect(last).toEqual({ type: "error", message: expect.stringContaining("Langue non prise en charge") });
  });

  it("answers « Le traitement a échoué » when the model sends nothing usable, never a clean text", async () => {
    const empty = createApp({ ask: async () => "", allow: () => true });
    const last = (await events(await post(empty, { mode: "humaniser", text: "Une phrase fautive." }))).at(-1);
    expect(last).toEqual({ type: "error", message: "Le traitement a échoué, réessaie." });
  });

  it("says why a file cannot be read", async () => {
    const file = new File(["x"], "image.png");
    const last = (await events(await post(app, { mode: "humaniser", file }))).at(-1);
    expect(last).toEqual({ type: "error", message: expect.stringContaining(".png") });
  });

  it("hides unexpected errors behind a plain sentence", async () => {
    const broken = createApp({
      ask: async () => {
        throw new TypeError("secret interne");
      },
      allow: () => true,
    });
    const last = (await events(await post(broken, { mode: "humaniser", text: "Bonjour." }))).at(-1);
    expect(last?.type === "error" && last.message).not.toContain("secret");
  });

  it("refuses a bad mode, an empty form and a visitor over the limit", async () => {
    expect((await post(app, { mode: "autre", text: "a" })).status).toBe(400);
    expect((await post(app, { mode: "fautes" })).status).toBe(400);
    const limited = createApp({ ask, allow: (visitor) => visitor !== "1.2.3.4" });
    expect((await post(limited, { mode: "fautes", text: "a" }, { "cf-connecting-ip": "1.2.3.4" })).status).toBe(429);
  });
});

describe("the rest of the app", () => {
  it("answers health and serves the built web, its routes landing on the shell", async () => {
    const dist = mkdtempSync(join(tmpdir(), "web-"));
    writeFileSync(join(dist, "index.html"), "<html>app</html>");
    const app = createApp({ ask, allow: () => true, webDist: dist });
    expect(await (await app.request("/api/health")).json()).toEqual({ ok: true });
    expect(await (await app.request("/historique")).text()).toBe("<html>app</html>");
    expect((await app.request("/assets/vieux.js")).status).toBe(404);
    expect((await app.request("/api/rien")).status).toBe(404);
  });
});
