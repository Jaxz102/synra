import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm"

import {
  AlpacaError,
  cancelOrder,
  findOrderByClientId,
  getOrder,
  listSellOrders,
  placeLimitSell,
  STUB_ORDER_PREFIX,
  type AlpacaOrder,
} from "@/lib/alpaca/client"
import { getDb, now, sellOrders, trades, type SellOrderRow } from "@/lib/db"
import { remainingMs } from "@/lib/deadline"
import { env } from "@/lib/env"
import { fmtMoney } from "@/lib/format"
import { sleep } from "@/lib/throttle"

type Log = (msg: string) => void

/** Statuses after which an order can't fill any more. Everything else counts as open. */
const FINAL_SELL_STATUSES = new Set([
  "filled",
  "canceled",
  "expired",
  "rejected",
  "replaced",
])
const CANCEL_TIMEOUT_MS = 15_000

/** Quantities are compared and subtracted in Alpaca's smallest unit, a billionth of a share. */
const units = (qty: number) => Math.round(qty * 1e9)

/**
 * The limit price for a buy filled at `fill`: rounded up so the return is never under the target, to the decimals
 * Alpaca accepts (2 from $1, 4 below). `toFixed` drops float noise that would round an exact price up.
 */
export function takeProfitPrice(fill: number): number | null {
  if (!(fill > 0)) return null
  const target = fill * (1 + env.takeProfitPercent / 100)
  const scale = target >= 1 ? 100 : 10_000
  return Math.ceil(Number((target * scale).toFixed(6))) / scale
}

/** A posted buy that isn't fully sold, with its sell orders oldest first. Only the last one can be open. */
interface Lot {
  id: string
  symbol: string
  boughtQty: number
  limitPrice: number
  sellError: string | null
  sells: SellOrderRow[]
}

async function openLots(symbol?: string): Promise<Lot[]> {
  const db = getDb()
  const rows = await db
    .select({
      id: trades.id,
      symbol: trades.alpacaSymbol,
      boughtQty: trades.alpacaFilledQty,
      limitPrice: trades.takeProfitPrice,
      sellError: trades.sellError,
    })
    .from(trades)
    .where(
      and(
        isNotNull(trades.takeProfitPrice),
        isNull(trades.soldAt),
        symbol === undefined ? undefined : eq(trades.alpacaSymbol, symbol)
      )
    )
    .orderBy(asc(trades.postedAt))
  if (!rows.length) return []
  const sells = await db
    .select()
    .from(sellOrders)
    .where(
      inArray(
        sellOrders.tradeId,
        rows.map((r) => r.id)
      )
    )
    .orderBy(asc(sellOrders.attempt))
  const byTrade = Map.groupBy(sells, (s) => s.tradeId)
  return rows.map((r) => ({
    ...r,
    symbol: r.symbol!,
    boughtQty: r.boughtQty!,
    limitPrice: r.limitPrice!,
    sells: byTrade.get(r.id) ?? [],
  }))
}

/** The lot's open sell, if Alpaca can be asked about it (stubbed orders only exist here). */
function openSell(lot: Lot): SellOrderRow | null {
  const last = lot.sells.at(-1)
  return last &&
    !FINAL_SELL_STATUSES.has(last.status) &&
    !last.alpacaOrderId?.startsWith(STUB_ORDER_PREFIX)
    ? last
    : null
}

/** Stores what Alpaca says about a sell and the trade's new totals. Returns whether anything changed. */
async function recordSell(
  lot: Lot,
  sell: SellOrderRow,
  order: AlpacaOrder,
  log: Log
): Promise<boolean> {
  const filledQty = Number(order.filled_qty ?? 0)
  if (
    sell.alpacaOrderId === order.id &&
    sell.status === order.status &&
    units(sell.filledQty) === units(filledQty)
  )
    return false
  const filledAt = order.filled_at ? new Date(order.filled_at) : null
  const latest = {
    status: order.status,
    alpacaOrderId: order.id,
    submittedAt: new Date(order.submitted_at ?? order.created_at),
    filledQty,
    filledAvgPrice: order.filled_avg_price
      ? Number(order.filled_avg_price)
      : null,
    filledAt,
  }
  const fills = lot.sells.map((s) => (s.id === sell.id ? latest : s))
  const sold = fills.reduce((n, s) => n + units(s.filledQty), 0)
  const proceeds = fills.reduce(
    (n, s) => n + units(s.filledQty) * (s.filledAvgPrice ?? 0),
    0
  )
  const done = sold >= units(lot.boughtQty)
  await getDb().transaction(async (tx) => {
    await tx
      .update(sellOrders)
      .set({ ...latest, updatedAt: now })
      .where(eq(sellOrders.id, sell.id))
    await tx
      .update(trades)
      .set({
        soldQty: sold / 1e9,
        soldAvgPrice: sold > 0 ? proceeds / sold : null,
        soldAt: done ? (filledAt ?? new Date()) : null,
        sellError:
          order.status === "rejected"
            ? `Alpaca rejected sell order ${order.id}`
            : null,
        updatedAt: now,
      })
      .where(eq(trades.id, lot.id))
  })
  Object.assign(sell, latest)
  if (filledQty > 0)
    log(
      `  alpaca: sold ${filledQty} of ${lot.boughtQty} ${lot.symbol} @ ${fmtMoney(latest.filledAvgPrice, 2)} (${lot.id}, ${order.status})`
    )
  return true
}

