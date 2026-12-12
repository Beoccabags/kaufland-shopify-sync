'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  check,
  required,
  number,
  digest,
  reason,
  validId,
} = require('./common');
const shopify = require('./shopify'),
  market = require('./market');
const { packages } = require('./tracking');
const { plan, batch } = require('./stock');
const dir = path.resolve(process.env.STATE_DIR || '.state');
function save(file, data) {
  const tmp = path.join(dir, file + '.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flush: true });
  fs.renameSync(tmp, path.join(dir, file));
}
function lock() {
  const file = path.join(dir, 'run.lock');
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(fs.readFileSync(file, 'utf8'));
    check(pid > 0, 'invalid lock');
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') {
        fs.unlinkSync(file);
        return lock();
      }
      throw err;
    }
    check(false, 'sync already running');
  }
  process.on('exit', () => fs.rmSync(file, { force: true }));
}
async function run() {
  const task = process.argv[2] || 'all';
  check(['orders', 'tracking', 'stock', 'all'].includes(task), 'invalid task');
  const live =
    process.env.LIVE === 'true' && !process.argv.includes('--dry-run');
  const markets = required('MARKETS').split(',').map(validId);
  const api = market.connect(markets),
    shop = shopify.connect();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  lock();
  const file = path.join(dir, 'state.json');
  const state = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { orders: {}, sent: {} };
  const persist = () => {
    if (live) save('state.json', state);
  };
  const stats = {
    time: new Date().toISOString(),
    task,
    live,
    created: 0,
    shipments: 0,
    updates: 0,
    errors: 0,
  };
  const error = (part, e) => {
    stats.errors++;
    console.error(stats.time, part, reason(e));
  };
  let catalog = state.catalog || [],
    loaded = false;
  const load = async () => {
    if (!loaded) {
      catalog = await api.catalog();
      check(catalog.length, 'empty catalog');
      loaded = true;
    }
    return catalog;
  };
  const variants = await shop.variants();
  let open = [],
    references;
  let safe = true;
  if (task !== 'tracking') {
    try {
      open = await api.open();
      stats.open = open.length;
      for (const id of open) {
        try {
          validId(id);
          const prev = state.orders['id:' + id];
          if (prev) {
            check(prev.stage === 'paid', 'unresolved order in journal');
            continue;
          }
          if (task === 'stock') {
            safe = false;
            continue;
          }
          references ??= await shop.references();
          if (references.has(id)) {
            safe = false;
            stats.existing = (stats.existing || 0) + 1;
            continue;
          }
          if (!catalog.length || market.name === 'Amazon') await load();
          const o = await api.get(id, catalog);
          const input = shopify.draft(o, variants);
          await shop.calculate(input, o);
          if (!live) continue;
          const fresh = await api.get(id, catalog);
          check(
            digest(input) === digest(shopify.draft(fresh, variants)),
            'order changed',
          );
          const record = (stage, fields = {}) => {
            const key = 'id:' + id;
            state.orders[key] = { ...state.orders[key], stage, ...fields };
            persist();
          };
          record('creating customer');
          await shop.create(input, o, record);
          stats.created++;
        } catch (e) {
          safe = false;
          error('order ' + id, e);
        }
      }
    } catch (e) {
      safe = false;
      error('orders', e);
    }
  }
  if (task === 'all' || task === 'tracking') {
    try {
      const rows = await shop.shipments();
      stats.trackingOrders = rows.length;
      for (const row of rows) {
        try {
          const id = validId(row.metafield?.value || row.note);
          check(
            row.note === id &&
              state.orders['id:' + id]?.orderId === row.id &&
              state.orders['id:' + id].stage === 'paid',
            'check order link',
          );
          const fulfilled = await shop.fulfillments(row.id);
          if (!fulfilled.length) continue;
          if (!catalog.length) await load();
          const o = await api.get(id, catalog);
          if (o.items.every((i) => i.shipped === i.quantity && !i.blocked)) {
            if (live) await shop.tagSent(row.id);
            continue;
          }
          for (const p of packages(o, fulfilled, variants)) {
            const key = digest([id, p.id]);
            check(!state.sent[key], 'shipment awaiting remote confirmation');
            if (!live) continue;
            state.sent[key] = 'pending';
            persist();
            await api.send(o, p);
            state.sent[key] = 'submitted';
            persist();
            stats.shipments++;
          }
        } catch (e) {
          error('tracking ' + row.id.split('/').pop(), e);
        }
      }
    } catch (e) {
      error('tracking', e);
    }
  }
  if (['stock', 'all'].includes(task)) {
    try {
      const current = stats.created ? await shop.variants() : variants;
      const config = {
        max: number('STOCK_MAX', 999),
        buffer: number('STOCK_BUFFER', 0),
      };
      const signature = digest([
        current,
        config,
        markets,
        process.env.SKIP_SKUS,
        process.env.SKU_MAP,
      ]);
      const now = new Date(),
        day = now.toLocaleDateString('sv-SE');
      const daily = now.getHours() >= 6 && state.day !== day;
      if (
        !live ||
        task === 'stock' ||
        daily ||
        signature !== state.signature ||
        state.verify
      ) {
        await load();
        const p = plan(catalog, current, config);
        stats.offers = catalog.length;
        stats.skipped = p.skipped.length;
        stats.differences = p.changes.length;
        save('review.json', {
          hash: p.hash,
          skipped: p.skipped,
          changes: p.review,
        });
        if (live) {
          // Never send the same change again while a marketplace is still processing it.
          const previous = state.pending?.rows || {};
          const pending = {},
            todo = [];
          for (const change of p.changes) {
            const { row, desired, variant } = change;
            const key = digest([
              row.market,
              row.key,
              variant,
              row.stock,
              desired,
            ]);
            const at =
              previous[key] ||
              (state.pending?.hash === p.hash ? state.pending.at : 0);
            if (at) pending[key] = at;
            else todo.push({ ...change, key });
          }
          stats.awaiting = Object.keys(pending).length;
          if (todo.length) {
            if (p.guarded)
              check(
                p.hash === process.env.REVIEW_HASH,
                'large change: review.json requires exact REVIEW_HASH',
              );
            check(safe && stats.errors === 0, 'stock held after order issue');
            const again = await api.open();
            check(
              !api.hold || todo.every((c) => c.desired < c.row.stock),
              'pending order: stock increase blocked',
            );
            check(
              again.every((id) => state.orders['id:' + id]?.stage === 'paid'),
              'new or unresolved order',
            );
            check(
              digest(await shop.variants()) === digest(current),
              'inventory changed during comparison',
            );
            for (const { row, desired } of batch(
              todo,
              market.name === 'Amazon',
            )) {
              await api.stock(row, desired);
              stats.updates++;
              for (const c of todo) {
                if (
                  c.row.key === row.key &&
                  c.row.stock === row.stock &&
                  c.desired === desired
                )
                  pending[c.key] = Date.now();
              }
              state.pending = { rows: pending };
              state.verify = true;
              persist();
            }
          }
          state.catalog = catalog;
          state.signature = signature;
          state.verify = p.changes.length > 0;
          state.pending = state.verify ? { rows: pending } : null;
          if (daily) state.day = day;
          persist();
          check(
            Object.values(pending).every((at) => Date.now() - at < 1800000),
            'marketplace did not confirm stock within 30 minutes',
          );
        } else stats.planned = p.changes.length;
      }
    } catch (e) {
      error('stock', e);
    }
  }
  console.log(JSON.stringify(stats));
  if (stats.errors) process.exitCode = 1;
}
run().catch((e) => {
  console.error(new Date().toISOString(), reason(e));
  process.exitCode = 1;
});
