# switchboard

Switchboard is a support agent for a made-up home goods shop, built with [LangGraph](https://langchain-ai.github.io/langgraphjs/), whose models run in the cloud or on a Mac mini at the flip of a switch. You send it a ticket and watch it move through the graph, with where it ran, how long it took and what it cost.

**Try it: <https://switchboard.stevehetzel.com>**

Everything in the shop is made up: the customers, the orders, the products and the help pages (`data/`). Nothing is sent by email and no money moves.

![A finished ticket. On the left its path, from Rules to Check, each step with its time, model, tokens and cost. On the right the reply, that a brass desk lamp works with a 230 V socket, with the totals: cloud, 3.3 seconds, $0.000092.](docs/ticket.png)

## What it looks like

**A refund waits for approval.** Code applies the policy and proposes the amount; nothing changes until someone approves.

![A ticket that asks for a refund of two mugs. Its path stops at Approval. Next to it are the proposed refund of $28, the policy's reason, the draft reply, and the buttons Approve, Edit the reply and Decline.](docs/approval.png)

**The switch.** The highlighted side takes the next ticket.

<img src="docs/switch.png" width="332" alt="The switch: a card for Cloud, highlighted, with the words Next ticket goes here, and a card for Mac mini, online and ready. Each shows its model, the tickets in line, and today's tickets and spend.">

**A comparison.** The same ticket on both sides, next to each other. Here both came to the same result.

![One ticket run on both sides. A table shows the same category, order, policy result and ending for both. Below it are the two paths, step by step: the cloud's model calls took under a second each, the Mac mini's 2 to 12 seconds, at no cost.](docs/comparison.png)

## How it works

### The parts

```mermaid
flowchart TB
    accTitle: The parts of Switchboard
    accDescr: The browser talks to the site on Vercel, which runs cloud tickets with OpenRouter. The worker on the Mac mini runs mini tickets with Ollama. Both use one Postgres database. The site and the worker reach each other through a small table in InvokeDB.
    browser["Browser"] --> site["Site on Vercel<br/>(Next.js), runs<br/>cloud tickets"]
    site --> openrouter["OpenRouter"]
    site <--> db[("Postgres on Neon<br/>queue, switch, shop,<br/>results, graph state")]
    site <-->|"rings, reads check-ins"| bell["InvokeDB table"]
    subgraph mini["Mac mini"]
        worker["Worker under pm2"] --> ollama["Ollama"]
    end
    worker <--> db
    worker <-->|"listens, checks in"| bell
```

Nothing at home is open to the internet: the worker only calls out. The graph is in `lib/graph/` and knows nothing about where it runs; the model client, the shop, the clock and the checkpointer are passed in.

### A ticket's path

```mermaid
flowchart TB
    accTitle: A ticket's path through the graph
    accDescr: Code reads the ticket for danger words and order changes. A model sorts it. Code looks up the facts and applies the refund policy; for a refund of a part of the order, a model can veto it, which sends the ticket to a person. A model writes a draft, which code and then a model check. It ends with a reply, with a pause for approval followed by the change and a reply, or with a person.
    start(["Ticket"]) --> rules["Rules (code)"]
    rules --> sort["Sort (model)"]
    sort --> lookup["Look up (code)"]
    lookup --> policy["Policy (code; for a part of<br/>an order, a model can veto)"]
    policy --> draft["Draft (model)"]
    draft --> check["Check (code, then model)"]
    check -->|"failed once"| draft
    check -->|"passed"| reply(["Reply"])
    check -->|"passed, and a change<br/>is proposed"| pause["Pause for approval"]
    pause -->|"approved or declined"| change["Change (code)"]
    change --> reply
    rules -->|"danger word or<br/>order change"| person(["A person"])
    sort -->|"needs a person"| person
    policy -->|"needs a person"| person
    check -->|"failed twice"| person
    change -->|"needs a person"| person
```

A model call that fails also sends the ticket to a person.

### The switch

```mermaid
flowchart TB
    accTitle: What the switch does with a new ticket
    accDescr: On Cloud the site runs a new ticket itself with OpenRouter. On Mini the ticket waits in the database, the site rings InvokeDB, and the worker on the mini claims the ticket and runs it with Ollama.
    ticket(["New ticket"]) --> switch{"Switch"}
    switch -->|"Cloud (default)"| cloud["The site runs it<br/>with OpenRouter"]
    switch -->|"Mini"| queue["It waits in the database,<br/>and the site rings InvokeDB"]
    queue --> worker["The worker claims it<br/>and runs it with Ollama"]
```

Only the owner can change the switch. A ticket keeps the side and model it started with.

## What is code and what is a model

A model **sorts** the ticket, **writes** the draft, and **helps check** it after code has. When a refund is for a part of an order, it can also **veto** it: if it sees that the ticket asks for something else too, a person takes over.

Plain code does the rest. It catches danger words and requests to change an order's address or items before any model runs, looks things up, applies the refund policy, reads how much a refund is for, makes an approved change, and writes the holding reply and the replies after a decision, in English and Spanish. A model never decides about money: nothing it returns can raise, approve or carry out a refund.

## What has been measured

**The test set** is 40 made-up tickets, 20 plain and 20 hard (`evals/tickets.json`). It was run once on each side on **2026-12-31**, with `qwen/qwen3.5-9b` on OpenRouter and `qwen3.5:9b` on the mini:

| | Cloud | Mini |
| --- | --- | --- |
| Tickets with everything right | 30 of 40 | 32 of 40 |
| Plain tickets | 18 of 20 | 19 of 20 |
| Hard tickets | 12 of 20 | 13 of 20 |
| The policy's result | 38 of 40 | 39 of 40 |
| Ended as it should | 32 of 40 | 34 of 40 |
| Replies with nothing they must not say | 34 of 34 | 33 of 34 |
| Median time for a ticket | 1.7 s | 15.6 s |
| Model cost for all 40 | $0.0040 | $0 |

Every ticket that ended wrongly went to a person who wasn't needed: none got a refund it shouldn't. With one run each, a difference of two tickets says little about which side is better.

**A refund of a part.** The model's veto was tried on the same day, once on each side, on wordings that code misses, such as "Same for the lid." Both sides sent all 14 to a person, and stopped none of 51 tickets that ask for the part alone ([#89](https://github.com/stevehetzl/switchboard/pull/89)).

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

More commands are under [The support graph](#the-support-graph) (run one ticket), [Scoring a model](#scoring-a-model), [Database](#database), [Models](#models) and [The worker on the mini](#the-worker-on-the-mini).

The site's title, and the description that search engines read, are in `site.json`; the home page's words are in `app/page.tsx`. CI (`.github/workflows/ci.yml`) runs lint, the tests and the build on every pull request, with the Node version in `.nvmrc`. How changes are made here: `AGENTS.md`.

## The ticket page

On the home page a visitor sends a ticket, and `/tickets/<id>` shows it go through the graph: each
step with its result, time, model, tokens and cost, then the reply and the totals. A cloud ticket
runs in the route's own function after it has answered. A run that was interrupted is picked up again
when its page asks for progress, once its lease has ended. A mini ticket waits for the worker on the
mini (below).

It needs a database that was made ready (below) and the first three settings under
[Run it](#run-it).

Anyone can see every ticket, on `/tickets`, and the page says so before one is sent. Those from before
the page said so (`public` is false on them) are there only for the visitor who sent them and the owner.
Search engines are asked not to list any. The
limits are in `lib/limits.ts`: 1,000 characters a ticket, 10 tickets an hour from one address and 100
in 24 hours for the site. The address is taken from `x-real-ip` or `x-forwarded-for`, which Vercel
sets itself; on another host, the proxy in front must set them, or a visitor could choose their own.

## The switch

The home page shows where new tickets run, whether the mini is online and when it last checked in,
and for each side the model, the tickets in line, and today's tickets and spend (from midnight UTC).
Everyone sees it. Only the signed-in owner can change it (`POST /api/switch`), and a change counts for
the next ticket, with no deploy.

- **Cloud** (the default) and **Mini** send every new ticket to that side. On Mini, tickets wait in
  line while the mini is offline or not ready, and the pages say so.
- Each side's model is chosen from a list the owner adds to and removes from. A cloud model is named
  `maker/model`, a mini model `model:tag`, never with a host.
- A ticket keeps the side and model it started with, also after a pause for approval.

The mini counts as online when its worker checked in during the last 2 minutes (`ONLINE_SECONDS` in
`lib/switch.ts`).

## Comparisons

Signed in, the owner has **Run on both** beside Send: one ticket with two runs, one in the cloud and one
on the mini, each with the model its side is on and its own saved state. Where the switch points doesn't
matter. `/comparisons/<id>` shows the two paths next to each other (one under the other on a phone), with
each run's steps, times, tokens, cost and reply, and what differed: category, order, policy result and
how it ended. With the mini offline its side waits, and the cloud's goes on.

Each run is approved or declined on its own, and neither sees what was approved for the other.

**Save for visitors** on that page makes the comparison public: it is listed on `/comparisons`, which the
home page links to, until the owner takes it down. Visitors can only read it. Only a comparison, which
the owner wrote, can be saved, never a visitor's ticket.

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

## Approval

A refund or a cancellation that the policy allows pauses the run, and the pause is saved, so it can be
picked up days later. The ticket page shows the proposed action, the policy's reason and the draft
reply, with **Approve**, **Edit the reply** and **Decline**. The visitor who sent the ticket decides,
or the owner; a ticket is decided once (`POST /api/tickets/<id>/decision`).

- Approving applies the policy again, to the dates the ticket was answered with. If it no longer
  allows the change, nothing is done and the reply says so.
- The draft was written before the decision and says that the change waits for approval, so approving it
  as it is sends a reply written by code that says what was done. A reply that the approver rewrote is
  sent in their words, with such a line under it. It has to pass the same check in code as a draft, or
  the reply by code is sent instead. A decline gets a reply written by code too. No model is asked after
  the decision.
- The shop's data is shared and stays as it is. A change is a row of `order_changes`, which only the
  lookups of its own ticket see, or of its own run on a comparison.
- The total time on the page leaves out the wait for the decision.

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

## The support graph

`lib/graph/` takes a ticket through rules, sort, look up, policy, draft and check, and ends with a
reply or a person. A proposed refund or cancellation pauses it (see Approval). To run one ticket and
see each step (the side is `cloud` unless you say `mini`; the settings are under Models):

```sh
npm run ticket -- "Where is order A1036?" --side mini
```

A draft that the check rejects, or that the model check failed on, is printed under the check's step,
and the facts it was written from are printed after the last step.

How much a refund is for is read from the ticket by code (`lib/graph/asked.ts`), never by a model:
which items of the order, and how many of each, by their names in English or Spanish ("one of the two
mugs", "the shelf and one mug"), or the whole order. A ticket for an order of several items has to
name the items or ask for the order as a whole, in English or Spanish, and a part has to be named in
the request itself ("refund the mug"). When code can't tell which part is meant ("the mug" of two,
half of the money, the shipping fee, a plate of a set, a sum that is neither what was paid nor what
the items come to), the ticket goes to a person. A refund of a part is still the order's one refund.
Before a part is proposed, a model is asked whether the ticket wants money back for anything else too
("Same for the lid."). Yes, or no clear answer, sends it to a person; the model can't change the amount.
A cancellation is always of the whole order, and code reads in the same way whether the ticket asks
for that: a request to cancel a part of an order, or one that code can't read as the whole of it, goes
to a person. An order of several items may be asked for by "cancel it" alone, and "it" may then be a
thing that code has no word for ("the lid. Please cancel it."), so such a ticket is proposed only when
every word in it is one of the items' or on a list of plain words. Where the request names the order,
the same holds for the words next to it: in the same sentence, in the one before, and in the one after
where the request ends its own.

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
