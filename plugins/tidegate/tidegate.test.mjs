import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkRegistry, prepareRelease } from '../../scripts/registry.mjs'

const manifest = JSON.parse(readFileSync(new URL('manifest.json', import.meta.url)))
const capability = 'model_circuit_breaker_v2'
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
  assert.deepEqual(version.requires, { axonhubVersion: manifest.axonhubVersion, capabilities: [capability] })
  version.axonhubVersion = '^1.0.0'
  assert.throws(() => checkRegistry(index), /requires/)
  const requires = version.requires
  delete version.requires
  assert.throws(() => checkRegistry(index), /requires/)
  version.requires = requires
  delete version.axonhubVersion
  for (const invalid of [[], ['other'], ['show_group_list'], manifest.permissions, [capability, capability]]) {
    version.requires.capabilities = invalid
    assert.throws(() => checkRegistry(index), /requires/)
  }
})

test('潮闸与分组列表扩展可按任意顺序发布，保留旧版和各自的宿主要求', () => {
  const group = {
    ...manifest, id: 'syh1906.demo', permissions: ['write_group_settings'], version: '0.1.0',
  }
  const add = (index, slug, item) => JSON.parse(prepareRelease(index, slug, item, Buffer.from('example')).json)
  const first = add(empty, 'demo', group)
  const upgrade = { ...group, version: '0.2.0', permissions: [...group.permissions, 'show_group_list'] }
  for (const index of [
    add(add(first, 'demo', upgrade), 'tidegate', manifest),
    add(add(first, 'tidegate', manifest), 'demo', upgrade),
  ]) {
    const [reimbursement, tidegate] = index.plugins
    assert.deepEqual(reimbursement.versions[1], first.plugins[0].versions[0])
    assert.deepEqual(reimbursement.versions[0].requires.capabilities, ['show_group_list'])
    assert.deepEqual(tidegate.versions[0].requires.capabilities, [capability])
    assert.ok(!('axonhubVersion' in tidegate.versions[0]))
  }
  assert.throws(() => add(first, 'demo', { ...upgrade, permissions: manifest.permissions }), /熔断权限/)
  assert.throws(() => prepare({ permissions: [...manifest.permissions, 'show_group_list'] }), /熔断权限/)
})
