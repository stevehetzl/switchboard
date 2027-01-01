# Setting up and running Switchboard

The short version is in the [README](../README.md).

## Run it

You need Node 24 (`.nvmrc`), a Postgres database and an [OpenRouter](https://openrouter.ai) key. Put the settings in `.env.local`, which git ignores, or in Vercel.

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | The Postgres database |
| `OPENROUTER_API_KEY` | The key for OpenRouter, for the cloud side |
| `VISITOR_SECRET` | A long random string (`openssl rand -hex 32`). It signs the visitor's cookie and keys the hash of their address. Changing it hides earlier tickets from those who sent them |
| `INVOKEDB_API_KEY` | For the mini: see [The worker on the mini](#the-worker-on-the-mini) |
| `INVOKEDB_BASE` | Optional: another address than `https://api.invokedb.com` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `OWNER_GITHUB_ID` | For the owner: see [Owner sign-in](#owner-sign-in) |
| `CLOUD_MODEL` | Optional: the model on OpenRouter, until the owner picks one on the switch |
| `MINI_MODEL` | Optional: the model on Ollama, likewise |
| `OLLAMA_URL` | Optional: Ollama's OpenAI-compatible address (default `http://localhost:11434/v1`) |

The site needs the first three. Without them it says that the demo isn't set up yet.

```sh
npm install
npm run db:setup # make the database ready (see Database)
npm run dev      # http://localhost:3000
npm run lint
npm test         # node:test, in test/
npm run build
```

More commands are under [The support graph](how-it-works.md#the-support-graph) (run one ticket), [Scoring a model](#scoring-a-model), [Database](#database), [Models](#models) and [The worker on the mini](#the-worker-on-the-mini).

The site's title, and the description that search engines read, are in `site.json`; the home page's words are in `app/page.tsx`. CI (`.github/workflows/ci.yml`) runs lint, the tests and the build on every pull request, with the Node version in `.nvmrc`. How changes are made here: [`AGENTS.md`](../AGENTS.md).

## The worker on the mini

`scripts/worker.mjs` runs the mini's tickets with Ollama, one at a time. It only calls out: to the
database, to InvokeDB, and to Ollama on the same machine.

**The bell.** Neon's free plan has too few hours for a worker that asks the database for work all day,
so the two sides meet in a small [InvokeDB](https://invokedb.com) table, `switchboard_mini`
(`lib/bell.ts`). The site rings there when a mini ticket is sent or decided and when the switch changes.
The worker reads it every 30 seconds while the switch is on Mini and every minute while it's on Cloud, and
checks in there every minute, also while it works. That is about 134,000 calls a month on Mini and 90,000
on Cloud, plus the site's. A ticket or a flip of the switch is heard at the next look. It asks the
database only after a ring, when it starts, after an error, and once an hour in case a ring was lost. The
table holds nothing of a ticket.

To set it up:

1. In InvokeDB, make a table `switchboard_mini` with three text columns: `name`, `value` and `at`.
2. Make a read-write API key for that table only. Set it as `INVOKEDB_API_KEY` in Vercel and in the
   mini's `.env.local`. Without it the site shows the mini as offline. (`INVOKEDB_BASE` is only for
   another address than `https://api.invokedb.com`.)
3. On the mini, with Ollama running and the model pulled:

```sh
pm2 start ecosystem.config.cjs && pm2 save   # start it, also after a reboot
pm2 logs switchboard-worker                  # read it
pm2 restart switchboard-worker               # after a new version, or a change to .env.local
pm2 stop switchboard-worker
```

`npm run worker` runs it by hand. If Ollama isn't running or lacks the switch's model, the worker checks
in as not ready and claims nothing until that changes. A stop lets the model call under way finish, for
up to a minute, and gives the run back. After a crash the run is claimed again once its lease has ended,
about a minute later. Either way it carries on from its last saved step. Leave Ollama's own unloading of
an idle model on: the machine needs that memory for other things.

## Owner sign-in

The owner signs in with GitHub. Signed in, they can decide any ticket, also see those that aren't public,
and have no limit on how many they send; theirs don't count toward the site's limit. A ticket is still at most 1,000
characters, and OpenRouter's credit limit still holds. There are no accounts for visitors.

Sign-in asks GitHub for no scope, only the public profile, and doesn't keep GitHub's token. The
session is a signed cookie that lasts 7 days.

To set it up, make an OAuth app on GitHub: Settings › Developer settings › OAuth Apps › New OAuth
App. Give it the site's address as the homepage URL, and that address followed by `/auth/callback`
as the authorization callback URL (locally, `http://localhost:3000/auth/callback`; an OAuth app has
one callback URL, so local use needs an app of its own). Then generate a client secret, and set these
in `.env.local` or in Vercel:

| Variable | What it is |
| --- | --- |
| `GITHUB_CLIENT_ID` | The OAuth app's client ID |
| `GITHUB_CLIENT_SECRET` | The OAuth app's client secret |
| `SESSION_SECRET` | A random string of at least 32 characters that signs sessions (`openssl rand -hex 32` makes one) |
| `OWNER_GITHUB_ID` | The numeric id of the owner's account, not the login, which can change hands: the `id` at `https://api.github.com/users/<login>` |

With any of them missing or unusable there is no sign-in: the link is hidden, `/auth/github`,
`/auth/callback` and `/auth/signout` answer 404, and the rest of the site works as
before. Signing out removes the cookie from that browser; changing `SESSION_SECRET` ends every
session.

## Scoring a model

`evals/tickets.json` holds 40 made-up tickets, 20 plain and 20 hard, each with what should come of it.
This runs the graph on them, one at a time, and scores it (run by hand only: it calls the model, and
it refuses to run where `CI` is set):

```sh
npm run eval -- --side cloud
npm run eval -- --side mini --model qwen3.5:9b --limit 5
```

It prints the score of each part (category, order id, language, needs a person, the policy's result,
how it ends, what the reply must say and must not), the misses, and the time, tokens and cost. A reply
that says something it must not fails its ticket, whatever else is right. It stops once the cost
reaches `--max-usd` (default 0.25). The full result, with the set's version, the commit, the side and
the model, is written as JSON to `evals/results/`, which git ignores. A ticket that waits for approval
is scored as it waits: nothing is approved. Each ticket in the file also has the `facts` its drafts were
written from, and in `notPassed` every draft that the check rejected, or that the model check failed on
(`unchecked`), with the reason.

The scoring is plain code (`lib/score.ts`): no model judges another. What a reply says is read by
patterns, so look at the misses it prints before you trust a small difference between two models. When
you change a ticket or a pattern, raise the set's `version`.

## Database

One Postgres database holds the shop, the tickets, their runs and LangGraph's saved state. Set
`DATABASE_URL` (in `.env.local`, which git ignores), then make it ready. This is safe to run again;
it replaces the shop's rows with what `data/` says. Run it again when a new version changes
`db/schema.sql`: until then the site says that the demo isn't set up.

```sh
npm run db:setup
```

`lib/store.ts` holds the tickets and runs, and `lib/run.ts` carries out a run. A worker claims a run
with a lease and renews it while it works. When a lease ends, the run can be claimed again and carries
on from its last saved step, and the earlier worker can no longer write to it. The earlier try may
have asked a model for the step that runs again, so that step's tokens and cost, and the run's, show as
not reported (on the mini the cost stays $0). A run that was claimed
5 times without finishing is ended as failed at the next claim, and passed to a person. A pause for
approval starts the count again, and a claim that a stopping worker gives back (`release`) doesn't
count. To prove the resume on a real database, with a fake model (run by hand, not in CI):

```sh
node --env-file-if-exists=.env.local scripts/prove-resume.mjs
```

## Models

`lib/model.ts` calls OpenRouter for the cloud and Ollama for the mini. Its settings are
`OPENROUTER_API_KEY`, `CLOUD_MODEL`, `OLLAMA_URL` and `MINI_MODEL` (see [Run it](#run-it)); all but
the key have a default.

To try one, send it a line (the settings can sit in `.env.local`, which git ignores):

```sh
node --env-file-if-exists=.env.local scripts/try-model.mjs mini "Say hello"
node --env-file-if-exists=.env.local scripts/try-model.mjs cloud "Where is order A1001?" --json
```
