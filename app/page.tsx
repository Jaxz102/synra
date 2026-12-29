import Image from "next/image"
import { connection } from "next/server"
import { cache, Suspense } from "react"

import { PipelineTable } from "@/components/dashboard/pipeline-table"
import { PollControls } from "@/components/dashboard/poll-controls"
import {
  PortfolioCard,
  PortfolioUnavailable,
} from "@/components/dashboard/portfolio-card"
import { RunsTable } from "@/components/dashboard/runs-table"
import { SignalsTable } from "@/components/dashboard/signals-table"
import { StatTiles } from "@/components/dashboard/stat-tiles"
import { ThemeToggle } from "@/components/theme-toggle"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { fmtDateTime } from "@/lib/format"
import { getDashboard, getPollStatus, getPortfolio } from "@/lib/queries"

const pollStatus = cache(async () => {
  await connection()
  return getPollStatus()
})

async function LivePollControls() {
  return <PollControls status={await pollStatus()} />
}

async function PortfolioSection() {
  await connection()
  const portfolio = await getPortfolio().catch(() => null)
  return portfolio ? (
    <PortfolioCard portfolio={portfolio} />
  ) : (
    <PortfolioUnavailable />
  )
}

async function DashboardBody() {
  const status = await pollStatus()
  const { stats, trades, filings, runs } = await getDashboard(status.version)
  return (
    <>
      <StatTiles stats={stats} />

      <Tabs defaultValue="signals" className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="signals">Signals</TabsTrigger>
            <TabsTrigger value="pipeline">Pipeline log</TabsTrigger>
            <TabsTrigger value="runs">Poll runs</TabsTrigger>
          </TabsList>
          <p className="text-xs text-muted-foreground">
            Cursor {status.cursor ? fmtDateTime(status.cursor) : "not set"}
          </p>
        </div>
        <TabsContent value="signals">
          <SignalsTable trades={trades} scanned={stats.scanned} />
        </TabsContent>
        <TabsContent value="pipeline">
          <PipelineTable filings={filings} />
        </TabsContent>
        <TabsContent value="runs">
          <RunsTable runs={runs} />
        </TabsContent>
      </Tabs>
    </>
  )
}

function DashboardFallback() {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[106px] rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-96 rounded-xl" />
    </>
  )
}

export default function Page() {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Image
            src="/logo.png"
            alt="Synra logo"
            width={36}
            height={36}
            loading="eager"
            className="size-9"
          />
          <div>
            <h1 className="font-heading text-xl font-semibold tracking-tight">
              Synra
            </h1>
            <p className="text-sm text-muted-foreground">
              Unplanned insider buying, surfaced from SEC Form 4 filings.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Suspense>
            <LivePollControls />
          </Suspense>
          <ThemeToggle />
        </div>
      </header>

      <Suspense fallback={<Skeleton className="h-[470px] rounded-xl" />}>
        <PortfolioSection />
      </Suspense>

      <Suspense fallback={<DashboardFallback />}>
        <DashboardBody />
      </Suspense>

      <footer className="text-xs text-muted-foreground">
        Screens Form 4 filings from the SEC EDGAR latest-filings feed. Keeps
        open-market purchases outside Rule 10b5-1 plans, of NYSE or Nasdaq
        stocks above $1 and worth at least $100M, by insiders who traded in each
        of the last three years but not in the trade&apos;s month every year,
        whose footnotes show a normal open-market buy, and only while the price
        is within 2% of the insider&apos;s; each one is bought with an Alpaca
        paper market order and posted once it fills. Not investment advice.
      </footer>
    </div>
  )
}
