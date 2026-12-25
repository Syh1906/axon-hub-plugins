import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkRegistry, prepareRelease } from '../../scripts/registry.mjs'

const manifest = JSON.parse(readFileSync(new URL('manifest.json', import.meta.url)))
const empty = { schemaVersion: 1, plugins: [] }
const prepare = (changes = {}) => JSON.parse(
  prepareRelease(empty, 'tidegate', { ...manifest, ...changes }, Buffer.from('example')).json
)

test('潮闸默认不带模型规则，只申请模型熔断权限', () => {
  const { properties, required } = manifest.configSchema
  assert.deepEqual(manifest.permissions, ['apply_model_circuit_breaker'])
  assert.equal(properties.routes.default, undefined)
  assert.ok(required.includes('routes'))
  assert.deepEqual(['windowSeconds', 'threshold', 'cooldownMinutes'].map(key => properties[key].default), [60, 3, 75])
  for (const key of ['network', 'hooks', 'events', 'ui']) assert.equal(manifest[key], undefined)
  assert.throws(() => prepare({ permissions: [] }), /熔断权限/)
  assert.throws(() => prepare({ permissions: [...manifest.permissions, 'read_api_keys'] }), /熔断权限/)
})

test('旧宿主跳过潮闸，拒绝缺失、重复或未知的能力要求', () => {
  const index = prepare()
  const [version] = index.plugins[0].versions
  assert.ok(!('axonhubVersion' in version))
  assert.deepEqual(version.requires, { axonhubVersion: manifest.axonhubVersion, capabilities: manifest.permissions })
  version.axonhubVersion = '^1.0.0'
  assert.throws(() => checkRegistry(index), /requires/)
  delete version.axonhubVersion
  for (const invalid of [[], ['other'], [...manifest.permissions, ...manifest.permissions]]) {
    version.requires.capabilities = invalid
    assert.throws(() => checkRegistry(index), /requires/)
  }
})
