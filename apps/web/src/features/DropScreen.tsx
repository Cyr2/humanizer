import { MAX_CHARS, type Mode } from "@humanizer/protocol";
import { ClipboardPaste, Upload } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type DragEvent, useId, useRef, useState } from "react";
import { ACCEPT, screen } from "../lib/files.ts";
import { useJobs } from "../lib/jobs.ts";
import { Button, SegmentedControl } from "../ui/controls.tsx";
import { Appear } from "./Appear.tsx";
import { JobCard } from "./JobCard.tsx";

const MODES = [
  { value: "humaniser", label: "Humaniser" },
  { value: "fautes", label: "Fautes seulement" },
];

function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    onFiles([...event.dataTransfer.files]);
  };
  return (
    <section
      aria-label="Déposer des fichiers"
      className="surface drop-zone relative flex rounded-card p-2.5"
      data-over={over || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <div className="drop-frame flex flex-1 flex-col items-center justify-center gap-2.5 rounded-[1.25rem] px-5 py-8 text-center lg:py-12">
        <span
          className="drop-icon grid size-14.5 place-items-center rounded-[1.125rem] bg-action-wash text-action-deep"
          aria-hidden
        >
          <Upload size={28} strokeWidth={1.8} />
        </span>
        <p className="text-lg font-semibold">Glisse tes fichiers ici</p>
        <p className="max-w-[26ch] text-xs text-ink-2">
          Word, PDF, OpenDocument, texte ou Markdown, jusqu'à 25 Mo chacun
        </p>
        <div className="mt-1.5">
          <Button variant="filled" onClick={() => input.current?.click()}>
            Choisir des fichiers
          </Button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            onFiles([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </div>
    </section>
  );
}

function PasteField({ onText }: { onText: (text: string) => void }) {
  const [text, setText] = useState("");
  const id = useId();
  const tooLong = text.length > MAX_CHARS;
  return (
    <section className="surface flex flex-col gap-3 rounded-card p-3">
      <label htmlFor={id} className="flex items-center justify-between px-1 text-sm font-medium text-ink-2">
        Ou colle ton texte
        <ClipboardPaste size={20} className="text-ink-3" aria-hidden />
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={text ? 6 : 2}
        placeholder="Un mail, un paragraphe, une lettre…"
        className="w-full flex-1 resize-y rounded-[0.875rem] lg:min-h-40 bg-on-color/70 px-3 py-2.5 text-md text-ink outline-none placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-action"
      />
      {tooLong && <p className="px-1 text-xs text-removed">Ce texte dépasse 150 pages : coupe-le en plusieurs fois.</p>}
      {text.trim() && !tooLong && (
        <Button
          variant="filled"
          onClick={() => {
            onText(text);
            setText("");
          }}
        >
          Corriger ce texte
        </Button>
      )}
    </section>
  );
}

export function DropScreen() {
  const [mode, setMode] = useState<Mode>("humaniser");
  const [refused, setRefused] = useState<string>();
  const { jobs, add, dismiss } = useJobs();
  const onFiles = (files: File[]) => {
    const { ok, refused } = screen(files);
    setRefused(refused);
    if (ok.length > 0)
      add(
        ok.map((file) => ({ file })),
        mode,
      );
  };
  return (
    <main className="safe-area mx-auto flex max-w-column flex-col gap-4 lg:max-w-wide lg:gap-5">
      <header className="flex flex-col gap-4 pt-6 lg:flex-row lg:items-end lg:justify-between lg:pt-12">
        <div className="flex flex-col gap-1">
          <h1 className="text-title leading-tight font-semibold">Humanizer</h1>
          <p className="text-sm text-ink-2">Ton texte relu et rendu naturel, sans changer ce qu'il dit.</p>
        </div>
        <SegmentedControl
          aria-label="Ce qu'on corrige"
          items={MODES}
          value={mode}
          onValueChange={(value) => setMode(value === "fautes" ? "fautes" : "humaniser")}
        />
      </header>
      {/* Desktop: the two ways in side by side, at the same height. */}
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
        <DropZone onFiles={onFiles} />
        <PasteField onText={(text) => add([{ text }], mode)} />
      </div>
      {refused && (
        <p role="alert" className="rounded-field bg-danger-wash px-3.5 py-2.5 text-sm text-removed">
          {refused}
        </p>
      )}
      {jobs.length > 0 && (
        <section
          aria-label="Documents"
          className={`grid items-start gap-3 lg:gap-5 ${jobs.length > 1 ? "lg:grid-cols-2" : ""}`}
        >
          <AnimatePresence initial={false}>
            {jobs.map((job, index) => (
              <Appear key={job.id} index={index}>
                <JobCard job={job} onDismiss={() => dismiss(job.id)} />
              </Appear>
            ))}
          </AnimatePresence>
        </section>
      )}
    </main>
  );
}
