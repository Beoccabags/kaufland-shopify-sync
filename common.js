'use strict';
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
class SyncError extends Error {}
function check(ok, reason) {
  if (!ok) throw new SyncError(reason);
}
const reason = (e) =>
  e instanceof SyncError ? e.message : 'unexpected error (' + e.name + ')';
const digest = (data) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
const required = (key) => {
  check(process.env[key]?.trim(), 'missing ' + key);
  return process.env[key].trim();
};
function number(key, fallback) {
  const n = Number(process.env[key] || fallback);
  check(Number.isSafeInteger(n) && n >= 0, 'invalid ' + key);
  return n;
}
async function request(service, url, options = {}) {
  const r = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  check(r.ok, service + ' HTTP ' + r.status);
  const body = await r.text();
  return body ? JSON.parse(body) : {};
}
async function token(label, url, fields) {
  const r = await request(label, url, {
    method: 'POST',
    body: new URLSearchParams(fields),
  });
  check(r.access_token, label + ' token missing');
  return r.access_token;
}
function cents(value) {
  check(/^\d+(\.\d{1,2})?$/.test(String(value)), 'invalid money');
  const n = Math.round(Number(value) * 100);
  check(Number.isSafeInteger(n), 'invalid amount');
  return n;
}
const gtin = (x) =>
  String(x || '')
    .trim()
    .replace(/^0(?=\d{13}$)/, '');
function match(variants, item) {
  const codes = new Set(
    (item.eans || []).map(gtin).filter((x) => /^\d{8,14}$/.test(x)),
  );
  const found = variants.filter(
    (v) => codes.has(gtin(v.barcode)) || (item.sku && v.sku === item.sku),
  );
  if (found.length !== 1 || found[0].product.status !== 'ACTIVE') return null;
  return found[0];
}
function validId(id) {
  check(
    typeof id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(id),
    'invalid reference',
  );
  return id;
}
module.exports = {
  check,
  reason,
  digest,
  required,
  number,
  sleep,
  request,
  token,
  cents,
  match,
  validId,
};
