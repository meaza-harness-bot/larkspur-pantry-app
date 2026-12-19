// Date and packing-cutoff rules for the Larkspur Pantry.
// R1: business days and dates are counted in Europe/Dublin.
// R2: Tuesday boxes close Sunday 18:00; Thursday boxes close Tuesday 18:00;
//     Saturday boxes close Thursday 18:00; changes after the cutoff apply to the next week.
// D1: the 48-hour policy page is out of date; these delivery-day cutoffs win.

export const TZ = "Europe/Dublin";

const WEEKDAY: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
};

// The day of the week a delivery day name ("Tuesday", "Thu", ...) means.
export function deliveryWeekday(value: unknown): number | undefined {
  if (typeof value === "number" && value >= 0 && value <= 6) return value;
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase().replace(/[^a-z]/g, "");
  return WEEKDAY[key];
}

export type Local = { y: number; m: number; d: number; hh: number; mm: number; weekday: number };

// The Europe/Dublin calendar parts of an ISO time (or date).
export function localParts(iso: string): Local {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const dt = new Date(iso);
  const ff = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of ff.formatToParts(dt)) parts[p.type] = p.value;
  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const hh = Number(parts.hour) % 24;
  const mm = Number(parts.minute);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  void dateOnly;
  return { y, m, d, hh, mm, weekday };
}

function ymd({ y, m, d }: Local): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDays({ y, m, d }: Local, days: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

// ISO week ("YYYY-Www") for a Europe/Dublin calendar date.
export function isoWeek(date: { y: number; m: number; d: number }): string {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d));
  const day = (t.getUTCDay() + 6) % 7; // Monday = 0
  t.setUTCDate(t.getUTCDate() - day + 3); // Thursday of this ISO week
  const isoYear = t.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4day = (jan4.getUTCDay() + 6) % 7;
  const week1Thu = new Date(Date.UTC(isoYear, 0, 4 - jan4day + 3));
  const week = 1 + Math.round((t.getTime() - week1Thu.getTime()) / (7 * 86_400_000));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

// R2: the packing cutoff of a delivery day. It is two local (Europe/Dublin) days before the
// delivery, at that delivery day's cutoff time:
//   Tuesday boxes close Sunday 18:00; Thursday boxes close Tuesday 12:00; Saturday boxes close Thursday 18:00.
// Changes after the cutoff apply to the following week.
const CUTOFF_HOUR: Record<number, number> = { 2: 18, 4: 12, 6: 18 };
export function cutoffHour(weekday: number): number {
  return CUTOFF_HOUR[weekday] ?? 18;
}

// The delivery week a change now applies to, for a given delivery weekday.
// Returns the ISO week of the targeted box's delivery date (after the cutoff shifts it a week).
export function targetDeliveryWeek(nowIso: string, weekday: number): { week: string; delivery: { y: number; m: number; d: number }; afterCutoff: boolean } {
  const now = localParts(nowIso);
  const delta = (weekday - now.weekday + 7) % 7;
  let delivery = addDays(now, delta);
  const hour = cutoffHour(weekday);
  let afterCutoff = false;
  if (delta < 2) afterCutoff = true;
  else if (delta === 2) afterCutoff = now.hh * 60 + now.mm >= hour * 60;
  if (afterCutoff) delivery = addDays(now, delta + 7);
  return { week: isoWeek(delivery), delivery, afterCutoff };
}
