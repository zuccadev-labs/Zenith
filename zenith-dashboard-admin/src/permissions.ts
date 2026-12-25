/** Zenith's rule for permissions, only to choose what to show: Zenith itself checks every request. */
export const can = (held: readonly string[], wanted: string): boolean => {
  const [area, action] = wanted.split(":");
  return held.some((g) => {
    if (g === "*" || g === wanted) return true;
    const [a, b] = g.split(":");
    return (b === "*" && a === area) || (a === "*" && b === action);
  });
};
