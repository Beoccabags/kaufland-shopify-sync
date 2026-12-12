'use strict';
const { check, match, digest } = require('./common');
function plan(catalog, variants, config) {
  const changes = [],
    skipped = [],
    seen = new Set();
  for (const row of catalog) {
    const v = match(variants, row);
    const key = row.market + '/' + row.key;
    check(!seen.has(key), 'duplicate stock record');
    seen.add(key);
    if (
      !v?.inventoryItem.tracked ||
      !Number.isInteger(v.inventoryQuantity) ||
      !Number.isInteger(row.stock) ||
      row.stock < 0
    ) {
      skipped.push(key);
      continue;
    }
    const desired = Math.max(
      0,
      Math.min(config.max, v.inventoryQuantity - config.buffer),
    );
    if (row.stock !== desired) changes.push({ row, desired, variant: v.id });
  }
  const review = changes
    .map(({ row, desired, variant }) => [
      row.market,
      row.key,
      variant,
      row.stock,
      desired,
    ])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const guarded =
    changes.length > Math.max(8, Math.floor(catalog.length / 3)) ||
    changes.some((c) => Math.abs(c.row.stock - c.desired) > 20);
  return { changes, skipped, guarded, review, hash: digest(review) };
}
// European Amazon stores often share inventory. Send one update per SKU and
// current quantity, then compare every store again on a subsequent run.
function batch(changes, shared) {
  const keys = new Set();
  return changes.filter(({ row, desired }) => {
    const k = JSON.stringify([row.key, row.stock, desired]);
    if (shared && keys.has(k)) return false;
    keys.add(k);
    return true;
  });
}
module.exports = { plan, batch };
