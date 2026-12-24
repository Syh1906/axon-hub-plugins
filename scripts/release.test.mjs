import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedPR, changedPlugins, checkRecovery, checkRemoval, prepareBatch, publishBatch } from './release.mjs'

const pr = {
  number: 12, title: '增加明细导出', merged: true, merged_at: '2026-01-01T00:00:00Z',
  base: { sha: 'base', ref: 'main', repo: { full_name: 'Syh1906/axon-hub-plugins' } },
  merge_commit_sha: 'merged', merged_by: { type: 'User' }, auto_merge: null,
}
const push = { before: 'base' }
const retry = { inputs: { plugin: 'demo', pr: '12' } }

function github(detail = pr, related = [pr]) {
  return path => {
    if (path === 'commits/merged/pulls') return related
    assert.equal(path, 'pulls/12')
    return detail
  }
}

function verify(event, head, manual, read, auto = false) {
  return approvedPR(event, head, manual, read, () => auto)
}

test('只选择标准插件，多个文件归并，文档、测试与编译期扩展不发布', () => {
  assert.deepEqual(changedPlugins([
    'README.md', 'plugins/.gitkeep', 'plugins/a/README.md', 'plugins/a/releases/1.0.0.md',
    'plugins/a/plugin.test.mjs', 'extensions/tidegate/adapter.go', 'registry.json',
    'plugins/c/manifest.json', 'plugins/c/plugin.js', 'plugins/b/ui/help.md', 'plugins/d/lib/calc.js',
  ]), ['b', 'c', 'd'])
  assert.throws(() => changedPlugins(['plugins/Bad_Name/manifest.json']), /目录名/)
})

test('只接受当前推送对应的人工合并记录，直接推送或关联到旧 PR 时停止', () => {
  assert.equal(verify(push, 'merged', false, github()), pr)
  assert.throws(() => verify(push, 'merged', false, github(pr, [])), /未找到/)
  assert.throws(() => verify(push, 'merged', false, github(pr, [{ ...pr, merge_commit_sha: 'old' }])), /未找到/)
  assert.throws(() => verify({ before: 'other' }, 'merged', false, github()), /范围/)
  assert.throws(() => verify(push, 'merged', false, github({ ...pr, merge_commit_sha: 'old' })), /手动合入/)
})

test('补发必须指定原 PR，两个发布入口都拒绝机器人、自动合并、其他仓库和未合并的 PR', () => {
  assert.equal(verify(retry, 'later', true, github()), pr)
  assert.throws(() => verify({ inputs: { plugin: 'demo' } }, 'later', true, github()), /编号/)
  assert.throws(() => verify({ inputs: { plugin: '../demo', pr: '12' } }, 'later', true, github()), /目录名/)
  for (const [event, manual] of [[push, false], [retry, true]]) {
    for (const patch of [
      { merged: false }, { merged_by: null }, { merged_by: { type: 'Bot' } }, { auto_merge: {} },
      { base: { ...pr.base, ref: 'dev' } }, { base: { ...pr.base, repo: { full_name: 'other/fork' } } },
    ]) {
      assert.throws(() => verify(event, 'merged', manual, github({ ...pr, ...patch })), /手动合入/)
    }
    assert.throws(() => verify(event, 'merged', manual, github(), true), /手动合入/)
  }
})

const empty = { schemaVersion: 1, plugins: [] }

function plugin(slug, version = '1.0.0', notes) {
  const manifest = {
    schemaVersion: 1, pluginApiVersion: 1, id: `syh1906.${slug}`, name: '示例插件',
    version, description: '核对费用', axonhubVersion: '^1.0.0', permissions: ['show_group_columns'],
  }
  return { slug, manifest, archive: Buffer.from(slug), notes }
}

