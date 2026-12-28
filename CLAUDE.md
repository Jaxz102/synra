# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Synra polls the SEC EDGAR Form 4 feed, screens each filing against the criteria in the "SEC Filtering Pipeline" Linear doc (https://linear.app/syrna/document/sec-filtering-pipeline-9c991fe1576a), buys each one that passes with an Alpaca paper-trading market order, posts it to a Next.js dashboard once the order fills, and rests a take-profit limit sell for the filled shares. The Linear doc is the spec; the README lists the steps as implemented. `README.md` describes the pipeline steps and every `.env` variable — read it first; this file covers what the README doesn't.

Follow `AGENTS.md`: this is Next.js 16 with breaking changes — check `node_modules/next/dist/docs/` before writing Next-specific code.

## Commands

Runtime is **Bun** (not Node); scripts use `bun --bun next ...`. `make help` lists all targets.

```bash
make start                 # db up → migrate → next dev (http://localhost:3000)
bun run dev                # dev server only (assumes synradb is running)
bun run typecheck          # tsc --noEmit
bun run lint               # eslint (next core-web-vitals + typescript)
bun run format             # prettier (no semicolons, tailwind class sorting)
bun run build && bun run start

# Database (Postgres in OrbStack, container `synradb`, host port 5433)
bun run db:up / make db    # start container
bun run db:migrate         # apply drizzle/ migrations (scripts/migrate.ts, retries while Postgres boots)
bun run db:generate        # diff lib/db/schema.ts → new drizzle/*.sql (commit it)
make db-reset              # drop the volume and re-migrate
bun run db:psql / db:studio

# Pipeline
curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/poll  # the only way to start a run (202; 409 if one is active)
```

There is no test suite. Verify changes with `bun run typecheck`, `bun run lint`, and a local run through the cron endpoint (orders are stubbed outside production, see below). Changes to the step 8 footnote review (`lib/pipeline/footnotes.ts` prompt, schema or model) should be checked with `bun run eval:footnotes` (README "Evals"); `labels.json` is hand-labeled ground truth, so never edit labels to make a run pass.

## Architecture

**Data flow:** `lib/sec/feed.ts` (Atom feed delta by cursor) → `lib/sec/form4.ts` (XML parse, purchase/stock helpers) → `evaluateFiling` in `lib/pipeline/poll.ts`, which runs the doc's steps 1-8 in order (P purchase; 10b5-1 checkbox; director or officer in box 5; $1 minimum on filing and Alpaca price; insider criteria via `lib/pipeline/insider-criteria.ts` + `lib/sec/insider.ts`; price drift via Alpaca market data; market cap via `lib/finnhub/client.ts`; NYSE/Nasdaq listing via `lib/alpaca/client.ts` plus the footnote review in `lib/pipeline/footnotes.ts`, keyword rules + Grok via `lib/ai/grok.ts`). Then step 9 places a market buy, waits for the fill, and only then writes `stocks`/`insiders`/`trades`; steps 6-9 are deferred (filing left `queued`, no attempt used) while the market is closed. Then `lib/pipeline/sells.ts` places the trade's take-profit sell. The first failing step is the filing's `skipped_*` status, and its `RunCounters` key has the same name. Every screened filing (posted or not) lands in `filings` with a `status` + `reason`; every step-5 evaluation lands in `insider_analyses`. `lib/queries.ts` is the only read layer for the dashboard (`app/page.tsx`). Its tables are served through `getDashboard(version)` (`"use cache: remote"` keyed by `kv.dashboard_version`; Cache Components is on, so there is no `unstable_cache`, `revalidate` or `dynamic` segment config), and the page refreshes only when `checkDashboard` (`app/actions.ts`) reports a new version or run state. The poll bumps the version when it posts a trade and when a run ends, so any new code path that changes dashboard data must bump it too (otherwise viewers see stale data for up to an hour). The portfolio chart is the exception: `getPortfolio` (`lib/queries.ts`, wrapping `loadPortfolio` in `lib/portfolio.ts`; live Alpaca reads, nothing stored) is cached for about a minute regardless of the version, in its own `<Suspense>`, so an Alpaca outage only takes down that card. Keep large JSONB columns out of the list queries; the trade dialog loads `transactions`/`history` on open through `loadTradeDetail`.

