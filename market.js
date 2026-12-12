'use strict';
const { createHmac } = require('node:crypto');
const { check, required, request, validId, sleep } = require('./common');
const merchant = 'fulfilled_by_merchant';
function order(data) {
  const a = data.shipping_address || {},
    units = data.order_units;
  check(
    units?.length && data.fulfillment_type === merchant,
    'not a merchant order',
  );
  const currency = units[0].currency;
  const items = units.map((u) => {
    check(
      u.id_order === data.id_order &&
        u.storefront === data.storefront &&
        u.fulfillment_type === merchant &&
        Number.isSafeInteger(u.id_order_unit) &&
        u.currency === currency,
      'inconsistent order unit',
    );
    const sent = ['sent', 'received', 'sent_and_autopaid'].includes(u.status);
    return {
      ref: String(u.id_order_unit),
      quantity: 1,
      shipped: sent ? 1 : 0,
      eans: u.product?.eans,
      blocked: !!u.cancel_reason || (!sent && u.status !== 'need_to_be_sent'),
      amount: u.price,
      shipping: u.shipping_rate,
    };
  });
  return {
    id: data.id_order,
    market: data.storefront,
    currency,
    items,
    address: {
      firstName: a.first_name,
      lastName: a.last_name,
      company: a.company_name,
      address1: [a.street, a.house_number].filter(Boolean).join(' '),
      address2: a.additional_field,
      zip: a.postcode,
      city: a.city,
      countryCode: a.country,
    },
    total: items.reduce((sum, i) => sum + i.amount + i.shipping, 0),
  };
}
function offer(u) {
  if (u.fulfillment_type !== merchant || u.status !== 'AVAILABLE') return;
  check(Number.isSafeInteger(u.id_unit), 'invalid unit');
  return {
    market: u.storefront,
    key: String(u.id_unit),
    eans: u.product?.eans,
    stock: u.amount,
  };
}
function connect(markets) {
  const key = required('KAUFLAND_CLIENT_KEY'),
    secret = required('KAUFLAND_SECRET');
  async function call(path, query = {}, body) {
    const url =
      'https://sellerapi.kaufland.com/v2/' +
      path +
      (query instanceof URLSearchParams || Object.keys(query).length
        ? '?' + new URLSearchParams(query)
        : '');
    const method = body ? 'PATCH' : 'GET',
      raw = body ? JSON.stringify(body) : '';
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret)
      .update([method, url, raw, ts].join('\n'))
      .digest('hex');
    return request('Kaufland ' + path.split('/')[0], url, {
      method,
      headers: {
        'Shop-Client-Key': key,
        'Shop-Signature': signature,
        'Shop-Timestamp': ts,
        'Content-Type': 'application/json',
        'User-Agent': 'ShopifySellerSync/1.0',
      },
      body: raw || undefined,
    });
  }
  async function list(path, query) {
    const out = [];
    for (;;) {
      const params = new URLSearchParams(query);
      params.set('limit', '100');
      params.set('offset', String(out.length));
      const { data, pagination } = await call(path, params);
      check(
        Array.isArray(data) && Number.isInteger(pagination?.total),
        'incomplete page',
      );
      out.push(...data);
      if (out.length >= pagination.total) return out;
      check(data.length && out.length < 100000, 'pagination failed');
    }
  }
  return {
    async open() {
      const rows = (
        await list('order-units', [
          ['status', 'need_to_be_sent'],
          ['status', 'open'],
        ])
      ).filter(
        (u) =>
          markets.includes(u.storefront) && u.fulfillment_type === merchant,
      );
      this.hold = rows.some((u) => u.status === 'open');
      return [
        ...new Set(
          rows
            .filter((u) => u.status === 'need_to_be_sent')
            .map((u) => u.id_order),
        ),
      ];
    },
    async get(id) {
      const data = (await call('orders/' + validId(id))).data;
      check(
        data?.id_order === id && markets.includes(data.storefront),
        'wrong order',
      );
      return order(data);
    },
    async catalog() {
      const out = [];
      for (const storefront of markets) {
        const rows = await list('units', { storefront, embedded: 'products' });
        check(
          rows.every((u) => u.storefront === storefront),
          'wrong storefront',
        );
        out.push(...rows.map(offer).filter(Boolean));
      }
      return out;
    },
    async stock(row, desired) {
      await sleep(220);
      await call(
        'units/' + row.key,
        { storefront: row.market },
        { amount: desired },
      );
    },
    async send(o, p) {
      for (const i of p.items) {
        check(i.quantity === 1, 'invalid shipment quantity');
        await call(
          'order-units/' + validId(i.orderItemId) + '/send',
          {},
          { carrier_code: p.carrier, tracking_numbers: p.number },
        );
      }
    },
  };
}
module.exports = { name: 'Kaufland', connect, order, offer };
