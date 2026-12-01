import { type Mode, type ProcessEvent, processEventSchema } from "@humanizer/protocol";

/** Splits a byte stream into lines, however the chunks fall. */
export async function* linesOf(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) yield line;
  }
  if (buffer.trim()) yield buffer;
}

const NETWORK = "Le serveur ne répond pas. Vérifie ta connexion et réessaie.";

/** Sends one document and reports each event of its treatment; ends on `done` or `error`. */
export async function processDocument(
  input: { file: File } | { text: string },
  mode: Mode,
  onEvent: (event: ProcessEvent) => void,
): Promise<void> {
  const form = new FormData();
  form.set("mode", mode);
  if ("file" in input) form.set("file", input.file);
  else form.set("text", input.text);
  let response: Response;
  try {
    response = await fetch("/api/process", { method: "POST", body: form });
  } catch {
    onEvent({ type: "error", message: NETWORK });
    return;
  }
  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => undefined);
    const message =
      body && typeof body === "object" && "message" in body && typeof body.message === "string"
        ? body.message
        : NETWORK;
    onEvent({ type: "error", message });
    return;
  }
  let ended = false;
  try {
    for await (const line of linesOf(response.body)) {
      const event = processEventSchema.parse(JSON.parse(line));
      ended ||= event.type === "done" || event.type === "error";
      onEvent(event);
    }
  } catch {
    // Read below as a stream cut short.
  }
  // The stream stopped before its end (server restarted, connection cut).
  if (!ended) onEvent({ type: "error", message: "Le traitement a été coupé en route. Réessaie." });
}
