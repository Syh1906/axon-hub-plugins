import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRegistry, prepareRelease } from './registry.mjs'

const empty = { schemaVersion: 1, plugins: [] }
const example = {
  id: 'syh1906.demo', name: '示例', description: '用于校验发布流程',
  schemaVersion: 1, pluginApiVersion: 1, version: '1.0.0', axonhubVersion: '^1.0.0',
}
const bytes = Buffer.from('abc')

test('空目录可读取，首发条目使用原始字节的摘要和本仓库的版本地址', () => {
  checkRegistry(empty)
  const { json } = prepareRelease(empty, 'demo', example, bytes)
  const [plugin] = JSON.parse(json).plugins
  assert.equal(plugin.id, example.id)
  assert.deepEqual(plugin.versions, [{
    version: '1.0.0',
    url: 'https://github.com/Syh1906/axon-hub-plugins/releases/download/demo-v1.0.0/demo-1.0.0.axplugin',
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    axonhubVersion: '^1.0.0',
  }])
  assert.equal(empty.plugins.length, 0)
})

test('升级保留旧版，重复版本不能更换包', () => {
  const first = JSON.parse(prepareRelease(empty, 'demo', example, bytes).json)
  assert.throws(() => prepareRelease(first, 'demo', example, Buffer.from('changed')), /已存在/)
  const next = JSON.parse(prepareRelease(first, 'demo', { ...example, version: '1.1.0' }, bytes).json)
  assert.deepEqual(next.plugins[0].versions.map(v => v.version), ['1.1.0', '1.0.0'])
  assert.deepEqual(next.plugins[0].versions[1], first.plugins[0].versions[0])
})

test('分组列表版本仅声明嵌套的宿主要求，旧版仍可独立匹配', () => {
  const first = JSON.parse(prepareRelease(empty, 'demo', example, bytes).json)
  const manifest = { ...example, version: '1.1.0', permissions: ['write_group_settings', 'show_group_list'] }
  const next = JSON.parse(prepareRelease(first, 'demo', manifest, bytes).json)
  const [added, old] = next.plugins[0].versions
  assert.equal('axonhubVersion' in added, false)
  assert.deepEqual(added.requires, { axonhubVersion: '^1.0.0', capabilities: ['show_group_list'] })
  assert.deepEqual(old, first.plugins[0].versions[0])
  added.axonhubVersion = '^1.0.0'
  assert.throws(() => checkRegistry(next), /requires/)
  delete added.axonhubVersion
  for (const capabilities of [[], ['unknown'], ['show_group_list', 'unknown'], ['apply_model_circuit_breaker'], ['model_circuit_breaker_v2']]) {
    added.requires.capabilities = capabilities
    assert.throws(() => checkRegistry(next), /requires/)
  }
})

test('拒绝跨仓库地址、非法摘要、重复标识和目录不匹配', () => {
  const first = JSON.parse(prepareRelease(empty, 'demo', example, bytes).json)
  const [plugin] = first.plugins
  assert.throws(() => checkRegistry({ ...first, plugins: [plugin, plugin] }), /重复/)
  assert.throws(() => prepareRelease(empty, 'other', example, bytes), /插件标识/)
  assert.throws(() => prepareRelease(empty, '../demo', example, bytes), /目录名/)
  assert.throws(() => prepareRelease(empty, 'demo', { ...example, version: '01.0.0' }, bytes), /正式版本/)
  assert.throws(() => prepareRelease(empty, 'demo', example, Buffer.alloc(0)), /插件包/)
  const version = plugin.versions[0]
  version.sha256 = 'bad'
  assert.throws(() => checkRegistry(first), /SHA-256/)
  version.url = 'https://example.org/demo.axplugin'
  assert.throws(() => checkRegistry(first), /下载地址/)
})
