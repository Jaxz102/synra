import {
  getAccount,
  getDailyBars,
  getPortfolioHistory,
  type DailyBar,
} from "@/lib/alpaca/client"

/**
 * All three lines start at this day's open: the paper account's first trading day, and the hypothetical buys it is
 * compared with, this much of each.
 */
const BENCHMARK_START = "2026-12-28"
const BENCHMARK_AMOUNT = 50_000

export interface PortfolioPoint {
  /** Unix seconds. */
  time: number
  value: number
}

export interface Portfolio {
  account: PortfolioPoint[]
  spy: PortfolioPoint[]
  voo: PortfolioPoint[]
  benchmarkAmount: number
  asOf: string
}

const etDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

// Nominal times that put all three lines on the same x positions. Both fall on
// the trading day in UTC and in ET.
const openTime = (day: string) => Date.parse(`${day}T14:30:00Z`) / 1000
const closeTime = (day: string) => Date.parse(`${day}T21:00:00Z`) / 1000

const barDay = (bar: DailyBar) => etDate.format(new Date(bar.t))

function benchmark(symbol: string, bars: DailyBar[] = []): PortfolioPoint[] {
  const start = { time: openTime(BENCHMARK_START), value: BENCHMARK_AMOUNT }
  if (!bars.length) {
    // Expected until the start day's first trade, a missing feed after it.
    if (Date.now() / 1000 < closeTime(BENCHMARK_START)) return [start]
    throw new Error(`No ${symbol} daily bars since ${BENCHMARK_START}`)
  }
  const shares = BENCHMARK_AMOUNT / bars[0].o
  return [
    start,
    ...bars.map((b) => ({
      time: closeTime(barDay(b)),
      value: shares * b.c,
    })),
  ]
}

export async function loadPortfolio(): Promise<Portfolio> {
  const [account, history, bars] = await Promise.all([
    getAccount(),
    getPortfolioHistory(),
    // Alpaca refuses a start in the future.
    Date.now() / 1000 < openTime(BENCHMARK_START)
      ? ({} as Record<string, DailyBar[]>)
      : getDailyBars(["SPY", "VOO"], BENCHMARK_START),
  ])
  const spy = benchmark("SPY", bars.SPY)
  const voo = benchmark("VOO", bars.VOO)

  const start = openTime(BENCHMARK_START)
  const equity = new Map<number, number>([[start, history.base_value]])
  history.timestamp.forEach((t, i) => {
    const value = history.equity[i]
    if (value === null) return
    const time = closeTime(etDate.format(new Date(t * 1000)))
    // The last close before the start is what the account opened with.
    equity.set(Math.max(time, start), value)
  })
  // The history stops at the last finished day; until it has the latest one, use the live equity.
  const latest = spy[spy.length - 1].time
  if (!equity.has(latest)) equity.set(latest, Number(account.equity))

  return {
    account: [...equity]
      .map(([time, value]) => ({ time, value }))
      .sort((a, b) => a.time - b.time),
    spy,
    voo,
    benchmarkAmount: BENCHMARK_AMOUNT,
    asOf: new Date().toISOString(),
  }
}
