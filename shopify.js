'use strict';
const {
  required,
  check,
  request,
  token,
  match,
  cents,
  validId,
  sleep,
} = require('./common');
const { name } = require('./market');
const tag = name + '-sync';
const totalFields =
  'totalPriceSet { presentmentMoney { amount currencyCode } }';
const refField =
  'metafield(namespace:"custom",key:"marketplace_bestelnummer"){value}';
function draft(o, variants) {
  validId(o.id);
  const { address, currency, items } = o;
  check(
    !o.partial &&
      items.length &&
      items.every((i) => !i.blocked && i.shipped === 0),
    'cancellation or partial shipment',
  );
  check(
    ['firstName', 'lastName', 'address1', 'zip', 'city', 'countryCode'].every(
      (k) => address[k]?.trim(),
    ),
    'incomplete recipient',
  );
  check(
    /^[A-Z]{3}$/.test(currency) && /^[A-Z]{2}$/.test(address.countryCode),
    'invalid currency or country',
  );
  const money = (n) => ({
    amount: (n / 100).toFixed(2),
    currencyCode: currency,
  });
  let shipping = 0,
    total = 0;
  const lineItems = [];
  for (const i of items) {
    const v = match(variants, i);
    check(v, 'missing or ambiguous variant');
    check(
      Number.isSafeInteger(i.quantity) &&
        i.quantity > 0 &&
        Number.isSafeInteger(i.amount) &&
        i.amount >= i.quantity &&
        Number.isSafeInteger(i.shipping) &&
        i.shipping >= 0,
      'invalid order amounts',
    );
    total += i.amount + i.shipping;
    shipping += i.shipping;
    // Keep the exact line total when an order-level discount leaves a remainder.
    const base = Math.floor(i.amount / i.quantity),
      extra = i.amount % i.quantity;
    for (const [quantity, unit] of [
      [i.quantity - extra, base],
      [extra, base + 1],
    ]) {
      if (quantity)
        lineItems.push({
          variantId: v.id,
          quantity,
          priceOverride: money(unit),
          customAttributes: [
            { key: '_marketplace_line', value: validId(i.ref) },
          ],
        });
    }
  }
  check(
    new Set(items.map((i) => i.ref)).size === items.length && total === o.total,
    'duplicate lines or inconsistent total',
  );
  return {
    shippingAddress: address,
    billingAddress: address,
    presentmentCurrencyCode: currency,
    lineItems,
    note: o.id,
    tags: [name, tag],
    acceptAutomaticDiscounts: false,
    ...(shipping
      ? { shippingLine: { title: name, priceWithCurrency: money(shipping) } }
      : {}),
    metafields: [
      {
        namespace: 'custom',
        key: 'marketplace_bestelnummer',
        type: 'single_line_text_field',
        value: o.id,
      },
    ],
  };
}
function verify(result, o) {
  const price = result?.totalPriceSet?.presentmentMoney;
  check(
    price?.currencyCode === o.currency && cents(price.amount) === o.total,
    'Shopify total mismatch',
  );
}
function connect() {
  const shop = required('SHOPIFY_SHOP').replace(/\.myshopify\.com$/, '');
  check(/^[a-zA-Z0-9-]+$/.test(shop), 'invalid shop');
  const admin = 'https://' + shop + '.myshopify.com/admin/';
  let access;
  async function gql(query, variables = {}) {
    access ??= await token('Shopify OAuth', admin + 'oauth/access_token', {
      grant_type: 'client_credentials',
      client_id: required('SHOPIFY_CLIENT_ID'),
      client_secret: required('SHOPIFY_CLIENT_SECRET'),
    });
    const { data, errors } = await request(
      'Shopify',
      admin + 'api/2026-10/graphql.json',
      {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': access,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      },
    );
    check(!errors?.length && data, 'Shopify query failed');
    return data;
  }
  async function mutate(key, signature, params, fields, variables) {
    const r = (
      await gql(
        'mutation(' +
          signature +
          '){' +
          key +
          '(' +
          params +
          '){' +
          fields +
          ' userErrors{field message}}}',
        variables,
      )
    )[key];
    check(r && !r.userErrors.length, 'Shopify rejected ' + key);
    return r;
  }
  async function pages(connection, fields, filter = null) {
    const out = [];
    let after = null;
    do {
      const data = await gql(
        'query($after:String,$filter:String){' +
          connection +
          '(first:100,after:$after,query:$filter){nodes{' +
          fields +
          '}pageInfo{hasNextPage endCursor}}}',
        { filter, after },
      );
      const page = data[connection];
      out.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return out;
      after = page.pageInfo.endCursor;
      check(after && out.length < 25000, 'pagination failed');
    } while (true);
  }
  async function customer(a) {
    const norm = (x) => (x || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const q =
      'first_name:' +
      JSON.stringify(a.firstName) +
      ' AND last_name:' +
      JSON.stringify(a.lastName);
    const { customers } = await gql(
      'query($q:String!){customers(first:50,query:$q){nodes{id firstName lastName addresses{address1 address2 zip city countryCodeV2}} pageInfo{hasNextPage}}}',
      { q },
    );
    const hits = customers.nodes.filter(
      (c) =>
        norm(c.firstName) === norm(a.firstName) &&
        norm(c.lastName) === norm(a.lastName) &&
        c.addresses.some(
          (b) =>
            b.countryCodeV2 === a.countryCode &&
            ['address1', 'address2', 'zip', 'city'].every(
              (k) => norm(b[k]) === norm(a[k]),
            ),
        ),
    );
    check(
      !customers.pageInfo.hasNextPage && hits.length <= 1,
      'ambiguous customer',
    );
    if (hits.length) return hits[0].id;
    const r = await mutate(
      'customerCreate',
      '$input:CustomerInput!',
      'input:$input',
      'customer{id}',
      {
        input: { firstName: a.firstName, lastName: a.lastName, addresses: [a] },
      },
    );
    return r.customer.id;
  }
  async function calculate(input, o) {
    const r = await mutate(
      'draftOrderCalculate',
      '$input:DraftOrderInput!',
      'input:$input',
      'calculatedDraftOrder{' + totalFields + '}',
      { input },
    );
    verify(r.calculatedDraftOrder, o);
  }
  async function create(input, o, record) {
    input.customerId = await customer(o.address);
    record('creating draft');
    const r = await mutate(
      'draftOrderCreate',
      '$input:DraftOrderInput!',
      'input:$input',
      'draftOrder{id ready ' + totalFields + '}',
      { input },
    );
    let d = r.draftOrder;
    record('checking draft', { draftId: d.id });
    for (let i = 0; !d.ready && i < 5; i++) {
      await sleep(1000);
      d = (
        await gql(
          'query($id:ID!){draftOrder(id:$id){id ready ' + totalFields + '}}',
          { id: d.id },
        )
      ).draftOrder;
    }
    check(d.ready, 'draft not ready');
    verify(d, o);
    record('completing draft');
    const done = await mutate(
      'draftOrderComplete',
      '$id:ID!',
      'id:$id',
      'draftOrder{order{id displayFinancialStatus ' + totalFields + '}}',
      { id: d.id },
    );
    let order = done.draftOrder.order;
    record('checking payment', { orderId: order.id });
    verify(order, o);
    if (order.displayFinancialStatus === 'PENDING') {
      order = (
        await mutate(
          'orderMarkAsPaid',
          '$input:OrderMarkAsPaidInput!',
          'input:$input',
          'order{id displayFinancialStatus}',
          { input: { id: order.id } },
        )
      ).order;
    }
    check(order?.displayFinancialStatus === 'PAID', 'payment not confirmed');
    record('paid');
  }
  const recent =
    "created_at:>='" + new Date(Date.now() - 60 * 86400000).toISOString() + "'";
  return {
    gql,
    create,
    calculate,
    variants: () =>
      pages(
        'productVariants',
        'id sku barcode inventoryQuantity inventoryItem{tracked} product{status}',
      ),
    async references() {
      const rows = await pages(
        'orders',
        'id note sourceIdentifier customAttributes{key value} ' + refField,
        recent,
      );
      return new Set(
        rows
          .flatMap((r) => [
            r.note,
            r.sourceIdentifier,
            r.metafield?.value,
            ...r.customAttributes.map((x) => x.value),
          ])
          .filter(Boolean)
          .map((x) => x.trim()),
      );
    },
    async shipments() {
      const rows = await pages(
        'orders',
        'id tags note cancelledAt displayFinancialStatus ' + refField,
        recent + ' tag:' + tag + ' -tag:' + name + '-verzonden',
      );
      return rows.filter(
        (r) =>
          !r.cancelledAt &&
          r.tags.includes(tag) &&
          !r.tags.includes(name + '-verzonden') &&
          r.displayFinancialStatus === 'PAID',
      );
    },
    async fulfillments(id) {
      const data = await gql(
        'query($id:ID!){order(id:$id){fulfillments(first:50){id createdAt status trackingInfo{company number} fulfillmentLineItems(first:100){pageInfo{hasNextPage} nodes{quantity lineItem{customAttributes{key value} variant{id}}}}}}}',
        { id },
      );
      return data.order.fulfillments.filter((f) => f.status === 'SUCCESS');
    },
    tagSent: (id) =>
      mutate(
        'tagsAdd',
        '$id:ID!,$tags:[String!]!',
        'id:$id,tags:$tags',
        'node{id}',
        { id, tags: [name + '-verzonden'] },
      ),
  };
}
module.exports = { draft, verify, connect };