/** Places the lot's sell for whatever is unsold, unless one is already open. */
async function placeSell(lot: Lot, log: Log): Promise<boolean> {
  let sell = lot.sells.at(-1)
  if (!sell || FINAL_SELL_STATUSES.has(sell.status)) {
    if (sell?.status === "replaced")
      throw new Error(
        `Sell order ${sell.alpacaOrderId} was replaced outside Synra, which no longer manages this trade`
      )
    const sold = lot.sells.reduce((n, s) => n + units(s.filledQty), 0)
    const attempt = (sell?.attempt ?? 0) + 1
    const [row] = await getDb()
      .insert(sellOrders)
      .values({
        id: `${lot.id}-sell-${attempt}`,
        tradeId: lot.id,
        attempt,
        qty: (units(lot.boughtQty) - sold) / 1e9,
        limitPrice: lot.limitPrice,
      })
      .onConflictDoNothing()
      .returning()
    if (!row) return false // A concurrent run is placing it.
    sell = row
    lot.sells.push(sell)
  } else if (sell.alpacaOrderId) return false

  let order: AlpacaOrder
  try {
    order = await placeLimitSell({
      symbol: lot.symbol,
      qty: sell.qty,
      limitPrice: sell.limitPrice,
      clientOrderId: sell.id,
    })
  } catch (err) {
    // Alpaca refuses a client order id it already has: an earlier attempt got through after all.
    const existing =
      err instanceof AlpacaError && err.status === 422
        ? await findOrderByClientId(sell.id)
        : null
    if (!existing) throw err
    order = existing
  }
  log(
    `  alpaca: selling ${sell.qty} ${lot.symbol} at ${fmtMoney(sell.limitPrice, sell.limitPrice < 1 ? 4 : 2)} (${sell.id})`
  )
  return recordSell(lot, sell, order, log)
}

/**
 * Places every missing sell, or only those of `symbol`. Never throws: a failure is stored on the trade and tried
 * again on the next run. Returns whether anything changed.
 */
export async function placeSells(log: Log, symbol?: string): Promise<boolean> {
  let changed = false
  try {
    for (const lot of await openLots(symbol)) {
      if (symbol === undefined && remainingMs() <= 0) {
        log("time budget reached while placing sells; the rest follow next run")
        break
      }
      try {
        if (await placeSell(lot, log)) changed = true
      } catch (err) {
        const sellError = (err as Error).message.slice(0, 500)
        if (sellError === lot.sellError) continue
        log(`  sell of ${lot.symbol} (${lot.id}) failed: ${sellError}`)
        await getDb()
          .update(trades)
          .set({ sellError, updatedAt: now })
          .where(eq(trades.id, lot.id))
        changed = true
      }
    }
  } catch (err) {
    log(`placing sells failed: ${(err as Error).message}`)
  }
  return changed
}

/** Brings all open sells up to date with Alpaca, then places the missing ones. Never throws. */
export async function reconcileSells(log: Log): Promise<boolean> {
  let changed = false
  try {
    const open = (await openLots()).flatMap((lot) => {
      const sell = openSell(lot)
      return sell ? [{ lot, sell }] : []
    })
    const submitted = open.flatMap((o) => o.sell.submittedAt?.getTime() ?? [])
    const listed = new Map(
      submitted.length
        ? (await listSellOrders(new Date(Math.min(...submitted) - 60_000))).map(
            (o) => [o.client_order_id, o]
          )
        : []
    )
    for (const { lot, sell } of open) {
      if (remainingMs() <= 0) break
      try {
        const order =
          listed.get(sell.id) ?? (await findOrderByClientId(sell.id))
        if (order) {
          if (await recordSell(lot, sell, order, log)) changed = true
        } else if (sell.alpacaOrderId)
          log(`  alpaca no longer has sell order ${sell.id}`)
      } catch (err) {
        log(`  sell order ${sell.id} not checked: ${(err as Error).message}`)
      }
    }
  } catch (err) {
    log(`checking sells failed: ${(err as Error).message}`)
  }
  return (await placeSells(log)) || changed
}

/** Cancels the open sells of `symbol` and waits until Alpaca confirms; throws if it doesn't in time. */
export async function cancelSells(symbol: string, log: Log): Promise<void> {
  const cancelled: { lot: Lot; sell: SellOrderRow; orderId: string }[] = []
  for (const lot of await openLots(symbol)) {
    const sell = openSell(lot)
    if (!sell) continue
    const orderId =
      sell.alpacaOrderId ?? (await findOrderByClientId(sell.id))?.id
    if (!orderId) continue
    // Refused if the sell has just filled; its final state is read below either way.
    await cancelOrder(orderId).catch((err) =>
      log(`  alpaca: cancel ${sell.id} failed: ${(err as Error).message}`)
    )
    cancelled.push({ lot, sell, orderId })
  }
  const until = Date.now() + CANCEL_TIMEOUT_MS
  const stillOpen: string[] = []
  for (const { lot, sell, orderId } of cancelled) {
    let order = await getOrder(orderId)
    while (!FINAL_SELL_STATUSES.has(order.status) && Date.now() < until) {
      await sleep(500)
      order = await getOrder(orderId)
    }
    await recordSell(lot, sell, order, log)
    if (!FINAL_SELL_STATUSES.has(order.status)) stillOpen.push(sell.id)
  }
  if (stillOpen.length)
    throw new Error(
      `Not bought: ${symbol} sells could not be cancelled first (${stillOpen.join(", ")})`
    )
}
