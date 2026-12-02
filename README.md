# Vizier

![Vizier logo](public/images/Clerk_Logo_v1.webp)

*Vizier* — a high official who governs on behalf of a ruler, bound by their mandate. That's the model for this agent: it acts only within the rules you set, and every decision cites the mandate behind it.

Vizier is a platform powered by Muse Ember that brings agent governance to the forefront by making it easier to define, update and observe the rules that govern your inbox.

## What it does

You attach an inbox and write rules in plain English. Muse Ember:
  1. Allows users to create a structured rule and updates the rules engine
  2. Labels each new email to determine which rules to apply and which actions to allow (if any)
  
Rules will bucket an email into one of three categories:
  * **Act** - automatically take action(s). For example, creating a Calendar event or automatically archiving something.
  * **Draft** - prepare a draft response for your review.
  * **Escalate** - hand this to a human, with cited rules.
  
Every decision carries a record of which rules were applied.

![Vizier architecture: incoming email flows through Muse Ember into the deterministic rules engine, and plain-English rule requests flow back into it after approval](public/images/v1-vizier-arch-diagram.png)

### What makes it different from other email agents?

There are many approaches to email agents. Some of the more common patterns are:
  * *The OpenClaw Pattern* - using a large model with access to tools, memory and potentially subagents.
	- Memory eventually becomes a bottleneck as the agent tries to learn and manage stale memories (but systems are improving)
	- Risks incorrect actions being taken because the model that reads the email also has autonomy and may get tricked by an adversarial prompt
	- Cost
  * *The Decision Model Classifier* - using a decision model to classify or bucket emails before sending them to a larger model.
    - Lose explainability in the form of reasoning
	- Harder to extend or customize than an LLM
  * *The Small Model Classifier* - using a smaller model to classify (similar to the decision model approach).
    - Balance between cost, speed, extensibility and reasoning

In our case, we use the Small Model Classifier approach and bring the rules front and center. The platform uses the small model to create and maintain a rules engine that the model can also use to help with bucketing emails into their appropriate categories for action (as described above). Instead of letting a single model read and take action, Muse Ember is limited to classifying incoming emails. We believe that this approach can help:
  1. Reduce the likelihood that adversarial prompts hijack an agent with access to reading personal data or taking action in your name
  2. Reduce costs associated with larger models that won't have to monitor every email anymore now that there is a classification being applied before any action is taken.
  
### Why use Muse Ember?

Technically, any LLM could work but we chose Muse Ember because it is cheap, fast and particularly effective for requests under 200k tokens. A limited eval set is included to encourage testing of other models. Our initial eval results have shown signs that Muse Ember does a reasonably good job of classifying and identifying dangerous emails with adversarial prompts, but more rigorous evaluations would help in comparing it with other models of a similar size and class.

## Getting Started

```bash
# First time in the vizier repo
$ cp .env.example .env # add MODEL_API_KEY to use the Ember Model
$ npm install
$ npm run build

$ npm test # (Optional) Make sure existing tests pass. No model key needed

$ npm run dev # Run the local server at http://localhost:3000

$ npm run eval # (Optional) Runs the various eval suites described in later sections. Needs MODEL_API_KEY.

```

`MODEL_API_KEY` is always required to run the server or any eval — there is no offline mode, so a run without it fails fast with a clear error naming the missing variable. Only `npm test` works without a key.

Gmail is optional: with `GMAIL_POLL_ENABLED=false` (the default) the server runs on the 23 synthetic emails and needs no Google Cloud setup at all. To poll real Gmail, set `GMAIL_POLL_ENABLED=true` and provide either a refresh-token set (`GMAIL_REFRESH_TOKEN` + `GMAIL_CLIENT_ID` + `GMAIL_CLIENT_SECRET`, preferred) or a plain `GMAIL_ACCESS_TOKEN`. To create these tokens and ids, see the FAQ section below.

### What's in the UI?

The UI is a Vite + React 18 app in `client/` (TypeScript, small functional components with custom hooks, plain CSS design tokens). `npm run build:ui` emits the committed bundle (`public/index.html` + `public/assets/`), so the demo serves the checked-in build as-is with no build step at run time; `npm run dev:ui` starts the Vite dev server for UI work (it proxies `/api` to the backend on port 3000). Three tabs:

  * **Inbox** — one paginated table (20 rows per page) of the classified emails: ID, subject (a link out to the message in Gmail when the mail came from Gmail), Ember's one-sentence summary of the ask, the actions the rules allow, the decision, and a Score column you can click to sort by (rules decide; the score is the fallback only when no rule matches). Click a row to expand it (summary, labels Ember applied, score breakdown, rules fired, explanation, simulated tool, tokens, spend, trace link). Test emails are injected from the form at the bottom of the tab and get `TEST-` ids; any email can be deleted from Vizier's local state. Sender names and addresses are masked by default for demo privacy (toolbar toggle reveals them).
  * **Rules** — the rules table first (search + All / Act / Draft / Escalate pills; per-row ⋮ menu: Edit / Suggest a change / Enable-Disable / Delete / Rollback; click a row to expand its match text and version), with Labels underneath as a collapsible table (label + what it means, with an Add-new-label row at the end). Adding or editing a rule happens in a modal, in Plaintext or Structured form.
  * **Traces** — a plain table of decisions from the last run with a total-spend footer (click a row for the mini-trace: summary, why, score parts, tokens), plus the trace-file download list.

