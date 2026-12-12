'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { order, offer } = require('../market');
const merchant = 'fulfilled_by_merchant';
test('ignore on-hold offers and fulfillment by marketplace', () => {
  const row = {
    id_unit: 10,
    status: 'AVAILABLE',
    amount: 3,
    fulfillment_type: merchant,
  };
  assert.equal(offer(row).stock, 3);
  assert.equal(offer({ ...row, status: 'ONHOLD' }), undefined);
  assert.equal(
    offer({ ...row, fulfillment_type: 'fulfilled_by_kaufland' }),
    undefined,
  );
});
test('order units use already discounted prices, exclude cancellations', () => {
  const o = { id_order: 'TEST', storefront: 'de', fulfillment_type: merchant };
  const unit = {
    ...o,
    id_order_unit: 1,
    status: 'need_to_be_sent',
    price: 1200,
    shipping_rate: 300,
    currency: 'EUR',
    discounts: [{ discount_value: 150 }],
  };
  const data = order({
    ...o,
    order_units: [unit, { ...unit, id_order_unit: 2, status: 'cancelled' }],
  });
  assert.equal(data.total, 3000);
  assert.equal(data.items[1].blocked, true);
  assert.equal(data.items[0].blocked, false);
  assert.throws(() =>
    order({ ...o, order_units: [{ ...unit, id_order: 'OTHER' }] }),
  );
});
