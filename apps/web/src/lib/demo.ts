import type { ProcessEvent } from "@humanizer/protocol";

/** Dev aid behind `?demo`: plays a believable 32-paragraph treatment in about 20 seconds, without the server. */
const PARAGRAPHS = 32;
const REASONS = [
  "Faute d'accord",
  "Tournure d'IA retirée",
  "Répétition évitée",
  "Coquille",
  "Phrase allégée",
  "Ponctuation",
  "Formule creuse retirée",
];
const HITS = [2, 5, 6, 11, 14, 19, 23, 27, 30];

export function demoDocument(_input: unknown, _mode: unknown, onEvent: (event: ProcessEvent) => void): Promise<void> {
  const events: [number, ProcessEvent][] = [
    [300, { type: "step", step: "lecture", progress: 0 }],
    [1200, { type: "start", paragraphs: PARAGRAPHS }],
  ];
  let at = 1200;
  for (const step of ["reecriture", "relecture"] as const) {
    for (let id = 0; id < PARAGRAPHS; id++) {
      at += step === "reecriture" ? 320 : 180;
      events.push([at, { type: "step", step, progress: Math.round((id / PARAGRAPHS) * 100) / 100 }]);
      if (HITS.includes(id) && (step === "reecriture" || id % 2 === 1))
        events.push([at + 90, { type: "found", step, id, reason: REASONS[id % REASONS.length] ?? "Coquille" }]);
    }
  }
  events.push([at + 600, { type: "step", step: "fichier", progress: 0 }]);
  const changes = HITS.map((id) => ({
    parts: [
      { kind: "same" as const, text: "Le stage " },
      { kind: "removed" as const, text: "a permis de" },
      { kind: "added" as const, text: "m'a appris à" },
      { kind: "same" as const, text: " travailler en équipe." },
    ],
    reason: REASONS[id % REASONS.length] ?? "",
  }));
  events.push([
    at + 1400,
    { type: "done", paragraphs: PARAGRAPHS, changes, files: [], text: "Texte de démonstration." },
  ]);
  return new Promise((resolve) => {
    for (const [ms, event] of events) setTimeout(() => onEvent(event), ms);
    setTimeout(resolve, at + 1500);
  });
}