test('首发和升级说明包含版本、权限、安装、摘要、来源和贡献记录，升级保留历史', () => {
  const first = prepareBatch(empty, [plugin('demo', '1.9.0')], pr)
  const [release] = first.releases
  assert.equal(release.title, '示例插件 v1.9.0')
  for (const value of ['首版功能', '核对费用', '^1.0.0', 'show_group_columns', '安装指南', 'demo-1.9.0.axplugin',
    first.index.plugins[0].versions[0].sha256, '/tree/merged/plugins/demo', '/pull/12/commits']) {
    assert.ok(release.body.includes(value), value)
  }
  const next = prepareBatch(first.index, [plugin('demo', '1.10.0', '新增导出列。')], pr)
  assert.match(next.releases[0].body, /本版更新[\s\S]*新增导出列。[\s\S]*升级前/)
  assert.deepEqual(next.index.plugins[0].versions[1], first.index.plugins[0].versions[0])
  const fallback = prepareBatch(first.index, [plugin('demo', '2.0.0')], pr)
  assert.match(fallback.releases[0].body, /增加明细导出/)
})

test('同版本、降级或任一无效插件都会阻止整批发布', () => {
  const { index } = prepareBatch(empty, [plugin('a', '1.10.0')], pr)
  assert.throws(() => prepareBatch(index, [plugin('a', '1.10.0')], pr), /已存在/)
  assert.throws(() => prepareBatch(index, [plugin('a', '1.9.9')], pr), /必须高于/)
  assert.throws(() => prepareBatch(index, [plugin('b'), plugin('c', 'bad')], pr), /正式版本/)
  assert.equal(index.plugins.length, 1)
})

test('所有附件核验成功后只提交一次索引，部分失败或下载不一致时不写索引', () => {
  const batch = prepareBatch(empty, [plugin('a'), plugin('b')], pr)
  const actions = []
  publishBatch(batch, release => {
    actions.push(release.tag)
    return Buffer.from(release.archive)
  }, index => actions.push(index.plugins.length))
  assert.deepEqual(actions, ['a-v1.0.0', 'b-v1.0.0', 2])
  let writes = 0
  const write = () => writes++
  assert.throws(() => publishBatch(batch, r => r === batch.releases[0] ? r.archive : Buffer.from('other'), write), /不一致/)
  assert.throws(() => publishBatch(batch, () => { throw new Error('上传失败') }, write), /上传失败/)
  publishBatch(prepareBatch(empty, [], pr), assert.fail, write)
  assert.equal(writes, 0)
})

test('保留下架入口，索引 PR 不得新增条目或改写现有版本', () => {
  const first = prepareBatch(empty, [plugin('a'), plugin('b')], pr).index
  const next = prepareBatch(first, [plugin('a', '1.0.1')], pr).index
  checkRemoval(next, first)
  checkRemoval(first, empty)
  assert.throws(() => checkRemoval(first, next), /只能下架/)
  assert.throws(() => checkRemoval(empty, first), /只能下架/)
  const changed = structuredClone(first)
  changed.plugins[0].versions[0].sha256 = 'a'.repeat(64)
  assert.throws(() => checkRemoval(first, changed), /只能下架/)
})

test('补发只允许从未上架的版本，拒绝恢复已下架的版本或重跑过期任务', () => {
  const { manifest } = plugin('demo')
  const other = prepareBatch(empty, [plugin('other'), plugin('demo', '0.9.0')], pr).index
  const published = prepareBatch(other, [plugin('demo')], pr).index
  const history = { removed: other, listed: published, earlier: other }
  function read(...args) {
    if (args[0] === 'rev-list') {
      assert.deepEqual(args.slice(1), ['--first-parent', 'merged..head', '--', 'registry.json'])
      return 'removed\nlisted\nearlier\n'
    }
    assert.equal(args[0], 'show')
    return JSON.stringify(history[args[1].split(':')[0]])
  }
  assert.throws(() => checkRecovery(manifest, 'merged', 'head', 'head', read), /曾经上架/)
  assert.throws(() => checkRecovery(manifest, 'merged', 'head', 'later', read), /最新/)
  checkRecovery({ ...manifest, version: '1.1.0' }, 'merged', 'head', 'head', read)
  checkRecovery(manifest, 'merged', 'head', 'head', () => '')
})
