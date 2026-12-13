// "spend" counts toward spending reports. "income" and "transfer" never do:
// an ATM withdrawal is a transfer to your own wallet, and the cash receipts you
// scan afterwards are what count as spending.
export type CategoryKind = "spend" | "income" | "transfer";

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
  color: string;
}

export const CATEGORIES: Category[] = [
  { id: "groceries", name: "Groceries", kind: "spend", color: "#2f7d4f" },
  { id: "dining", name: "Restaurants & cafés", kind: "spend", color: "#c2672b" },
  { id: "delivery", name: "Food delivery", kind: "spend", color: "#d99a2b" },
  { id: "transport", name: "Fuel & transport", kind: "spend", color: "#3b6ea8" },
  { id: "utilities", name: "Bills & utilities", kind: "spend", color: "#5b5f97" },
  { id: "subscriptions", name: "Subscriptions", kind: "spend", color: "#8b4f9e" },
  { id: "health", name: "Health & pharmacy", kind: "spend", color: "#b8475a" },
  { id: "shopping", name: "Clothes & shopping", kind: "spend", color: "#a0733f" },
  { id: "home", name: "Home & household", kind: "spend", color: "#6b8f71" },
  { id: "personal", name: "Personal care", kind: "spend", color: "#c27a9a" },
  { id: "entertainment", name: "Entertainment", kind: "spend", color: "#4f8fa6" },
  { id: "travel", name: "Travel", kind: "spend", color: "#2b8c8c" },
  { id: "fees", name: "Bank fees", kind: "spend", color: "#7a7a7a" },
  { id: "other", name: "Other", kind: "spend", color: "#9a958a" },
  { id: "income", name: "Income", kind: "income", color: "#1f6f43" },
  { id: "transfer", name: "Transfers & savings", kind: "transfer", color: "#8a8a8a" },
  { id: "cash", name: "Cash withdrawal", kind: "transfer", color: "#6f6a5f" },
];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [string, ...string[]];

const byId = new Map(CATEGORIES.map((c) => [c.id, c]));

export function category(id: string): Category {
  return byId.get(id) ?? byId.get("other")!;
}

// Bills and subscriptions arrive once a month on their own day. Spreading them
// over the month (for pace, per-day amounts or "vs usual") would misread them.
const FIXED_COSTS = new Set(["subscriptions", "utilities", "fees"]);

export function isFixedCost(categoryId: string): boolean {
  return FIXED_COSTS.has(categoryId);
}

export function isSpend(categoryId: string): boolean {
  return category(categoryId).kind === "spend";
}

/** One line per category, for prompts. */
export function categoryList(): string {
  return CATEGORIES.map((c) => `- ${c.id}: ${c.name} (${c.kind})`).join("\n");
}
