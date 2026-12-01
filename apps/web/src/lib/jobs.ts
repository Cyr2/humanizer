import type { Mode, ProcessEvent, Step } from "@humanizer/protocol";
import { create } from "zustand";
import { processDocument } from "./api.ts";
import { demoDocument } from "./demo.ts";
import { remember } from "./history.ts";
import { overall } from "./progress.ts";

export type Done = Extract<ProcessEvent, { type: "done" }>;
/** A change spotted live; `n` is its rank in the stream, a stable key. */
export type Found = Omit<Extract<ProcessEvent, { type: "found" }>, "type"> & { n: number };

export type Job = {
  id: string;
  name: string;
  mode: Mode;
  at: number;
  status: "waiting" | "running" | "done" | "error";
  step: Step;
  /** 0 to 1 over the whole treatment. */
  progress: number;
  /** Paragraphs in the document, once read. */
  total?: number;
  /** Changes spotted live, in the order the model wrote them. */
  found?: Found[];
  result?: Done;
  error?: string;
};

type Input = { file: File } | { text: string };
type State = {
  jobs: Job[];
  add: (inputs: Input[], mode: Mode) => void;
  dismiss: (id: string) => void;
};

// Dev only (`?demo` on `pnpm dev`): fake events to look at the progress screen without the server. Gone from builds.
const demo = import.meta.env.DEV && location.search.includes("demo");
const run = demo ? demoDocument : processDocument;

export const useJobs = create<State>((set, get) => {
  const update = (id: string, patch: (job: Job) => Partial<Job>) =>
    set({ jobs: get().jobs.map((job) => (job.id === id ? { ...job, ...patch(job) } : job)) });

  const apply = (job: Job, event: ProcessEvent) => {
    if (event.type === "step")
      update(job.id, () => ({ status: "running", step: event.step, progress: overall(event.step, event.progress) }));
    else if (event.type === "start") update(job.id, () => ({ status: "running", total: event.paragraphs }));
    else if (event.type === "found")
      update(job.id, (now) => ({
        found: [
          ...(now.found ?? []),
          { step: event.step, id: event.id, reason: event.reason, n: now.found?.length ?? 0 },
        ],
      }));
    else if (event.type === "error") update(job.id, () => ({ status: "error", error: event.message }));
    else {
      update(job.id, () => ({ status: "done", progress: 1, result: event }));
      void remember({ id: job.id, name: job.name, mode: job.mode, at: job.at, result: event });
    }
  };

  // One document at a time: the server already splits each one over several calls.
  let queue = Promise.resolve();
  return {
    jobs: [],
    add: (inputs, mode) => {
      for (const input of inputs) {
        const job: Job = {
          id: crypto.randomUUID(),
          name: "file" in input ? input.file.name : "Texte collé",
          mode,
          at: Date.now(),
          status: "waiting",
          step: "lecture",
          progress: 0,
        };
        set({ jobs: [job, ...get().jobs] });
        queue = queue.then(() => run(input, mode, (event) => apply(job, event)));
      }
    },
    dismiss: (id) => set({ jobs: get().jobs.filter((job) => job.id !== id) }),
  };
});

if (demo) useJobs.getState().add([{ text: "démo" }], "humaniser");
