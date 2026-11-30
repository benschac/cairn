# Cost per verified task

Use a verified outcome as the unit of comparison. A cheap first attempt can be expensive if it needs multiple retries and review fixes. Record attempts against the same task ID, including the model and reasoning used, the session, and the verification that eventually passed.

For a batch of comparable tasks, add the available costs for **all** attempts and divide by the number of verified tasks. For example, three verified tasks with a combined estimated spend of $12 cost an estimated $4 per verified task. Record the workload, model prices, missing usage and verification criteria alongside that number. If only two of five sessions include usage, identify that coverage before comparing models.

Today `prd status --json` exports the trace for inspecting tasks and their history. A dedicated stats command and calibrated routing from recorded attempts are planned. Until those ship, use usage records from the runner and label estimates separately from provider billing.
