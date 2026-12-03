import { describe, expect, it, vi } from "vitest";
import { createRateLimit, limitAsk } from "../src/limits.ts";
import {
  chunksOf,
  correct,
  keepApostrophes,
  missingIds,
  notesIn,
  parseReply,
  UnavailableError,
  watchReply,
} from "../src/pipeline/correct.ts";
import { type Ask, BusyError, createAsk, credentialsOf, type QueryFn } from "../src/pipeline/llm.ts";

const isReview = (system: string) => system.startsWith("Tu es relecteur");

/** The ids of the paragraphs a prompt sent (a reminder may follow the JSON after a blank line). */
const idsIn = (prompt: string) => (JSON.parse(prompt.split("\n\n")[0] ?? "[]") as { id: number }[]).map((p) => p.id);

/** A well-formed reply: the edits, every other id sent listed as unchanged. */
const reply = (prompt: string, edits: { id: number; text: string; reason?: string }[]) =>
  JSON.stringify({ edits, unchanged: idsIn(prompt).filter((id) => !edits.some((e) => e.id === id)) });

describe("parseReply", () => {
  it("reads JSON wrapped in a code block, notes and unchanged optional", () => {
    expect(parseReply('```json\n{"edits":[{"id":1,"text":"a"}]}\n```')).toEqual({
      edits: [{ id: 1, text: "a", reason: "" }],
      notes: [],
      unchanged: [],
    });
  });

  it("throws without JSON", () => {
    expect(() => parseReply("désolé")).toThrow();
  });
});

describe("missingIds", () => {
  it("names every id sent that is neither edited nor listed unchanged", () => {
    const parsed = parseReply('{"edits":[{"id":1,"text":"a"}],"unchanged":[2]}');
    expect(missingIds(parsed, new Set([1, 2, 3]))).toEqual([3]);
    expect(missingIds(parseReply('{"edits":[]}'), new Set([4]))).toEqual([4]);
  });
});

describe("author notes", () => {
  it("finds notes in brackets or parentheses and TODOs, not citations", () => {
    expect(notesIn("Un rythme soutenu (préciser le rythme), voir [1] et [à compléter]. TODO : chiffres")).toEqual([
      "(préciser le rythme)",
      "[à compléter]",
      "TODO : chiffres",
    ]);
  });

  it("keeps a paragraph whose rewrite drops a note, and lists the notes", async () => {
    const paragraphs = ["Un rythme soutenu (préciser le rythme), avec une pente.", "Texte fautif."];
    const ask: Ask = async (system, prompt) =>
      isReview(system)
        ? JSON.stringify({ edits: [], notes: ["inventée", "Texte"], unchanged: idsIn(prompt) })
        : reply(prompt, [
            { id: 0, text: "Un rythme soutenu, avec une pente.", reason: "Note retirée" },
            { id: 1, text: "Texte juste.", reason: "Faute" },
          ]);
    const result = await correct({ paragraphs, language: "fr", mode: "humaniser", ask });
    expect(result.text).toEqual([paragraphs[0], "Texte juste."]);
    expect(result.notes).toEqual(["(préciser le rythme)", "Texte"]);
  });
});

describe("watchReply", () => {
  it("follows the paragraph being written and each edit once its reason is complete", () => {
    const ids: number[] = [];
    const edits: [number, string][] = [];
    const live = watchReply({ onId: (id) => ids.push(id), onEdit: (id, reason) => edits.push([id, reason]) });
    const reply =
      '{"edits":[{"id":3,"text":"Un \\"mot\\" {ici}","reason":"Faute d\'accord"},{"id":7,"text":"Deux","reason":"Tic d\\u2019IA"}]}';
    // Streamed twice, as the SDK did in production: each change is still told once.
    for (const copy of [reply, reply]) for (let i = 0; i < copy.length; i += 9) live.push(copy.slice(i, i + 9));
    expect(ids).toEqual([3, 7]);
    expect(edits).toEqual([
      [3, "Faute d'accord"],
      [7, "Tic d’IA"],
    ]);
  });
});

describe("keepApostrophes", () => {
  it("puts back the curly apostrophe a paragraph was typed with", () => {
    expect(keepApostrophes("L’endurance d’abord", "L'endurance et l'équilibre d'abord")).toBe(
      "L’endurance et l’équilibre d’abord",
    );
  });

  it("leaves a paragraph typed with straight apostrophes as the model wrote it", () => {
    expect(keepApostrophes("L'endurance d'abord", "L'endurance d'abord")).toBe("L'endurance d'abord");
    expect(keepApostrophes("Sans apostrophe", "L'idée")).toBe("L'idée");
  });
});

