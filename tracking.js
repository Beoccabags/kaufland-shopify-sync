'use strict';
const { check, match, digest } = require('./common');
const { name } = require('./market');
function packages(order, fulfillments, variants) {
  const lines = new Map(order.items.map((i) => [i.ref, { ...i, used: 0 }]));
  check(
    lines.size === order.items.length && order.items.every((i) => !i.blocked),
    'blocked shipment',
  );
  const out = [];
  for (const f of [...fulfillments].sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  )) {
    check(
      !f.fulfillmentLineItems.pageInfo.hasNextPage,
      'too many fulfillment lines',
    );
    const amounts = new Map();
    for (const { quantity, lineItem } of f.fulfillmentLineItems.nodes) {
      const ref = lineItem.customAttributes.find(
        (a) => a.key === '_marketplace_line',
      )?.value;
      const i = lines.get(ref);
      check(
        i &&
          lineItem.variant?.id &&
          match(variants, i)?.id === lineItem.variant.id &&
          Number.isInteger(quantity) &&
          quantity > 0,
        'unmatched fulfillment line',
      );
      amounts.set(ref, (amounts.get(ref) || 0) + quantity);
    }
    const items = [];
    let previous = false;
    for (const [ref, quantity] of amounts) {
      const i = lines.get(ref);
      i.used += quantity;
      check(i.used <= i.quantity, 'excess shipment');
      if (i.used <= i.shipped) {
        previous = true;
        continue;
      }
      check(i.used - quantity >= i.shipped, 'partial overlap');
      items.push({ orderItemId: ref, quantity });
    }
    if (!items.length) continue;
    check(!previous || name === 'Kaufland', 'partial package overlap');
    check(
      f.trackingInfo.length === 1 &&
        f.trackingInfo[0].number?.trim() &&
        f.trackingInfo[0].company?.trim(),
      'missing or ambiguous tracking',
    );
    const { company, number } = f.trackingInfo[0];
    const code = company.toLowerCase().replace(/[^a-z0-9]/g, '');
    const carrier =
      {
        postnl: 'PostNL',
        dhl: 'DHL',
        dhlexpress: 'DHL Express',
        dhlecommerce: 'DHL Ecommerce',
        dpd: 'DPD',
        ups: 'UPS',
        gls: 'GLS',
        fedex: 'FedEx',
      }[code] || 'Other';
    const reference = String(parseInt(digest(f.id).slice(0, 12), 16) + 1);
    out.push({
      id: f.id,
      reference,
      number,
      company,
      carrier,
      date: f.createdAt,
      items,
    });
  }
  return out;
}
module.exports = { packages };
