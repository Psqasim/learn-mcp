// One object per company, named org:<orgId> (step 20): the month's usage
// counter. A Durable Object handles one call at a time and these methods never
// wait on anything, so twenty calls at once are counted one after another and
// can't slip past the limit together.
import { DurableObject } from "cloudflare:workers";

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, units INTEGER NOT NULL)");
  }

  used(period: string): number {
    return this.ctx.storage.sql.exec<{ units: number }>("SELECT units FROM usage WHERE period = ?", period).toArray()[0]?.units ?? 0;
  }

  // Count the units, or refuse and count nothing.
  take(period: string, units: number, limit: number): { allowed: boolean; used: number } {
    const used = this.used(period);
    if (used + units > limit) return { allowed: false, used };
    if (units > 0) {
      this.ctx.storage.sql.exec(
        "INSERT INTO usage (period, units) VALUES (?, ?) ON CONFLICT (period) DO UPDATE SET units = units + excluded.units",
        period,
        units,
      );
    }
    return { allowed: true, used: used + units };
  }

  // A call that did nothing (refused, or only asked a question) is given back.
  refund(period: string, units: number): void {
    this.ctx.storage.sql.exec("UPDATE usage SET units = max(0, units - ?) WHERE period = ?", units, period);
  }
}
