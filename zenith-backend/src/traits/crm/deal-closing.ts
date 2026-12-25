/** When a deal in `won` or `lost` closed: what it says itself, or `at`; nothing for the other and for any other stage. */
export const closedAt = (deal: Record<string, any>, at: string) => ({
  wonAt: deal.wonAt ?? (deal.stage === "won" ? at : null),
  lostAt: deal.lostAt ?? (deal.stage === "lost" ? at : null),
});
