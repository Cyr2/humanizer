import { useEffect, useState } from "react";
import { type Entry, forget, history } from "../lib/history.ts";
import { Appear } from "./Appear.tsx";
import { JobCard } from "./JobCard.tsx";

const DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

export function HistoryScreen() {
  const [entries, setEntries] = useState<Entry[]>();
  useEffect(() => {
    void history().then(setEntries);
  }, []);
  return (
    <main className="safe-area mx-auto flex max-w-column flex-col gap-4 lg:max-w-read lg:gap-5">
      <header className="flex flex-col gap-1 pt-6 lg:pt-12">
        <h1 className="text-title leading-tight font-semibold">Historique</h1>
        <p className="text-sm text-ink-2">Gardé dans ce navigateur seulement. Le serveur ne garde rien.</p>
      </header>
      {entries?.length === 0 && (
        <p className="surface rounded-card p-5 text-sm text-ink-2">
          Les documents que tu fais relire ici apparaîtront dans cette liste.
        </p>
      )}
      <div className="flex flex-col gap-4 lg:gap-5">
        {entries?.map((entry, index) => (
          <Appear key={entry.id} index={index}>
            <div className="flex flex-col gap-1.5">
              <p className="px-1 text-xs text-ink-2">{DATE.format(entry.at)}</p>
              <JobCard
                job={{ ...entry, status: "done", step: "fichier", progress: 1 }}
                onDismiss={() => void forget(entry.id).then(setEntries)}
              />
            </div>
          </Appear>
        ))}
      </div>
    </main>
  );
}
