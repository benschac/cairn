import type { Catalog } from "@prddd/contract";
import { Array, BigDecimal, DateTime, Option, Predicate } from "effect";
import { priceOf } from "./catalog.ts";

/** Token counts from one provider call. Cache writes and service tier are optional provider metadata. */
export interface CallUsage {
  readonly at: string;
  readonly model: string | null;
  readonly input: number;
  readonly cachedInput: number;
  readonly cacheWrite?: number | null;
  readonly output: number;
  readonly tier?: string;
}

interface Source {
  readonly model: string;
  readonly source: string;
  readonly effective: string;
}

export interface Estimate {
  readonly usd: number | null;
  readonly coverage: { readonly calls: number; readonly priced: number };
  readonly sources: ReadonlyArray<Source>;
  readonly assumptions: ReadonlyArray<string>;
  readonly excluded: ReadonlyArray<string>;
}

const microDollars = (tokens: number, rate: number) =>
  BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(tokens)), BigDecimal.fromNumberUnsafe(rate));

const validTokens = (count: number) => Number.isSafeInteger(count) && count >= 0;

const estimateCall = (call: CallUsage, catalog: Catalog) =>
  Option.gen(function* () {
    const id = yield* Option.fromNullOr(call.model);
    const ids = Array.filter(catalog.models, (m) => m.id === id);
    const matches = Array.isReadonlyArrayNonEmpty(ids)
      ? ids
      : Array.filter(catalog.models, (m) => m.name === id);
    if (Array.length(matches) !== 1) return yield* Option.none();
    const model = yield* Array.head(matches);
    const at = yield* DateTime.make(call.at);
    const price = yield* priceOf(model, at, call.tier);
    const writes = Option.getOrElse(Option.fromNullishOr(call.cacheWrite), () => 0);
    if (
      !Array.every([call.input, call.cachedInput, call.output, writes], validTokens) ||
      call.cachedInput > call.input - writes ||
      (writes > 0 && Predicate.isUndefined(price.cacheWritePerMTok))
    )
      return yield* Option.none();
    const rates =
      Predicate.isNotUndefined(price.longContext) && call.input > price.longContext.above
        ? price.longContext
        : price;
    const total = BigDecimal.sumAll([
      microDollars(call.input - call.cachedInput - writes, rates.inputPerMTok),
      microDollars(call.cachedInput, rates.cachedInputPerMTok),
      microDollars(call.output, rates.outputPerMTok),
      microDollars(
        writes,
        Option.getOrElse(Option.fromUndefinedOr(price.cacheWritePerMTok), () => 0),
      ),
    ]);
    return {
      micro: BigDecimal.round(total, { scale: 0 }),
      source: { model: id, source: price.source, effective: price.effective },
    };
  });

/** API-equivalent cost, rounded once per priced call to the nearest micro-dollar. */
export const estimateOf = (calls: ReadonlyArray<CallUsage>, catalog: Catalog): Estimate => {
  const priced = Array.getSomes(Array.map(calls, (call) => estimateCall(call, catalog)));
  const micro = BigDecimal.sumAll(Array.map(priced, (item) => item.micro));
  const usd = BigDecimal.toNumberUnsafe(BigDecimal.multiply(micro, BigDecimal.make(1n, 6)));
  return {
    usd: Array.isReadonlyArrayNonEmpty(priced) ? usd : null,
    coverage: { calls: Array.length(calls), priced: Array.length(priced) },
    sources: Array.dedupeWith(
      Array.map(priced, (item) => item.source),
      (a, b) => a.model === b.model && a.source === b.source && a.effective === b.effective,
    ),
    assumptions: Array.some(calls, (call) => Predicate.isNullish(call.cacheWrite))
      ? ["Unreported cache writes are not charged."]
      : [],
    excluded: ["Tool charges (web search, file search)"],
  };
};
