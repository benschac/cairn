import { isStatusEvent } from "@prddd/contract";
import type { Reasoning, TraceTask } from "@prddd/contract";
import { Array, DateTime, Option, Order, pipe } from "effect";

export interface Ran {
  readonly model: string;
  readonly reasoning: Reasoning;
  readonly ran: boolean;
}

/**
 * What the task ran on. When a `running` event carries both a model and a reasoning, the latest
 * such event's pair, with `ran: true`. Otherwise the manifest's pair, planned, with `ran: false`.
 */
export const ranOf = (task: TraceTask): Ran =>
  pipe(
    Array.getSomes(
      Array.map(Array.filter(task.events, isStatusEvent), (event) =>
        event.status === "running" && event.model !== undefined && event.reasoning !== undefined
          ? Option.some({ model: event.model, reasoning: event.reasoning, ts: event.ts })
          : Option.none(),
      ),
    ),
    Array.match({
      onEmpty: (): Ran => ({ model: task.model, ran: false, reasoning: task.reasoning }),
      onNonEmpty: (found): Ran => {
        const latest = Array.max(
          found,
          Order.mapInput(DateTime.Order, (each: (typeof found)[number]) => each.ts),
        );
        return { model: latest.model, ran: true, reasoning: latest.reasoning };
      },
    }),
  );
