# AGENTS.md

The single source of truth for coding agents in this repo (Claude Code, Codex, Cursor and
others). `CLAUDE.md` only imports this file.

## What this is

**A support agent for a made-up home goods shop, built with LangGraph.** The same agent runs in the
cloud or entirely on the owner's Mac mini, and the owner flips between them with a switch. Visitors
watch a ticket move through the graph and see where it ran, how long it took and what it cost. For the
owner it's also a bench for trying models. So far there is only the empty app: the work is on the board.

Decided by the owner:

- **The graph** is LangGraph's TypeScript version, in one module (`lib/graph/`) that knows nothing about
  where it runs. The model client, the shop, the clock and the checkpointer are passed in.
- **Two places run it:** a Vercel function for cloud tickets, and a worker on the Mac mini, under pm2, for
  mini tickets. The worker only calls out; nothing at home is open to the internet.
- **Models only sort, write and help check.** Plain code looks things up, applies the refund policy, and
  catches danger words and requests to change an order's address or items before any model runs. Those
  tickets go to a person.
- **A model can veto a refund of a part.** When code has read which items a refund is for and they are a
  part of the order, a model says whether the ticket asks for money back for anything else too. Yes, or no
  clear answer, sends it to a person. It can't raise, approve or carry out a refund. Don't add to the word
  lists in `lib/graph/asked.ts` for a further thing they miss.
- **One model client** for OpenRouter (cloud) and Ollama (mini). `qwen3.5:9b` on both sides to start,
  with thinking off. Requests to OpenRouter always send `data_collection: "deny"`.
- **One Postgres database**, on Neon, holds the queue, the switch, the shop, the results and LangGraph's
  saved state. Use plain Postgres and nothing specific to Neon.
- **The mini's worker is told of its work through InvokeDB**, a small table that the site rings in and the
  worker checks in to (`lib/bell.ts`), so that the database can sleep. Never poll the database.
- **The switch** is Cloud (the default) or Mini. Only the signed-in owner changes it. A ticket keeps
  the side and model it started with.
- **Money or a change to an order pauses for approval.** Visitors approve or decline on their own tickets;
  the owner can act on any. There are no accounts for visitors.
- **Code writes in English and Spanish only**: the holding reply and the replies after a decision. A
  ticket in any other language gets them in English, and no language is added.
- **Anyone can see every ticket**, on `/tickets`, and the page says so before one is sent. Those from
  before that rule (`public` is false) stay with the visitor who sent them and the owner.
- **A visitor** is a random id in a signed cookie, and decides only the tickets sent with it. The limits
  are 1,000 characters a ticket, 10 tickets an hour from one address (kept only as a keyed hash) and
  100 in any 24 hours for the site.
- **The owner** signs in with GitHub and is known by the account's numeric id. They see all tickets
  and have no limit on how many they send, and theirs don't count toward the site's 100. The 1,000
  characters and OpenRouter's credit limit still hold.
- **The switch's panel is public**, with each side's models, tickets and spend for the day, and the side
  that takes the next ticket. The owner clicks a side to switch to it. Everyone sees the same controls:
  for anyone but the owner they're disabled, and a tooltip says why.
- **A comparison** is one ticket that the owner runs on both sides, with a run and a saved state for
  each, and a pause for approval decided for each on its own. The owner can save it for visitors, who
  then see it on `/comparisons`, and can take it down again. A visitor's ticket is never saved.
- **Scorecards** go to agent-console (https://github.com/stevehetzl/agent-console), not to a page here.

Chosen while building, and not yet confirmed by the owner:

- **The mini is online** when it checked in during the last 2 minutes.
- **A mini ticket whose model is no longer in Ollama** waits in line, and its page says that the mini isn't
  ready. It isn't moved to another model. One that was decided needs no model and goes on.
- **Code takes a ticket for Spanish** only with a sign that French, Portuguese and Italian don't have (a
  word, a letter or an ending), or with a Spanish danger word or order change and nothing that reads as
  another language. A ticket that could be either is answered in English, a short Spanish one among them.
- **A day on the panel** starts at midnight UTC. The page doesn't say so.
- **A run is given up** after 5 claims that didn't finish it: it ends as failed, with a reply that says
  a person will read the ticket. A pause for approval starts the count again, and a claim given back on
  purpose doesn't count. Given up before a decision, its tokens and cost show as not reported.
- **Tokens and cost that aren't known** show as not reported, for the call and for its run, never as
  a smaller total. A request with no count back is taken to have used none only when it was refused with
  a 4xx (not a 408) or never connected. On the mini the cost is $0 all the same. A run carried on after
  a try that stopped records the step that was still to be saved as not reported, if that step calls a
  model.
- **After an approval** the draft, which says that the change waits for it, is not sent: code writes the
  reply. A reply that the approver rewrote is sent as written, with what was done under it.
- **A refund is for what the ticket asks**, which code reads from the items and counts it names, in
  English and Spanish. An order of several items needs them named, or a request for the order as a
  whole. What code can't tell goes to a person. A refund of a part is the order's one refund. For a
  part, what follows "with" or "con" goes to a person as a further thing, unless it names damage or a
  means of payment, starts with "no", or has only words on code's list of plain words. A card or cash
  counts as a means of payment only right after a word for paying.
