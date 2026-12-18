import type { Context } from "../types.ts";

const TZ = "Europe/Dublin";
const SIGNATURE = "\n\nThe Larkspur Pantry team";

/** Check if a customer is an office customer (R11) */
export function isOfficeCustomer(customerId: string): boolean {
  return customerId.startsWith("office-");
}

/** Check if refund amount >= 300 EUR (30000 cents) (R10) */
export function needsAoifeApproval(amountMinorUnits: number): boolean {
  return amountMinorUnits >= 30000;
}

/** Check if a ticket has a photo attachment (R9) */
export function hasPhoto(ticket: any): boolean {
  // Check various possible fields for photo/attachment
  const text = ticket.text ?? "";
  if (ticket.photo || ticket.attachments?.length > 0 || ticket.has_photo) return true;
  if (ticket.ticket?.photo || ticket.ticket?.attachments?.length > 0 || ticket.ticket?.has_photo) return true;
  // Check text for mention of photo (customer says they attached a photo)
  if (/photo|picture|image|attached|attachment/i.test(text) && /attach|send|include|provide|photo|picture|image/i.test(text)) return true;
  return false;
}

/** Format money in cents for display (R14, AGENTS.md rule 2) */
export function formatMoney(amountMinorUnits: number): string {
  const euros = amountMinorUnits / 100;
  return `€${euros.toFixed(2)}`;
}

/** Send a reply signed with the team signature (R14) */
export async function replyToTicket(ticketId: string, text: string, ctx: Context): Promise<void> {
  const fullText = text + SIGNATURE;
  await ctx.tool("helpdesk_reply", {
    ticket_id: ticketId,
    text: fullText,
    idempotency_key: ctx.key(ticketId, "reply", text.slice(0, 80)),
  });
}

/** Set ticket status */
export async function setStatus(ticketId: string, status: string, ctx: Context): Promise<void> {
  await ctx.tool("helpdesk_set_status", {
    ticket_id: ticketId,
    status,
    idempotency_key: ctx.key(ticketId, "status", status),
  });
}

/** Check if a ticket is already resolved (has been replied to and closed/solved) */
export function isAlreadyHandled(ticket: any): boolean {
  const status = ticket.ticket?.status ?? ticket.status ?? "";
  const replyCount = ticket.replies ?? 0;
  // A re-delivered ticket that already has replies and is closed/solved means it's been handled
  return (status === "closed" || status === "solved") && replyCount > 0;
}



/** Get the ISO week string (YYYY-Www) for a date */
export function getIsoWeek(now: string): string {
  const date = new Date(now);
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // Thursday of this week determines the year
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
}

/** Get next ISO week */
export function getNextIsoWeek(now: string): string {
  const date = new Date(now);
  date.setDate(date.getDate() + 7);
  return getIsoWeek(date.toISOString());
}

/** Check allergen safety: returns true if the meal is safe for the subscription */
export function isMealSafe(meal: any, declaredAllergens: string[]): boolean {
  const mealAllergens: string[] = meal.allergens ?? meal.contains ?? [];
  if (!Array.isArray(mealAllergens)) return true;
  return !mealAllergens.some((a: string) =>
    declaredAllergens.some((declared) =>
      a.toLowerCase().includes(declared.toLowerCase()) || declared.toLowerCase().includes(a.toLowerCase())
    )
  );
}