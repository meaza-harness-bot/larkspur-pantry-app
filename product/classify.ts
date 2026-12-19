// Reading meaning out of the customer's free text (AGENTS.md rule 5).
// Amounts, dates and whether something is before a cutoff are never decided here.
import type { Context } from "../types.ts";
import type { Line } from "./read.ts";

export type Intent =
  | "skip" | "pause" | "cancel" | "address_change" | "meal_swap"
  | "missing_item" | "spoiled_item" | "other";

const INTENTS: Intent[] = [
  "skip", "pause", "cancel", "address_change", "meal_swap", "missing_item", "spoiled_item", "other",
];

const KEYWORDS: Array<[Intent, RegExp]> = [
  ["missing_item", /missing|not in (my|the) box|did ?n[o']?t (arrive|come|turn up|get|receive)|was ?n[o']?t in|absent|never (arrived|got|received|came)|no \w+ in (my|the) box|short(ed)? (of|by)|left (out|off)|forgot( to (pack|include))?|not received|never showed/i],
  ["spoiled_item", /spoil|mou?ld|mold|damag|rotten|rot\b|gone off|off\b|smell|sour|leak|bruis|squash|mushy|unusable|inedible|stale|wilted|bad\b/i],
  ["skip", /skip/i],
  ["pause", /pause|put (my|the) box on hold|hold my (box|subscription)|suspend/i],
  ["cancel", /cancel|end my (subscription|box)|stop my (subscription|box)/i],
  ["address_change", /address|move (house|home|flat)|new (home|address)|deliver(ed)? to|change.{0,20}(where|deliver)/i],
  ["meal_swap", /swap|swit(ch)?|change.{0,25}(meal|dish|option)|instead of|replace.{0,20}(meal|dish)/i],
  // A plain "change my box" is a box change; the more specific words above win first.
  ["skip", /change|amend|adjust|update my (box|subscription|order)/i],
];

function keywordIntent(text: string): Intent | undefined {
  for (const [intent, pattern] of KEYWORDS) if (pattern.test(text)) return intent;
  return undefined;
}

async function ask(ctx: Context, question: string, text: string, options: string[]): Promise<string> {
  try {
    return await ctx.judge(question, text, options);
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    return options[options.length - 1]; // judgement service unavailable: fall back to keywords
  }
}

export async function classifyIntent(ctx: Context, text: string): Promise<Intent> {
  if (!text || text.trim() === "") return "other";
  const answer = await ask(ctx, "What does the customer want the pantry to do about their box or order?", text, INTENTS);
  const judged = INTENTS.includes(answer as Intent) ? (answer as Intent) : undefined;
  // Rule 5: a catch-all must not close a case the words plainly cover.
  if (!judged || judged === "other") return keywordIntent(text) ?? "other";
  return judged;
}

// R3/R4: the item the customer means, from the order's own line names (never invented).
export async function chooseLine(ctx: Context, text: string, lines: Line[]): Promise<Line | null> {
  const named = lines.filter((l) => l.name.trim() !== "");
  if (named.length === 1) return named[0];
  if (named.length === 0) return null;
  const options = [...new Set(named.map((l) => l.name)), "unclear"];
  const answer = await ask(ctx, "Which of the ordered items is the customer talking about?", text, options);
  const hit = named.find((l) => l.name.toLowerCase() === answer.toLowerCase());
  if (hit) return hit;
  // Second read (rule 5): a line whose own words appear in the customer's words.
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4));
  let best: Line | null = null;
  let bestScore = 0;
  for (const l of named) {
    const parts = l.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
    const score = parts.filter((w) => words.has(w)).length;
    if (score > bestScore) {
      bestScore = score;
      best = l;
    }
  }
  return best;
}

export type Photo = "provided" | "missing" | "unclear";

export async function classifyPhoto(ctx: Context, text: string, attachments: unknown[]): Promise<Photo> {
  if (attachments.length > 0) return "provided";
  const answer = await ask(ctx, "Has the customer sent or clearly referred to a photo of the item in this message?", text, ["photo_provided", "no_photo", "unclear"]);
  if (answer === "photo_provided") return "provided";
  if (answer === "no_photo") return "missing";
  return "unclear";
}

// The meal the customer wants in place of one in the box, chosen from the subscription's own meals.
export async function chooseMeal(ctx: Context, text: string, meals: string[]): Promise<string | null> {
  const options = [...new Set(meals.filter((m) => m.trim() !== "")), "unclear"];
  if (options.length <= 1) return null;
  const answer = await ask(ctx, "Which meal does the customer want in their box?", text, options);
  const hit = meals.find((m) => m.toLowerCase() === answer.toLowerCase());
  if (hit) return hit;
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4));
  return meals
    .filter((m) => m.split(/[^a-z0-9]+/).some((w) => w.length >= 4 && words.has(w.toLowerCase())))
    .sort((a, b) => b.length - a.length)[0] ?? null;
}

export async function hasPhoto(ctx: Context, text: string): Promise<boolean> {
  return (await classifyPhoto(ctx, text, [])) === "provided";
}
