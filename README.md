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

## The support graph

`lib/graph/` takes a ticket through rules, sort, look up, policy, draft and check, and ends with a
reply, a proposed refund or cancellation that waits for approval, or a person. To run one ticket and
see each step (the side is `cloud` unless you say `mini`; the settings are under Models):

```sh
npm run ticket -- "Where is order A1036?" --side mini
```

## Database

One Postgres database holds the shop, the tickets, their runs and LangGraph's saved state. Set
`DATABASE_URL` (in `.env.local`, which git ignores), then make it ready. This is safe to run again;
it replaces the shop's rows with what `data/` says.

```sh
npm run db:setup
```

`lib/store.ts` holds the tickets and runs, and `lib/run.ts` carries out a run. A worker claims a run
with a lease and renews it while it works. When a lease ends, the run can be claimed again and carries
on from its last saved step, and the earlier worker can no longer write to it. To prove that on a real
database, with a fake model (run by hand, not in CI):

```sh
node --env-file-if-exists=.env.local scripts/prove-resume.mjs
```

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
