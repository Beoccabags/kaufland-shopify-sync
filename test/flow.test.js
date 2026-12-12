'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const shop = require('../shopify');

test('a mismatched draft cannot become a paid order', async (t) => {
  const env = {
    SHOPIFY_SHOP: 'test-store',
    SHOPIFY_CLIENT_ID: 'example',
    SHOPIFY_CLIENT_SECRET: 'example',
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const calls = [];
  const response = (data) => new Response(JSON.stringify({ data }));
  t.mock.method(global, 'fetch', async (url, request) => {
    if (url.endsWith('/access_token'))
      return new Response(JSON.stringify({ access_token: 'example' }));
    const { query } = JSON.parse(request.body);
    calls.push(query);
    if (query.includes('customers('))
      return response({
        customers: { nodes: [], pageInfo: { hasNextPage: false } },
      });
    if (query.includes('customerCreate'))
      return response({
        customerCreate: { customer: { id: 'customer' }, userErrors: [] },
      });
    if (query.includes('draftOrderCreate'))
      return response({
        draftOrderCreate: {
          draftOrder: {
            id: 'draft',
            ready: true,
            totalPriceSet: {
              presentmentMoney: { amount: '12.01', currencyCode: 'EUR' },
            },
          },
          userErrors: [],
        },
      });
    throw Error('unexpected write');
  });
  const stages = [];
  await assert.rejects(
    shop
      .connect()
      .create(
        {},
        {
          address: { firstName: 'A', lastName: 'B' },
          total: 1200,
          currency: 'EUR',
        },
        (stage) => stages.push(stage),
      ),
    /total mismatch/,
  );
  assert.deepEqual(stages, ['creating draft', 'checking draft']);
  assert.equal(calls.length, 3);
});
