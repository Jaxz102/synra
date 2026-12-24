import {
  getAccount,
  getDailyBars,
  getPortfolioHistory,
  type DailyBar,
} from "@/lib/alpaca/client"

/** The hypothetical buys the paper account is compared with: this much of each, at this day's open. */
const BENCHMARK_START = "2026-12-23"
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
  if (!bars.length)
    throw new Error(`No ${symbol} daily bars since ${BENCHMARK_START}`)
  const shares = BENCHMARK_AMOUNT / bars[0].o
  return [
    { time: openTime(barDay(bars[0])), value: BENCHMARK_AMOUNT },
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
    getDailyBars(["SPY", "VOO"], BENCHMARK_START),
  ])
  const spy = benchmark("SPY", bars.SPY)
  const voo = benchmark("VOO", bars.VOO)

  const equity = new Map<number, number>()
  const created = Date.parse(account.created_at) / 1000
  history.timestamp.forEach((t, i) => {
    const value = history.equity[i]
    if (t >= created && value !== null)
      equity.set(closeTime(etDate.format(new Date(t * 1000))), value)
  })
  // The history stops at the last finished day; the live equity is the latest one's.
  equity.set(spy[spy.length - 1].time, Number(account.equity))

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
