import { OperationError } from "@prddd/contract";
import { Option, Result, Schema } from "effect";
import { planLoop } from "../../src/commands/plan-cli.ts";
import type { PlanOptions } from "../../src/commands/plan.ts";
import {
  planAcceptOperation,
  planContinueOperation,
  planOperation,
} from "../../src/operations/plan.ts";

/**
 * `prd plan` as a person runs it: the loop that asks each decision's question on the terminal and
 * continues it, over the operations that take the Planner, Judge and Git the test provides.
 */
export const terminalPlan = (options: PlanOptions) =>
  planLoop({ plan: planOperation, continue: planContinueOperation, accept: planAcceptOperation })(
    options,
    { json: false, decision: undefined, answer: undefined, answers: undefined },
  );

/** The error a failed `terminalPlan` reported, with the code and message `prd plan` prints. */
export const reportedError = (result: Result.Result<unknown, unknown>) =>
  Option.filter(Result.getFailure(result), Schema.is(OperationError));
