import { EventJson, TaskStatus, isStatusEvent, type Event } from "@prddd/contract";
import { Array, DateTime, Option, Order, Schema } from "effect";

const statusRank = (status: TaskStatus): number =>
  Option.getOrElse(
    Array.findFirstIndex(TaskStatus.literals, (literal) => literal === status),
    () => 0,
  );

const encodedLine = Schema.encodeSync(EventJson);

/**
 * Status ties use lifecycle order and actor first; a usage or conflict event sorts after every
 * status. The canonical wire representation breaks metadata ties.
 */
export const EventOrder: Order.Order<Event> = Order.combineAll([
  Order.mapInput(DateTime.Order, (event: Event) => event.ts),
  Order.mapInput(Order.Number, (event: Event) =>
    isStatusEvent(event) ? statusRank(event.status) : Array.length(TaskStatus.literals),
  ),
  Order.mapInput(Order.String, (event: Event) => (isStatusEvent(event) ? event.actor : "")),
  Order.mapInput(Order.String, (event: Event) => event.taskId),
  Order.mapInput(Option.makeOrder(Order.String), (event: Event) =>
    Option.fromUndefinedOr(event.kind === "usage" ? undefined : event.detail),
  ),
  Order.mapInput(Order.String, encodedLine),
]);