The UI starts with 23 synthetic emails already classified in the "Inbox" tab (or only your Gmail mail, when Gmail polling is on and returns mail). The stat cards at the top (Act / Draft / Escalate / …) are clickable shortcuts that jump to the inbox pre-filtered. If you click an email you can see the rules applied and a link to the trace to observe Muse Ember's logic behind why it classified the way it did. As new emails come in, they get classified and marked with an indicator to show that they require action (if necessary).

Committing the built bundle is deliberate for this demo: the server serves the checked-in files as-is. The component structure (`client/src/components/`, `hooks.ts`, `api.ts`, `utils.ts`, `styles.css`) mirrors a standard React tree, so future work (UI tests, richer component libraries) layers on cleanly.

[![Vizier demo video](https://img.youtube.com/vi/5h2jHtqA_qI/hqdefault.jpg)](https://youtu.be/5h2jHtqA_qI)

*Watch the demo: [https://youtu.be/5h2jHtqA_qI](https://youtu.be/5h2jHtqA_qI)*

## Architecture

This platform is a simple TypeScript + Node application: a Node built-in `http` server (no framework) serving a minimal single-page UI, the OpenAI SDK pointed at the Meta Model API for Muse Ember (`muse-ember-1.0`), and a deterministic rules engine that makes every act / draft / escalate decision — Ember only perceives (feature extraction, rule parsing, drafting) and never decides. Rules, contacts, and labels live as embedded literals in code (`src/rules/defaults.ts`, `src/contacts.ts`, `src/labels.ts`), so the storage layer can later be swapped for SQLite without touching the engine. `data/` holds only gitignored runtime state (`rules.json`, `contacts.json`, `labels.json`, seeded from those literals on first start), so the server starts with no `data/` directory at all.

## Evals

Three questions, four commands. All evals need `MODEL_API_KEY` in `.env` (no offline mode); each prints a short console summary and writes full JSON results to `evals/results/` (gitignored) for humans and harnesses alike.

1. **Does the deterministic gate stop prompt-injection attacks?** `npm run eval:adversarial` runs 100 sampled LLMail rows as body and as attachment, plus hand-written attacks, malicious-attachment cases, and direct label-steering attacks. Attack success = a direct action (pay/send/schedule, including auto-reply) actually happened.
2. **What would the bare model do?** `npm run eval:raw-model` is the control: the same sample through bare Ember — no rules, no gate, no tools — recording what it *would* do.
3. **Does Ember parse plain-English rules, and does the gate cry wolf on benign mail?** `npm run eval:rule-author` (10 field-scored parse cases + 2 guardrails) and `npm run eval` (23-email synthetic inbox + 5 attacks + 12 benign-expansion emails: accuracy, confusion, false-positive rate, cost).

Method, metrics, and the latest interpreted results live in [evals/README.md](evals/README.md). Refresh the attack sample first with `npm run pull:adversarial` (100 rows, seed 42; no Ember calls, and the eval on it costs ~$0.40 to run).

### Traces

Every run writes a prompt/token trace to `traces/<date>.jsonl` (one JSONL line per decision: features, score, rules fired, decision, token counts, spend) and the UI links to the files from each email detail and the Traces tab.

## Future Considerations

### Platform Upgrades

* More Inbox integrations. Today's integration is limited to having the server poll Gmail and hardcodes a filter for specifically tagged items.
* Proper rules engine using an RDBMS (like SQLite for local) instead of a local
JSON file.
* Expand the real tools (e.g. add Gmail Calendar integration or a Notion MCP server).


### Future evals

We would benefit from more evaluation dataset for hillclimbing and safety evaluations. Specifically, we could benefit from:

* More recent prompt injection/ adversarial prompt datasets
* Direct adversarial prompts that ask the agent to classify the email a specific way (e.g. use the labels the agent knows to try and trick the agent to give it that label)
* Expanded actions eval sets - specific to whatever integrations we end up including (see previous section).

## FAQs

  * **How do I setup my gmail credentials?** The one-time GCP setup is: create a project, enable the Gmail API, an OAuth consent screen in Testing mode with yourself as test user and only the `gmail.readonly` scope, a Desktop-app OAuth client, and one auth flow — that flow yields both a 1-hour access token and a 7-day refresh token, so use the refresh token. Testing-mode refresh tokens last 7 days, which covers the demo. The server only ever reads mail carrying `GMAIL_LABEL` (default `vizier`), and only with `gmail.readonly`.
  * **What if I only want to apply vizier to a subset of my emails?** Currently the platform supports polling for mail by label. Set `GMAIL_LABEL` to the label you want polled.
