import { EventJson, EventStatus, type Event } from "@prddd/contract";
import { Array, DateTime, Option, Order, Schema } from "effect";

const statusRank = (status: EventStatus): number =>
  Option.getOrElse(
    Array.findFirstIndex(EventStatus.literals, (literal) => literal === status),
    () => 0,
  );

const encodedLine = Schema.encodeSync(EventJson);

/** Status ties use lifecycle order and actor first. The canonical wire representation breaks metadata ties. */
export const EventOrder: Order.Order<Event> = Order.combineAll([
  Order.mapInput(DateTime.Order, (event: Event) => event.ts),
  Order.mapInput(Order.Number, (event: Event) =>
    event.kind === "usage" ? Array.length(EventStatus.literals) : statusRank(event.status),
  ),
  Order.mapInput(Order.String, (event: Event) => (event.kind === "usage" ? "" : event.actor)),
  Order.mapInput(Order.String, (event: Event) => event.taskId),
  Order.mapInput(Option.makeOrder(Order.String), (event: Event) =>
    Option.fromUndefinedOr(event.kind === "usage" ? undefined : event.detail),
  ),
  Order.mapInput(Order.String, encodedLine),
]);