describe("chunksOf", () => {
  it("cuts by size and keeps a long paragraph alone", () => {
    const paragraphs = ["a".repeat(5000), "b".repeat(5000), "c".repeat(20_000), "d", "e"];
    expect(chunksOf(paragraphs, [0, 1, 2, 3, 4])).toEqual([[0, 1], [2], [3, 4]]);
  });
});

describe("correct", () => {
  const paragraphs = ["Une fente passe mal ?", "Phrase juste.", "", "Les élèves d'associent."];

  it("applies the rewrite, then the reviewer's last word", async () => {
    const ask: Ask = async (system, prompt) => {
      if (isReview(system)) {
        expect(JSON.parse(prompt)).toContainEqual({
          id: 0,
          original: paragraphs[0],
          proposition: "Si une fente est mal exécutée,",
        });
        return reply(prompt, [
          { id: 0, text: "Si une fente est difficile ou inconfortable,", reason: "Sens d'origine rétabli" },
        ]);
      }
      return reply(prompt, [
        { id: 0, text: "Si une fente est mal exécutée,", reason: "Phrase sans verbe" },
        { id: 3, text: "Les élèves associent.", reason: "Faute" },
        // An id outside the document is ignored.
        { id: 9, text: "inventé" },
      ]);
    };
    const steps: string[] = [];
    const result = await correct({
      paragraphs,
      language: "fr",
      mode: "humaniser",
      ask,
      onProgress: (step, fraction) => {
        if (fraction === 1) steps.push(step);
      },
    });
    expect(result.text).toEqual([
      "Si une fente est difficile ou inconfortable,",
      "Phrase juste.",
      "",
      "Les élèves associent.",
    ]);
    expect([...result.reasons]).toEqual([
      [0, "Sens d'origine rétabli"],
      [3, "Faute"],
    ]);
    expect(steps).toEqual(["reecriture", "relecture"]);
  });

  it("asks again once when the reply is not JSON", async () => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce("Voici :")
      .mockImplementation(async (_system, prompt) => reply(prompt, []));
    await correct({ paragraphs, language: "fr", mode: "fautes", ask });
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it("fails the whole document when one chunk fails twice, never a half-treated text", async () => {
    const paragraphs = ["a".repeat(11_000), "b".repeat(11_000)];
    const ask: Ask = async (system, prompt) => {
      const ids = idsIn(prompt);
      if (isReview(system) && ids.includes(1)) throw new Error("coupure");
      return reply(
        prompt,
        ids.map((id) => ({ id, text: `${id} corrigé` })),
      );
    };
    await expect(correct({ paragraphs, language: "fr", mode: "humaniser", ask })).rejects.toBeInstanceOf(
      UnavailableError,
    );
  });

  it("gets through a chunk that fails once", async () => {
    const ask = vi
      .fn<Ask>()
      .mockRejectedValueOnce(new Error("coupure"))
      .mockImplementation(async (_system, prompt) =>
        reply(prompt, [{ id: 3, text: "Les élèves associent.", reason: "Faute" }]),
      );
    const { text } = await correct({ paragraphs, language: "fr", mode: "fautes", ask });
    expect(text[3]).toBe("Les élèves associent.");
  });

  it("never takes an empty reply for a clean text", async () => {
    const ask: Ask = async () => JSON.stringify({ edits: [] });
    await expect(correct({ paragraphs, language: "fr", mode: "humaniser", ask })).rejects.toBeInstanceOf(
      UnavailableError,
    );
  });

  it("fails when a paragraph is missing from the reply, even if the model says it read everything", async () => {
    // Paragraph 3 is neither edited nor listed unchanged, twice in a row.
    const ask: Ask = async () => JSON.stringify({ edits: [], unchanged: [0, 1] });
    await expect(correct({ paragraphs, language: "fr", mode: "humaniser", ask })).rejects.toBeInstanceOf(
      UnavailableError,
    );
  });

  it("keeps a paragraph whose rewrite merges or splits its lines", async () => {
    const lines = ["Ligne une\nLigne deux fautif"];
    const ask: Ask = async (_system, prompt) =>
      reply(prompt, [{ id: 0, text: "Ligne une ligne deux juste", reason: "Faute" }]);
    const { text, reasons } = await correct({ paragraphs: lines, language: "fr", mode: "humaniser", ask });
    expect(text).toEqual(lines);
    expect(reasons.size).toBe(0);
  });

  it("never hands back an em dash, even where the model left one", async () => {
    const cv = [
      "Jordan Smith — Product Designer",
      "Acme — Senior Designer",
      "2021 – 2023",
      "Led the redesign — a big change — of the app, see https://example.com/a—b and `a—b`.",
    ];
    // The model handles one separator itself and reports it: still not a change to list.
    const ask: Ask = async (_system, prompt) =>
      reply(prompt, [{ id: 1, text: "Acme - Senior Designer", reason: "Tiret cadratin en séparateur" }]);
    const { text, reasons } = await correct({ paragraphs: cv, language: "en", mode: "humaniser", ask });
    expect(text).toEqual([
      "Jordan Smith - Product Designer",
      "Acme - Senior Designer",
      "2021 – 2023",
      "Led the redesign - a big change - of the app, see https://example.com/a—b and `a—b`.",
    ]);
    // Not a change to report.
    expect(reasons.size).toBe(0);
  });

  it("writes the English rules into the prompts of an English text", async () => {
    const systems: string[] = [];
    const ask: Ask = async (system, prompt) => {
      systems.push(system);
      return reply(prompt, []);
    };
    await correct({ paragraphs: ["It is important to note that it works."], language: "en", mode: "humaniser", ask });
    expect(systems.every((s) => s.includes("Le document est en anglais") && s.includes("delve into"))).toBe(true);
  });

  it("fails rather than hand back an untouched document when every call fails", async () => {
    const ask: Ask = async () => {
      throw new Error("hors ligne");
    };
    await expect(correct({ paragraphs, language: "fr", mode: "humaniser", ask })).rejects.toBeInstanceOf(
      UnavailableError,
    );
  });

  it("stops at once when every account is busy", async () => {
    const ask: Ask = async () => {
      throw new BusyError();
    };
    await expect(correct({ paragraphs, language: "fr", mode: "humaniser", ask })).rejects.toBeInstanceOf(BusyError);
  });
});

/** A fake SDK query that yields the given messages for each call, in order. */
function fakeQuery(...runs: unknown[][]) {
  const calls: Record<string, unknown>[] = [];
  const query = ((params: { options: Record<string, unknown> }) => {
    calls.push(params.options);
    const messages = runs[calls.length - 1] ?? [];
    return (async function* () {
      yield* messages;
    })();
  }) as unknown as QueryFn;
  return { query, calls };
}

describe("createAsk", () => {
  const success = { type: "result", subtype: "success", result: '{"edits":[]}' };
  const limited = [
    { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 2000 } },
    { type: "result", subtype: "error_during_execution", is_error: true },
  ];

  it("returns the result's text, with only the credential and system variables", async () => {
    const { query, calls } = fakeQuery([success]);
    const ask = createAsk(query, { CLAUDE_CODE_OAUTH_TOKEN: "t1", SECRET: "x", PATH: "/bin" });
    expect(await ask("système", "texte")).toBe('{"edits":[]}');
    expect(calls[0]?.env).toEqual({ PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "t1" });
    expect(calls[0]?.tools).toEqual([]);
  });

  it("moves to the next account when one is at its limit, and lets it rest", async () => {
    const { query, calls } = fakeQuery(limited, [success], [success]);
    const ask = createAsk(query, { CLAUDE_CODE_OAUTH_TOKEN: "t1,t2" }, () => 1000);
    await ask("s", "p");
    await ask("s", "p");
    expect(calls.map((c) => (c.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN)).toEqual(["t1", "t2", "t2"]);
  });

  it("says busy when every account is at its limit", async () => {
    const { query } = fakeQuery(limited);
    await expect(createAsk(query, { CLAUDE_CODE_OAUTH_TOKEN: "t1" })("s", "p")).rejects.toBeInstanceOf(BusyError);
  });

  it("throws on a failed run", async () => {
    const { query } = fakeQuery([{ type: "result", subtype: "error_max_turns" }]);
    await expect(createAsk(query, {})("s", "p")).rejects.toThrow(/error_max_turns/);
  });

  it("lists tokens then the API key", () => {
    expect(credentialsOf({ CLAUDE_CODE_OAUTH_TOKEN: " a , b ", ANTHROPIC_API_KEY: "k" }).map((c) => c.value)).toEqual([
      "a",
      "b",
      "k",
    ]);
  });
});

describe("limits", () => {
  it("counts a visitor's documents over the last hour", () => {
    let now = 0;
    const allow = createRateLimit(2, () => now);
    expect([allow("a"), allow("a"), allow("a"), allow("b")]).toEqual([true, true, false, true]);
    now = 3_600_001;
    expect(allow("a")).toBe(true);
  });

  it("runs at most the given number of calls at once", async () => {
    let running = 0;
    let most = 0;
    const slow: Ask = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      return "";
    };
    const ask = limitAsk(slow, 2);
    await Promise.all([1, 2, 3, 4, 5].map(() => ask("s", "p")));
    expect(most).toBe(2);
  });
});
