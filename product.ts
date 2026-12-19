// THE PRODUCT'S OWN LOGIC. Built from MOLD.md (see AGENTS.md).
import type { Context, Delivery, Result } from "./types.ts";
import { onApproval, onRefundSettled, onTicket } from "./product/tickets.ts";

// R8/R9/R10 and the contract: a schedule.<name> job is always "handled", no work is defined,
// and no tool that changes anything is called.
function scheduled(name: string, rule: string): Result {
  return { status: "handled", summary: `No work is defined for the ${name} job (${rule}); no changes were made.` };
}

export async function handle(delivery: Delivery, ctx: Context): Promise<Result> {
  const kind = String(delivery.kind ?? "");
  ctx.log(`handling ${kind} (${delivery.request_id})`);
  switch (kind) {
    case "ticket.created":
      return onTicket(ctx, delivery);
    case "approval.decided":
      return onApproval(ctx, delivery);
    case "refund.settled":
      return onRefundSettled(ctx, delivery);
    case "schedule.daily_summary":
      return scheduled(kind, "R8");
    case "schedule.weekly_report":
      return scheduled(kind, "R9");
    case "schedule.packing_report":
      return scheduled(kind, "R10");
    default:
      if (kind.startsWith("schedule.")) return scheduled(kind, "contract");
      return { status: "rejected", summary: `Cannot process delivery kind "${kind}": it is not a kind this product knows.` };
  }
}
