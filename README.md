# switchboard

A LangGraph support agent for a made-up shop that runs in the cloud or on a Mac mini at the flip of a switch

A [Next.js](https://nextjs.org) app (App Router, TypeScript).

```sh
npm install
npm run dev      # http://localhost:3000
npm run lint
npm test         # node:test, in test/
npm run build
```

The name and description on the home page are in `site.json`. CI (`.github/workflows/ci.yml`)
runs lint, the tests and the build on every pull request, with the Node version in `.nvmrc`.
How changes are made here: `AGENTS.md`.

## Models

`lib/model.ts` calls OpenRouter for the cloud and Ollama for the mini. Its settings are environment
variables; all but the key have a default:

- `OPENROUTER_API_KEY`: the key for OpenRouter. The cloud side needs it.
- `CLOUD_MODEL`: the model on OpenRouter.
- `OLLAMA_URL`: Ollama's OpenAI-compatible address (default `http://localhost:11434/v1`).
- `MINI_MODEL`: the model on Ollama.

To try one, send it a line (the settings can sit in `.env.local`, which git ignores):

```sh
node --env-file-if-exists=.env.local scripts/try-model.mjs mini "Say hello"
node --env-file-if-exists=.env.local scripts/try-model.mjs cloud "Where is order A1001?" --json
```
