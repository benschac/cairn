# Cost per verified task

Use a verified outcome as the unit of comparison. A cheap first attempt can be expensive if it needs multiple retries and review fixes. Record attempts against the same task ID, including the model and reasoning used, the session, and the verification that eventually passed.

For a batch of comparable tasks, add the available costs for **all** attempts and divide by the number of verified tasks. For example, three verified tasks with a combined estimated spend of $12 cost an estimated $4 per verified task. Record the workload, model prices, missing usage and verification criteria alongside that number. If only two of five sessions include usage, identify that coverage before comparing models.

Run `prd stats` to compare outcomes by task category, model, reasoning and harness. Check the number of tasks, the first-pass rate and the attempts left out of the cost calculation. Subscription runs and unpriced usage can leave a group without a dollar estimate.

```sh
prd stats --category feature
prd stats --since 2026-01-01 --json
```

The date filter uses the first attempt’s start date. The JSON report separates recommendations that changed a task’s route from shadow recommendations recorded for comparison. Read `prd status --json` for the individual task’s trace.