**Pipeline orchestration (`lib/pipeline/`):** `runPoll` in `poll.ts` is the single entry point (trigger `schedule`; `manual`/`cli` survive only on old `poll_runs` rows). It holds a process-wide lock (`globalThis.__synraPollLock`), so concurrent runs are rejected rather than queued. The cursor (`kv.feed_cursor_updated`) advances after each filing, oldest-first, so interrupted runs resume; errored filings are retried on later runs up to `MAX_ATTEMPTS = 3`. Take-profit sells (`lib/pipeline/sells.ts`) are day orders, so `reconcileSells` runs before the feed on every run: it syncs open `sell_orders` rows with one bulk order list, then places the missing sells. Each trade is its own lot, sized from its own fill, never from the Alpaca position (which holds other buys and unmanaged trades). A trade is managed only if `trades.take_profit_price` was set when it was first posted; never backfill it. The `sell_orders` row is written before the order is sent and its id is the client order id, which is what keeps a lot from having two live sells: keep that order. Alpaca rejects a market buy while a sell of the same symbol is open, so any buy must go through `buy()` in `poll.ts`, which cancels and re-places them. There is no in-process scheduler: runs start only from `GET /api/cron/poll`. There is deliberately no CLI poll script; don't add one.

**Process-global singletons:** the DB pool, poll lock, and SEC rate-limit gate all live on `globalThis` (`__synra*`) so they survive Next dev HMR reloads. Follow that pattern for any new long-lived state.

**Database (`lib/db/`):** `schema.ts` is the source of truth; never hand-edit `drizzle/*.sql`. Drizzle uses `casing: "snake_case"` — write camelCase property names and column names are derived. Primary keys are SEC identifiers (`stocks.id` = issuer CIK, `insiders.id` = reporting-owner CIK, `trades.id` = accession number). The driver is postgres.js (`drizzle-orm/postgres-js`), chosen because it runs on both Bun locally and Node on Vercel; use Drizzle's built-in `jsonb()` for JSON columns (Bun.SQL, which needed a custom helper, is gone). `lib/db/index.ts` exports `getDb()`, `kvGet/kvSet/kvDelete`, and re-exports the schema; import from `@/lib/db`.

**External clients:** `lib/sec/client.ts` `secFetch` serialises all SEC requests through a ~8 req/s gate with backoff — always go through it, never raw `fetch` to sec.gov. `lib/finnhub/client.ts` does the same at 1 req/s (free tier: 60/min). `lib/alpaca/client.ts` spaces trading API requests 350ms apart (limit: 200/min). All use `throttle()` from `lib/throttle.ts`. `lib/alpaca/client.ts` keys orders by accession number (`client_order_id`) so a filing is never bought twice. Alpaca, Finnhub and xAI keys are required: `runPoll` fails up front without them, which leaves the cursor in place. Alpaca should stay on the paper endpoint. Outside production (`!env.isProduction`, i.e. `VERCEL_ENV` is not `production`; deliberately not `NODE_ENV`, which `next build` sets locally too) Alpaca write requests never go out: `placeMarketBuy` returns a stubbed instant fill (`stub-` order id), `placeLimitSell` a stubbed order that stays open, `cancelOrder` is a no-op, and `request()` throws on any other non-GET as a backstop. Reads still hit Alpaca. Any new Alpaca write must get a stub too.

**Config:** all env access is centralised in `lib/env.ts` with defaults; add new variables there (and to `.env.example` / README table) rather than reading `process.env` elsewhere.

**UI:** shadcn/ui components in `components/ui/` (radix-ui + Tailwind v4, `cn` from `lib/utils.ts`); dashboard-specific pieces in `components/dashboard/`. `app/page.tsx` prerenders a static shell (header, footer) and streams the data in `<Suspense>`; the live poll status is read after `connection()`, the tables through the cached `getDashboard`.

`scripts/import-sqlite.ts` is a one-off legacy importer from the pre-Postgres SQLite file; safe to delete once `data/synra.db` is gone.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
