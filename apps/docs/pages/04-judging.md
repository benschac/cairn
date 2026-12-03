# Judging a plan

The planner drafts the work. An optional decision model checks individual parts of that draft. Read each flag alongside its target: a requirement can lack an observable outcome, a task can be too large, or a stack can span several features. Without a configured judge, planning can continue.

```sh
prd judge
prd judge --fresh
prd judge --strict
```

The first command checks the current plan and reuses matching answers. Use the second to ask again. Strict mode exits unsuccessfully when a current judgment is flagged. Review `.cairn/judgments.json` to see what the judge evaluated.

Configure the judge independently from the planner. The current decision client uses TypeSafe. Its direct route reads `TYPESAFE_API_KEY`. Set `judge.provider` to `openai` to ask the OpenAI Decisions API instead; the default is `typesafe`. OpenAI has its own `judge.openai` settings: a pinned `model`, `pass`, `flag`, `minProbability`, `automaticRouting` and `keyEnv` (the key's variable, `OPENAI_API_KEY` by default). `judge.pass`, `judge.flag` and `judge.minProbability` stay TypeSafe's, and thresholds are never copied between the two. OpenAI is advisory until you set `judge.openai.automaticRouting` after comparing it with TypeSafe. Without its key, judging is skipped and the message names the variable. Each judgment in `judgments.json` records the `provider` and `model` that gave it. Configure model choices in `routing.catalog` and access in `routing.access`. With an empty catalog the judge falls back to `judge.models`. The routing checkpoint considers the task and eligible models. At the task review, inspect the recommendation or choose a model and reasoning level yourself.

Planning also compares recorded outcomes for similar work. `routing.minTasks` sets the minimum sample, and `routing.adaptive` controls whether eligible historical recommendations can change a task’s route. Use `prd stats` to compare recommendations with the model the adapter actually ran.

API calls go through Cloudflare AI Gateway unless you say otherwise. Add a `gateway` block with your `accountId`, the gateway's `id`, `tokenEnv` (the **name** of the variable holding the gateway token), `billing` and `logging`, then set `planner.route` (required when `planner.source` is `api`) and `judge.openai.route` (required when `judge.provider` is `openai`) to `gateway` or `direct`. A planner on an agent CLI keeps the CLI's own sign-in. With `route: "gateway"`, calls go to `https://gateway.ai.cloudflare.com/v1/<accountId>/<id>/<provider>`; `planner.baseUrl` replaces only that URL, and `planner.gatewayTokenEnv` replaces `gateway.tokenEnv`; a direct route carries no gateway token.

- `billing: "provider-key"` sends your provider key, so the provider account is billed and its credits apply. For OpenAI, the key has to belong to the project and organization that hold the credits.
- `billing: "byok"` sends no provider key: the gateway uses the key stored in it, and the request refuses Unified Billing.
- `billing: "unified"` sends no provider key and is billed to your Cloudflare balance; it does not use OpenAI credits, and `prd plan` says so. Cloudflare uses a key stored in the gateway before Unified Billing, so store no key for that provider in a gateway you bill this way. A refusal under one billing mode is reported and never retried under another.
- `logging` is required, because requests carry repository content: each request sends `cf-aig-collect-log-payload` set to `true` or `false`. Set retention in the gateway itself.

`prd plan` names the judge's route, for example `judge: typesafe jev-1.14.0, gateway` when `judge.gatewayTokenEnv` is set (TypeSafe still reaches the gateway through `judge.baseUrl`) and `direct` otherwise. The OpenAI Decisions judge through the gateway is printed as `experimental`: it is not yet listed as supported, because no response through a real gateway has been checked and recorded. If the gateway does not serve the Decisions endpoint, judging fails with a message telling you to set `judge.openai.route` to `direct`. An API planner's successful request establishes only that planner route.
