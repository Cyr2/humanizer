import type { Mode, ProcessEvent, Step } from "@humanizer/protocol";
import { create } from "zustand";
import { processDocument } from "./api.ts";
import { remember } from "./history.ts";

export type Done = Extract<ProcessEvent, { type: "done" }>;

export type Job = {
  id: string;
  name: string;
  mode: Mode;
  at: number;
  status: "waiting" | "running" | "done" | "error";
  step: Step;
  /** 0 to 1 over the whole treatment. */
  progress: number;
  result?: Done;
  error?: string;
};

/** Where each step starts and how much of the bar it fills: the two passes are the long part. */
const SPAN: Record<Step, [number, number]> = {
  lecture: [0, 0.05],
  reecriture: [0.05, 0.5],
  relecture: [0.55, 0.4],
  fichier: [0.95, 0.05],
};
export const overall = (step: Step, progress: number) => SPAN[step][0] + SPAN[step][1] * progress;

type Input = { file: File } | { text: string };
type State = {
  jobs: Job[];
  add: (inputs: Input[], mode: Mode) => void;
  dismiss: (id: string) => void;
};

export const useJobs = create<State>((set, get) => {
  const update = (id: string, patch: Partial<Job>) =>
    set({ jobs: get().jobs.map((job) => (job.id === id ? { ...job, ...patch } : job)) });

  const apply = (job: Job, event: ProcessEvent) => {
    if (event.type === "step")
      update(job.id, { status: "running", step: event.step, progress: overall(event.step, event.progress) });
    else if (event.type === "error") update(job.id, { status: "error", error: event.message });
    else {
      update(job.id, { status: "done", progress: 1, result: event });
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
        queue = queue.then(() => processDocument(input, mode, (event) => apply(job, event)));
      }
    },
    dismiss: (id) => set({ jobs: get().jobs.filter((job) => job.id !== id) }),
  };
});
