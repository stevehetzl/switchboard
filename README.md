# Switchboard

**A support agent for a made-up home goods shop, whose models run in the cloud or on a Mac mini at the flip of a switch.** Send it a ticket and watch each step: where it ran, how long it took and what it cost.

**Try it: <https://switchboard.stevehetzel.com>**

The customers, orders and products are all made up. No email is sent and no money moves.

![A finished ticket. On the left its path, from Rules to Check, each step with its time, model, tokens and cost. On the right the reply, that a brass desk lamp works with a 230 V socket, with the totals: cloud, 3.3 seconds, $0.000092.](docs/ticket.png)

## How it works

The agent is a graph built with [LangGraph](https://langchain-ai.github.io/langgraphjs/). Models sort the ticket, write the reply and help check it; plain code does the rest.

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

- **A model never decides about money.** Code applies the refund policy and sets the amount. A model can only stop a refund, by sending the ticket to a person.
- **Refunds and cancellations wait for approval.** Nothing changes until someone approves.
- **The switch picks where new tickets run:** [OpenRouter](https://openrouter.ai) in the cloud, or [Ollama](https://ollama.com) on the mini. Only the owner can flip it.
- **Nothing at home is open to the internet.** The mini's worker only calls out.

![A ticket that asks for a refund of two mugs. Its path stops at Approval. Next to it are the proposed refund of $28, the policy's reason, the draft reply, and the buttons Approve, Edit the reply and Decline.](docs/approval.png)

[How it works in detail](docs/how-it-works.md) covers the parts, the switch, comparisons and the refund rules.

## Cloud or mini?

Both sides ran the same 40 test tickets once, on 2026-12-31, with Qwen 3.5 9B:

| | Cloud | Mini |
| --- | --- | --- |
| Everything right | 30 of 40 | 32 of 40 |
| Median time for a ticket | 1.7 s | 15.6 s |
| Model cost for all 40 | $0.0040 | $0 |

With one run each, a gap of two tickets says little about which is better. Every ticket that ended wrongly went to a person who wasn't needed; none got a refund it shouldn't. [The full results](docs/how-it-works.md#what-has-been-measured)

## Run it

You need Node 24, a Postgres database and an OpenRouter key. Put these in `.env.local`:

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | The Postgres database |
| `OPENROUTER_API_KEY` | The OpenRouter key |
| `VISITOR_SECRET` | A long random string (`openssl rand -hex 32`) |

```sh
npm install
npm run db:setup   # make the database ready
npm run dev        # http://localhost:3000
npm test
```

[Setup](docs/setup.md) covers the rest: the worker on the mini, owner sign-in, trying and scoring models, and the database. The rules for changing this repo are in [`AGENTS.md`](AGENTS.md).
