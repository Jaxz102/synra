import { fmtMoney, fmtReturn } from "@/lib/format"
import type { Trade } from "@/lib/queries"

/** Alpaca prices stocks under $1 to 4 decimals. */
export const fmtSellPrice = (price: number | null) =>
  fmtMoney(price, price !== null && price < 1 ? 4 : 2)

/** Where a trade's take-profit sell stands, with the realized return over the buy's fill price. */
export function sellState(t: Trade): string {
  const gain =
    t.soldAvgPrice && t.alpacaFilledAvgPrice
      ? ` ${fmtReturn(t.soldAvgPrice / t.alpacaFilledAvgPrice - 1)}`
      : ""
  if (t.soldAt) return `Sold${gain}`
  if (t.soldQty && t.alpacaFilledQty)
    return `Open, ${Math.floor((t.soldQty / t.alpacaFilledQty) * 100)}% sold${gain}`
  return t.sellError ? "Open, sell not placed" : "Open"
}