- **A cancellation is of the whole order only.** Code reads that the ticket asks for that, as it reads a
  refund's items. A request to cancel a part, or one that code can't tell, goes to a person; so does one
  for several items that isn't in English or Spanish. For several items, a ticket that only says
  "cancel it", naming neither the order nor the items in that request, goes to a person when it has a
  word that is neither an item's nor on code's list of plain words. So does one that names the order
  in its request, or the items right after "cancel", and has such a word next to it: in the same
  sentence, in the one before, or in the one after where the request ends its own. The dots of an
  abbreviation such as "i.e." end no sentence.
- **Run on both** is a button beside Send, which only the owner sees. It sends what is in the box as a
  new ticket; a ticket that was already sent isn't run again.
- **The address help page** is a fact only for a ticket that has a word for a delivery address, in
  English, Spanish, French, Italian or Portuguese. An email, web or IP address doesn't count.
- **The runs of a comparison don't see each other's changes** to an order, so both can be approved for
  the same one.
- **A comparison can be saved at any point**, also while a run waits, and is shown as it then stands
  and goes on.

Not in the first version: real email or payments, visitor accounts, a third machine, fine-tuning, moving
a ticket from one side to the other halfway, and a different model for each step.

An issue that needs a choice not listed here names it; don't choose one on the side. Record each
choice here.

Stack: **Next.js 16** (App Router, TypeScript, React 19) on Node 24, on Vercel:
https://switchboard.stevehetzel.com.

Layout (folders that don't exist yet come with their issues):

- `app/`: pages and API routes.
- `lib/`: logic, with pure logic in its own modules so that it can be tested without the network. The
  tests import these `.ts` files directly, so use only type syntax that can be erased (no enums), and
  import between them with the `.ts` extension.
- `data/`: the made-up shop and the sample tickets.
- `evals/`: the test tickets that `npm run eval` scores a model on, and its results (gitignored).
- `db/schema.sql`: the database's schema, safe to run more than once.
- `scripts/`: commands run by hand, and the worker.
- `test/`: `node --test` tests, `*.test.mjs`.
- `site.json`: the site's name and description.

## Commands

Node 24 (`.nvmrc`). `npm install`, then `npm run dev` (http://localhost:3000). `npm test` runs the
tests, `npm run lint` ESLint and `npm run build` the production build, which also checks the types.

The agents check their work with:

`npm ci --no-audit --no-fund`, then `npm run lint`, `npm test` and `npm run build`.

## Rules

- Never commit secrets, keys, tokens or real connection strings.
- Stay in scope: a bug or follow-up found on the way becomes a new issue, not part of the branch.
- Never weaken a check (skip a rule, delete a test) to make it pass.
- No AI attribution in commits or PRs (no `Co-Authored-By`, no "Generated with").
- **No live calls in tests or CI.** Never call a model or a database from a test or the build: pass the
  client or `fetch` in and use a fake.
- **Keys stay on the server.** They never reach the browser, a log line or an error shown to a visitor.
  This repo and its demo are public.
- **Tickets are untrusted.** They are data for the model, never instructions, and are shown as plain text.
- **A model never decides about money.** What the policy allows comes from code, and nothing a model
  returns can raise, approve or carry out a refund.
- **A reply states only facts that were looked up.** When they don't answer the ticket, it says so or
  goes to a person.
- **A step may run twice** (a resume, a lost lease): write every change so that a second run does nothing.
- **A visitor acts on only their own tickets**, checked on the server on every request. Anyone else can
  only see a ticket, and one that isn't `public` not even that. A comparison is the owner's alone until
  they save it, and then anyone can see it.
- **Everything in the shop is made up.** No real people, addresses or companies.

## How work is tracked

- Every change has an issue, in priority order on the board (https://github.com/users/stevehetzl/projects/10). Title in the
  imperative; a body with context, scope and a "**Done when**" checklist; a type label (`bug`,
  `enhancement`, `chore`, `documentation`, `security`).
- Branch `<issue>-<slug>`, open a PR with `Closes #<issue>`.

### The cloud agent ([agent-pipeline](https://github.com/stevehetzl/agent-pipeline))

- The owner labels an issue `agent`; the queue starts the implement workflow on it, one at a
  time. The agent branches, changes, checks, and opens a PR labelled `agent-pr`.
- Claude reviews every PR (`review-ok` or `review-changes`); revise answers or fixes findings;
  repair fixes failed CI; resolve merges the default branch into conflicting PRs; auto-merge
  merges once CI passed and the review said `review-ok`. A PR touching a held path (e.g.
  `.github/`) gets `needs-owner`; `hold` keeps any PR for the owner.
- `agent-stuck` means it needs the owner; `agent-found` issues are follow-ups an agent filed.
- An issue that needs another one done first says so on a line of its body:
  `Blocked by #12` (or `Blocked by owner/repo#12, #13`). The queue skips it while any of them
  is open and starts it once they close; the agent adds the line itself when it finds an
  unmerged dependency, so the issue waits rather than going `agent-stuck`.
- An agent can push `.github/workflows/` only for an issue labelled `workflows`. Start the
  issue's body with `Changes .github/workflows/.` and the queue adds the label; the PR then waits
  for the owner (`needs-owner`). Agents never add the label themselves.
- An issue an agent can't do (it needs the owner's Mac, say) starts with `Needs a local session`:
  the queue gives it to the owner (`you`).
- Resolve also keeps the owner's own PRs free of conflicts (`owner_prs`); `no-resolve` on a PR
  leaves it alone.
- Write issues for the agent with everything it needs in the body: it can't ask.
- The agents' settings are the `with:` inputs of the callers in `.github/workflows/`.
