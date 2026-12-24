"use client"

import {
  ColorType,
  createChart,
  CrosshairMode,
  LineSeries,
  LineStyle,
  type LineWidth,
  type UTCTimestamp,
} from "lightweight-charts"
import { useTheme } from "next-themes"
import * as React from "react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { fmtDate, fmtDateTime, fmtMoney } from "@/lib/format"
import type { Portfolio } from "@/lib/portfolio"

type LineKey = "account" | "spy" | "voo"

// SPY and VOO track the same index and nearly overlap, so VOO is dashed on top.
// lightweight-charts can't parse the theme's oklch() variables, hence the hex.
const LINES: {
  key: LineKey
  label: string
  light: string
  dark: string
  width: LineWidth
  dashed?: boolean
}[] = [
  {
    key: "account",
    label: "Portfolio",
    light: "#059669",
    dark: "#10a37a",
    width: 3,
  },
  { key: "spy", label: "SPY", light: "#2a78d6", dark: "#3987e5", width: 2 },
  {
    key: "voo",
    label: "VOO",
    light: "#eb6834",
    dark: "#d95926",
    width: 2,
    dashed: true,
  },
]

const CHROME = {
  light: { text: "#71717b", grid: "#f4f4f5", border: "#e4e4e7" },
  dark: { text: "#9f9fa9", grid: "#27272a", border: "#3f3f46" },
}

const signedPct = new Intl.NumberFormat("en-US", {
  style: "percent",
  signDisplay: "exceptZero",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const day = (time: number) => fmtDate(new Date(time * 1000).toISOString())

type Hover = { time: number; values: Partial<Record<LineKey, number>> }

function LineKeySwatch({ line }: { line: (typeof LINES)[number] }) {
  return (
    <span
      aria-hidden
      className="inline-block w-4 shrink-0 border-t-2 border-(--line) dark:border-(--line-dark)"
      style={
        {
          "--line": line.light,
          "--line-dark": line.dark,
          borderTopStyle: line.dashed ? "dashed" : "solid",
        } as React.CSSProperties
      }
    />
  )
}

function PortfolioChart({ portfolio }: { portfolio: Portfolio }) {
  const container = React.useRef<HTMLDivElement>(null)
  const { resolvedTheme } = useTheme()
  const theme = resolvedTheme === "dark" ? "dark" : "light"
  const [hover, setHover] = React.useState<Hover | null>(null)
  const benchmarkStart = portfolio.spy[0].time

  React.useEffect(() => {
    const el = container.current
    if (!el) return
    const chrome = CHROME[theme]
    const label = (time: number) =>
      time === benchmarkStart ? `${day(time)} open` : day(time)
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: chrome.text,
        fontFamily: getComputedStyle(el).fontFamily,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: chrome.grid },
      },
      crosshair: { mode: CrosshairMode.Magnet, horzLine: { visible: false } },
      rightPriceScale: { borderColor: chrome.border },
      timeScale: {
        borderColor: chrome.border,
        fixLeftEdge: true,
        // Room for the line labels, which would otherwise cover the latest points.
        rightOffsetPixels: 72,
      },
      localization: {
        priceFormatter: (v: number) => fmtMoney(v),
        timeFormatter: (t: UTCTimestamp) => label(t),
      },
      // The chart sits at the top of the page: leave the wheel and vertical swipes to page scrolling.
      handleScroll: { mouseWheel: false, vertTouchDrag: false },
      handleScale: { mouseWheel: false },
    })
    const series = LINES.map((line) => {
      const s = chart.addSeries(LineSeries, {
        title: line.label,
        color: line[theme],
        lineWidth: line.width,
        lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
        priceLineVisible: false,
      })
      s.setData(
        portfolio[line.key].map((p) => ({
          time: p.time as UTCTimestamp,
          value: p.value,
        }))
      )
      return { key: line.key, s }
    })
    chart.timeScale().fitContent()
    chart.timeScale().subscribeSizeChange(() => chart.timeScale().fitContent())
    chart.subscribeCrosshairMove(({ time, seriesData }) => {
      if (time === undefined) return setHover(null)
      const values: Hover["values"] = {}
      for (const { key, s } of series) {
        const point = seriesData.get(s)
        if (point && "value" in point) values[key] = point.value
      }
      setHover({ time: time as number, values })
    })
    return () => chart.remove()
  }, [portfolio, theme, benchmarkStart])

  return (
    <div className="relative">
      <div
        ref={container}
        role="img"
        aria-label="Line chart of the Alpaca paper portfolio value against the same money in SPY and VOO"
        className="h-72"
      />
      {hover && (
        <div className="pointer-events-none absolute top-0 left-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-card/90 px-2 py-1 text-xs">
          <span className="text-muted-foreground">
            {day(hover.time)}
            {hover.time === benchmarkStart && " open"}
          </span>
          {LINES.map((line) => (
            <span key={line.key} className="flex items-center gap-1.5">
              <LineKeySwatch line={line} />
              <span className="font-medium tabular-nums">
                {fmtMoney(hover.values[line.key], 2)}
              </span>
              <span className="text-muted-foreground">{line.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export function PortfolioCard({ portfolio }: { portfolio: Portfolio }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Portfolio vs. S&amp;P 500</CardTitle>
        <CardDescription>
          The Alpaca paper account against {fmtMoney(portfolio.benchmarkAmount)}{" "}
          put into each of SPY and VOO at the {day(portfolio.spy[0].time)} open,
          dividends reinvested. As of {fmtDateTime(portfolio.asOf)} ET.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid gap-3 sm:grid-cols-3">
          {LINES.map((line) => {
            const points = portfolio[line.key]
            const first = points[0]
            const current = points[points.length - 1].value
            return (
              <div key={line.key} className="flex flex-col gap-1">
                <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <LineKeySwatch line={line} />
                  {line.label}
                </dt>
                <dd className="font-heading text-2xl font-semibold">
                  {fmtMoney(current, 2)}
                </dd>
                <dd className="text-xs text-muted-foreground">
                  {signedPct.format(current / first.value - 1)} since{" "}
                  {day(first.time)}
                </dd>
              </div>
            )
          })}
        </dl>
        <PortfolioChart portfolio={portfolio} />
      </CardContent>
    </Card>
  )
}

export function PortfolioUnavailable() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Portfolio vs. S&amp;P 500</CardTitle>
        <CardDescription>
          Couldn&apos;t load portfolio values from Alpaca. Reload to try again.
        </CardDescription>
      </CardHeader>
    </Card>
  )
}
