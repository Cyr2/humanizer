# Humanizer

humanizer.dpessin.fr: on glisse un document (ou on colle un texte), il revient relu, sans fautes ni tics d'IA, au même format et avec la même mise en forme. Pas de compte, pas de stockage côté serveur.

## Architecture

Même stack et même déploiement qu'Annamour et Annarrivé.

- `packages/protocol` : schémas zod partagés (modes, événements du flux, limites).
- `apps/server` : Hono. `POST /api/process` répond en NDJSON (étapes puis `done` ou `error`).
  - `formats/` : un lecteur par format. Chaque document devient une liste de paragraphes, et `render` ne réécrit que ceux qui ont changé. Word, ODT et HTML gardent leurs octets autour des changements (`markup.ts`), et `redistribute.ts` répartit le nouveau texte sur les runs pour garder gras, liens et styles. RTF sort en .docx + .txt. Un PDF passe par Word (`formats/pdf.ts`) : `pdf/pdftool.py` le reconstruit en .docx structuré avec pdf2docx puis répare la structure (titres, en-têtes et pieds de page, notes, tableaux, listes), le .docx est corrigé comme les autres, LibreOffice l'exporte en PDF avec des polices complètes, et `pdftool.py check` contrôle l'export. En cas d'échec, seul le .docx corrigé est rendu, avec le message qui le dit. On n'écrit jamais dans le PDF d'origine et on n'annonce jamais une mise en page identique. Tout cela ne tourne que dans l'image Docker (Debian) ; la CI le vérifie avec `scripts/pdf-smoke.ts`.
  - `pipeline/` : passe 1 (réécriture, ou fautes seulement), puis passe 2 (relecteur de fidélité). Un morceau dont la relecture échoue garde son texte d'origine. Les règles viennent de la relecture d'un rapport de stage ; ne pas les assouplir sans cas réel.
  - `prompts/humanizer.md` : le skill humanizer (MIT, voir `prompts/LICENSE-humanizer`).
- `apps/web` : React + Tailwind 4 + glisse. On n'importe jamais glisse en direct, on passe par `src/ui/controls.tsx`. Direction « iOS natif » (maquette C). Les valeurs brutes vivent dans `styles/tokens.css`. L'historique reste dans le navigateur (IndexedDB).

## Règles

- `pnpm verify` doit passer (lint, types, tests, build). Sous Windows, lancer pnpm depuis PowerShell.
- TypeScript strict : pas de `any`, pas de `!`. zod valide tout ce qui vient de dehors, y compris les réponses du modèle.
- Les messages pour l'utilisateur sont en français, disent quoi faire et ne s'excusent pas.
- Interface : cibles de 44 px, contraste 4.5:1, focus visible, mouvement réduit respecté.
- Les secrets vivent dans `.env` (jamais commité) et dans Coolify.
- Git : jamais de commit sur main. Une branche et une PR par sujet (`feat/…`, `fix/…`). Messages en français au présent (« Ajoute … »). Aucune signature d'outil ou d'assistant dans les commits ni les PR.
