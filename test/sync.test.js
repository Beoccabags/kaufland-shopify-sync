'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { draft, verify } = require('../shopify');
const { packages } = require('../tracking');
const { match } = require('../common');
const { plan } = require('../stock');
const v = {
  id: 'variant',
  sku: 'blue',
  barcode: '1234567890123',
  inventoryQuantity: 8,
  inventoryItem: { tracked: true },
  product: { status: 'ACTIVE' },
};
const item = {
  ref: '55',
  quantity: 3,
  shipped: 0,
  eans: ['01234567890123'],
  amount: 1100,
  shipping: 100,
};
const order = {
  id: 'ABC-1',
  currency: 'EUR',
  total: 1200,
  items: [item],
  address: {
    firstName: 'A',
    lastName: 'B',
    address1: 'Road 1',
    zip: '1234',
    city: 'Town',
    countryCode: 'NL',
  },
};
const shipment = {
  id: 'ship',
  createdAt: '2026-02-01T10:00:00Z',
  trackingInfo: [{ number: 'ABC123', company: 'PostNL' }],
  fulfillmentLineItems: {
    pageInfo: { hasNextPage: false },
    nodes: [
      {
        quantity: 1,
        lineItem: {
          variant: { id: v.id },
          customAttributes: [{ key: '_marketplace_line', value: '55' }],
        },
      },
    ],
  },
};
test('EAN, ambiguity and conflicting SKU', () => {
  assert.equal(match([v], item), v);
  assert.equal(match([v, { ...v, id: 'other' }], item), null);
  assert.equal(
    match([v, { ...v, sku: 'other', barcode: '2' }], { ...item, sku: 'other' }),
    null,
  );
  assert.equal(match([{ ...v, product: { status: 'DRAFT' } }], item), null);
});
test('exact price, even when the discount is indivisible', () => {
  const d = draft(order, [v]);
  assert.deepEqual(
    d.lineItems.map((i) => [i.quantity, i.priceOverride.amount]),
    [
      [1, '3.66'],
      [2, '3.67'],
    ],
  );
  assert.equal(d.shippingLine.priceWithCurrency.amount, '1.00');
  assert.equal(d.metafields[0].value, order.id);
  assert.equal(d.lineItems[0].customAttributes[0].value, item.ref);
  assert.throws(() =>
    verify(
      {
        totalPriceSet: {
          presentmentMoney: { amount: '12.00', currencyCode: 'PLN' },
        },
      },
      order,
    ),
  );
  assert.throws(() => draft({ ...order, total: 1201 }, [v]));
});
test('cancelled, partially shipped, missing data or product', () => {
  for (const delta of [
    { blocked: true },
    { shipped: 1 },
    { eans: [] },
    { quantity: 0 },
    { shipping: null },
  ])
    assert.throws(() =>
      draft({ ...order, items: [{ ...item, ...delta }] }, [v]),
    );
  assert.throws(() => draft({ ...order, address: {} }, [v]));
});
test('match fulfilled quantities and ignore a previous shipment', () => {
  const first = packages(order, [shipment], [v])[0];
  assert.equal(first.carrier, 'PostNL');
  assert.deepEqual(first.items, [{ orderItemId: '55', quantity: 1 }]);
  assert.equal(
    packages({ ...order, items: [{ ...item, shipped: 1 }] }, [shipment], [v])
      .length,
    0,
  );
  assert.throws(() =>
    packages(order, [{ ...shipment, trackingInfo: [] }], [v]),
  );
  assert.throws(() => packages(order, [shipment], [{ ...v, id: 'different' }]));
});
test('inventory buffer, cap, zero, duplicates and review guard', () => {
  const row = { ...item, key: '1', market: 'A', stock: 4 };
  const config = { max: 5, buffer: 1 };
  const result = (stock, quantity) =>
    plan([{ ...row, stock }], [{ ...v, inventoryQuantity: quantity }], config);
  assert.equal(result(4, 8).changes[0].desired, 5);
  assert.equal(result(4, -2).changes[0].desired, 0);
  assert.equal(result(4, 5).changes.length, 0);
  assert.equal(result(60, 5).guarded, true);
  assert.notEqual(result(60, 5).hash, result(59, 5).hash);
  assert.throws(() => plan([row, row], [v], config));
  assert.equal(plan([row], [], config).skipped.length, 1);
});
