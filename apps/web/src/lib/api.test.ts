import { describe, expect, it } from "vitest";
import { linesOf } from "./api.ts";

const streamOf = (...chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });

describe("linesOf", () => {
  it("rebuilds lines cut across chunks, even inside an accent", async () => {
    const bytes = new TextEncoder().encode('{"a":"é"}\n{"b":1}');
    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 7));
        controller.enqueue(bytes.slice(7));
        controller.close();
      },
    });
    const lines: string[] = [];
    for await (const line of linesOf(cut)) lines.push(line);
    expect(lines).toEqual(['{"a":"é"}', '{"b":1}']);
  });

  it("skips blank lines", async () => {
    const lines: string[] = [];
    for await (const line of linesOf(streamOf("a\n\n", "b\n"))) lines.push(line);
    expect(lines).toEqual(["a", "b"]);
  });
});
