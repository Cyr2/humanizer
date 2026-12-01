# Humanizer

Glisse un document, récupère-le relu : sans fautes ni tics d'écriture d'IA, sans que le sens change, avec la mise en forme d'origine.

- Formats : Word (.docx), OpenDocument (.odt), texte, Markdown, HTML, RTF et PDF, ou du texte collé.
- Deux modes : « Humaniser » (fautes et tics d'IA) ou « Fautes seulement ».
- Chaque document passe deux fois par le modèle : une réécriture, puis une relecture qui compare chaque phrase à l'original et rétablit le sens quand il a glissé.
- Pas de compte. Le serveur ne garde rien ; l'historique reste dans le navigateur.

## Lancer en local

```bash
pnpm install
cp .env.example .env   # facultatif : sans clé, la connexion Claude Code de la machine sert
pnpm dev               # web sur :5173, API sur :8787
pnpm verify            # lint, types, tests, build
```

## Déploiement

Une image Docker (`Dockerfile`), déployée par Coolify à chaque merge sur `main`. Healthcheck : `GET /api/health` sur le port 8787. Variables : voir `.env.example`.
