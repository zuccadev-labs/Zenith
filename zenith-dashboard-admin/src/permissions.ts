/** Zenith's rule for permissions, only to choose what to show: Zenith itself checks every request. */
/** What a pattern such as `*:read` does not give: only its own name, or `employees:*`. */
const EXPLICIT = new Set(["plans:manage", "employees:read", "employees:manage", "audit:read", "logs:read", "push:send"]);

export const can = (held: readonly string[], wanted: string): boolean => {
  const [area, action] = wanted.split(":");
  return held.some((g) => {
    if (g === "*" || g === wanted) return true;
    const [a, b] = g.split(":");
    return (b === "*" && a === area) || (a === "*" && b === action && !EXPLICIT.has(wanted));
  });
};

/** Whether `held` may give `asked`, a permission or a pattern: Zenith only lets one give what one has. */
export const covers = (held: readonly string[], asked: string): boolean =>
  held.includes("*") || held.includes(asked) || (!asked.includes("*") && can(held, asked));
