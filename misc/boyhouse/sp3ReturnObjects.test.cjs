const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const asset = path.resolve(__dirname, '../../skyrim-platform/src/platform_se/skyrim_platform/assets/sp3.js');
const initialize = vm.compileFunction('return (' + fs.readFileSync(asset, 'utf8').trim().replace(/;$/, '') + ')(api, {});',
  ['require', 'api'], { filename: asset });

function fixture() {
  let result;
  const classes = ['Form', 'ColorForm', 'Faction', 'Actor'];
  const api = {
    _sp3ListClasses: () => classes,
    _sp3GetBaseClass: name => name === 'Form' ? '' : 'Form',
    _sp3ListMethods: name => name === 'ColorForm' ? ['GetColor'] : name === 'Form' ? ['GetFormID'] : [],
    _sp3ListStaticFunctions: name => name === 'Actor' ? ['Query'] : [],
    _sp3GetFunctionImplementation: (_sp, _name, fn) => fn.toLowerCase() === 'query' ? () => result :
      function() { return this._skyrimPlatform_indexInPool; },
    _sp3RegisterWrapObjectFunction() {},
  };
  // The shipped bridge imports node:process using the embedding's require.
  const sp = initialize(require, api);
  return { sp, query(value) { result = value; return sp.Actor.query(); } };
}

test('SP3 resolves scalar Papyrus return names with native VM capitalization', () => {
  const f = fixture(), color = f.query({ _sp3ObjectType: 'colorform', _skyrimPlatform_indexInPool: 42 });
  assert.ok(color instanceof f.sp.ColorForm);
  assert.equal(color.getColor(), 42); assert.equal(color.getFormID(), 42);
  assert.throws(() => f.query({ _sp3ObjectType: 'UnknownForm' }), /UnknownForm/);
});

test('SP3 preserves synchronous and latent arrays, including null elements and pooled form identity', async () => {
  const f = fixture(), data = [{ _sp3ObjectType: 'FACTION', _skyrimPlatform_indexInPool: 1 }, null];
  for (const result of [f.query(data), await f.query(Promise.resolve(data))]) {
    assert.ok(Array.isArray(result)); assert.equal(result[0].getFormID(), 1);
    assert.ok(result[0] instanceof f.sp.Faction); assert.equal(result[1], null);
  }
  assert.deepEqual(f.query([10, 20]), [10, 20]); assert.deepEqual(f.query([]), []);
  assert.equal(f.query(null), null);
  const server = Object.assign([{ desc: '1:Skyrim.esm', type: 'espm' }], { _sp3ObjectType: 'faction[]' });
  assert.ok(f.query(server)[0] instanceof f.sp.Faction);
  assert.equal(f.query(server)[0].desc, '1:Skyrim.esm');
});
