// US dollar amounts, shown the same way everywhere. Prices in this project are illustrative, not quotes.
export const formatUsd = (v) => (v === null || v === undefined ? '—' : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`);
