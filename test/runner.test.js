'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Exercise separate scheduler invocations, including a lost reply after a write.
// Only in-memory API doubles are used; no credentials or network are needed.
test('restart after import, tracking and remote confirmation', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = path.join(dir, 'mock.cjs');
  fs.writeFileSync(
    mock,
    `
 const fs=require('node:fs')
 const record=x=>fs.appendFileSync(process.env.STATE_DIR+'/writes',x+'\\n')
 const shop=require(process.cwd()+'/shopify')
 const market=require(process.cwd()+'/market')
 const sent=process.env.STEP==='confirmed'
 const item={ref:'10',eans:['1234567890123'],amount:1299,shipping:0,quantity:1,shipped:sent?1:0}
 const order={id:'X1',currency:'EUR',total:1299,items:[item],address:{firstName:'A',lastName:'B',address1:'Street 1',zip:'1234',city:'Town',countryCode:'NL'}}
 market.connect=()=>({
 open:async()=>sent?[]:['X1'],catalog:async()=>[{key:'A',market:'nl',stock:4,eans:item.eans}],
 get:async()=>order,send:async()=>record('send')
 })
 shop.connect=()=>({
 variants:async()=>[{id:'v',barcode:item.eans[0],product:{status:'ACTIVE'},inventoryItem:{tracked:true},inventoryQuantity:4}],
 references:async()=>new Set(),calculate:async()=>{},
 create:async(input,o,journal)=>{
 record('create')
 if(process.env.STEP==='timeout')throw Error('timeout')
 journal('paid',{orderId:'shop'})
 },
 shipments:async()=>process.argv.includes('--dry-run')||process.env.STEP==='timeout'?[]:[{id:'shop',note:'X1'}],
 fulfillments:async()=>[{id:'f',createdAt:'2026-01-01T10:00:00Z',trackingInfo:[{company:'PostNL',number:'example'}],fulfillmentLineItems:{pageInfo:{hasNextPage:false},nodes:[{lineItem:{variant:{id:'v'},customAttributes:[{key:'_marketplace_line',value:'10'}]},quantity:1}]}}],
 tagSent:async()=>record('tag')
 })
 `,
  );
  const round = (step, args = []) =>
    spawnSync(
      process.execPath,
      ['--require', mock, 'index.js', 'all', ...args],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { STATE_DIR: dir, LIVE: 'true', MARKETS: 'nl', STEP: step },
        encoding: 'utf8',
      },
    );
  const writes = path.join(dir, 'writes');
  assert.equal(round('new', ['--dry-run']).status, 0);
  assert.equal(fs.existsSync(writes), false);
  assert.equal(round('new').status, 0);
  assert.equal(round('confirmed').status, 0);
  assert.equal(fs.readFileSync(writes, 'utf8'), 'create\nsend\ntag\n');
  fs.unlinkSync(path.join(dir, 'state.json'));
  assert.equal(round('timeout').status, 1);
  assert.equal(round('timeout').status, 1);
  assert.equal(fs.readFileSync(writes, 'utf8'), 'create\nsend\ntag\ncreate\n');
});
