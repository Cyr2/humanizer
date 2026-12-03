import { Check, Copy, Download } from "lucide-react";
import { useState } from "react";
import { download } from "../lib/files.ts";
import type { Done } from "../lib/jobs.ts";
import { Button } from "../ui/controls.tsx";
import { CheckDraw, CountUp } from "./DoneMark.tsx";

const SHOWN = 4;

function Changes({ changes }: { changes: Done["changes"] }) {
  const [all, setAll] = useState(false);
  if (changes.length === 0) return null;
  const shown = all ? changes : changes.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="px-1 text-xs font-semibold text-ink-2">Ce qui a changé</h3>
      <ul className="flex flex-col gap-2">
        {shown.map((change, i) => (
          // The list never reorders: its position is its identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: changes have no id and stay in document order.
          <li key={i} className="rounded-field bg-on-color/70 px-3.5 py-3 font-serif text-sm leading-relaxed">
            {change.parts.map((part, k) =>
              part.kind === "removed" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: parts are fixed once received.
                <del key={k} className="text-removed decoration-removed decoration-[1.5px]">
                  {part.text}
                </del>
              ) : part.kind === "added" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: parts are fixed once received.
                <ins key={k} className="rounded bg-added-wash px-0.5 text-added no-underline [del+&]:ms-1">
                  {part.text}
                </ins>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: parts are fixed once received.
                <span key={k}>{part.text}</span>
              ),
            )}
            {change.reason && <span className="mt-1.5 block font-sans text-xs text-ink-2">{change.reason}</span>}
          </li>
        ))}
      </ul>
      {changes.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="min-h-11 self-start px-1 text-sm font-medium text-action-deep"
        >
          {all ? "Voir moins" : `Voir les ${changes.length} changements`}
        </button>
      )}
    </div>
  );
}

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      icon={copied ? <Check size={18} /> : <Copy size={18} />}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? "Copié" : "Copier le texte"}
    </Button>
  );
}

/** The author's notes to themself: kept in the document, listed so none is forgotten before handing it in. */
function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="rounded-field bg-note-wash px-3.5 py-3 text-sm text-note">
      <p className="font-semibold">
        {notes.length > 1 ? `${notes.length} notes de l'auteur conservées` : "1 note de l'auteur conservée"}
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {notes.map((note) => (
          <li key={note}>« {note} »</li>
        ))}
      </ul>
    </div>
  );
}

/** A finished document: how much changed, its files, and each change with its reason. */
export function Result({ result, celebrate = false }: { result: Done; celebrate?: boolean }) {
  const count = result.changes.length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <CheckDraw celebrate={celebrate} />
        <span className="text-[1.875rem] leading-none font-semibold tabular-nums">
          <CountUp value={count} celebrate={celebrate} />
        </span>
        <p className="text-sm leading-snug text-ink-2">
          {count === 0
            ? "Rien à corriger : le texte était déjà propre."
            : `${count > 1 ? "passages modifiés" : "passage modifié"} sur ${result.paragraphs} ${result.paragraphs > 1 ? "paragraphes" : "paragraphe"}.`}
          {!result.notice && result.files.length > 0 && !result.text && " Mise en forme identique à l'original."}
        </p>
      </div>
      {result.notice && <p className="text-xs text-ink-2">{result.notice}</p>}
      <Notes notes={result.notes ?? []} />
      {result.text !== undefined ? (
        <>
          <p className="max-h-72 overflow-y-auto rounded-field bg-on-color/70 px-3.5 py-3 font-serif text-sm leading-relaxed whitespace-pre-wrap select-text">
            {result.text}
          </p>
          <CopyText text={result.text} />
        </>
      ) : (
        result.files.map((file, i) => (
          <Button
            key={file.name}
            variant={i === 0 ? "filled" : "glass"}
            icon={<Download size={18} />}
            onClick={() => download(file)}
          >
            <span className="truncate">Télécharger {file.name}</span>
          </Button>
        ))
      )}
      <Changes changes={result.changes} />
    </div>
  );
}
