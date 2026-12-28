CREATE TABLE "sell_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"trade_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"qty" double precision NOT NULL,
	"limit_price" numeric(18, 4) NOT NULL,
	"alpaca_order_id" text,
	"submitted_at" timestamp with time zone,
	"filled_qty" double precision DEFAULT 0 NOT NULL,
	"filled_avg_price" numeric(18, 4),
	"filled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "alpaca_symbol" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "take_profit_price" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "sold_qty" double precision;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "sold_avg_price" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "sold_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "sell_error" text;--> statement-breakpoint
ALTER TABLE "sell_orders" ADD CONSTRAINT "sell_orders_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sell_orders_trade_id_idx" ON "sell_orders" USING btree ("trade_id");