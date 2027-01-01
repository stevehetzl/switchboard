# How Switchboard works

The details behind the [README](../README.md). To run it, see [setup.md](setup.md).

## The parts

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

## What is code and what is a model

A model **sorts** the ticket, **writes** the draft, and **helps check** it after code has. When a refund is for a part of an order, it can also **veto** it: if it sees that the ticket asks for something else too, a person takes over.

Plain code does the rest. It catches danger words and requests to change an order's address or items before any model runs, looks things up, applies the refund policy, reads how much a refund is for, makes an approved change, and writes the holding reply and the replies after a decision, in English and Spanish. A model never decides about money: nothing it returns can raise, approve or carry out a refund.

## The ticket page

On the home page a visitor sends a ticket, and `/tickets/<id>` shows it go through the graph: each
step with its result, time, model, tokens and cost, then the reply and the totals. A cloud ticket
runs in the route's own function after it has answered. A run that was interrupted is picked up again
when its page asks for progress, once its lease has ended. A mini ticket waits for the worker on the
mini ([setup](setup.md#the-worker-on-the-mini)).

It needs a database that was made ready ([Database](setup.md#database)) and the first three settings under
[Run it](setup.md#run-it).

Anyone can see every ticket, on `/tickets`, and the page says so before one is sent. Those from before
the page said so (`public` is false on them) are there only for the visitor who sent them and the owner.
Search engines are asked not to list any. The
limits are in `lib/limits.ts`: 1,000 characters a ticket, 10 tickets an hour from one address and 100
in 24 hours for the site. The address is taken from `x-real-ip` or `x-forwarded-for`, which Vercel
sets itself; on another host, the proxy in front must set them, or a visitor could choose their own.

## The switch

<img src="switch.png" width="332" alt="The switch: a card for Cloud, highlighted, with the words Next ticket goes here, and a card for Mac mini, online and ready. Each shows its model, the tickets in line, and today's tickets and spend.">

```mermaid
flowchart TB
    accTitle: What the switch does with a new ticket
    accDescr: On Cloud the site runs a new ticket itself with OpenRouter. On Mini the ticket waits in the database, the site rings InvokeDB, and the worker on the mini claims the ticket and runs it with Ollama.
    ticket(["New ticket"]) --> switch{"Switch"}
    switch -->|"Cloud (default)"| cloud["The site runs it<br/>with OpenRouter"]
    switch -->|"Mini"| queue["It waits in the database,<br/>and the site rings InvokeDB"]
    queue --> worker["The worker claims it<br/>and runs it with Ollama"]
```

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

![One ticket run on both sides. A table shows the same category, order, policy result and ending for both. Below it are the two paths, step by step: the cloud's model calls took under a second each, the Mac mini's 2 to 12 seconds, at no cost.](comparison.png)

Signed in, the owner has **Run on both** beside Send: one ticket with two runs, one in the cloud and one
on the mini, each with the model its side is on and its own saved state. Where the switch points doesn't
matter. `/comparisons/<id>` shows the two paths next to each other (one under the other on a phone), with
each run's steps, times, tokens, cost and reply, and what differed: category, order, policy result and
how it ended. With the mini offline its side waits, and the cloud's goes on.

Each run is approved or declined on its own, and neither sees what was approved for the other.

**Save for visitors** on that page makes the comparison public: it is listed on `/comparisons`, which the
home page links to, until the owner takes it down. Visitors can only read it. Only a comparison, which
the owner wrote, can be saved, never a visitor's ticket.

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

## The support graph

`lib/graph/` takes a ticket through rules, sort, look up, policy, draft and check, and ends with a
reply or a person. A model call that fails also sends the ticket to a person. A proposed refund or cancellation pauses it (see [Approval](#approval)). To run one ticket and
see each step (the side is `cloud` unless you say `mini`; the settings are under [Models](setup.md#models)):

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
