import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { checkRegistry, checkSlug, checkUpgrade, packageInfo, prepareRelease } from './registry.mjs'

const repository = 'Syh1906/axon-hub-plugins'
const web = `https://github.com/${repository}`
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
const api = path => JSON.parse(gh('api', `repos/${repository}/${path}`))

function autoMergeAllowed() {
  const query = 'query { repository(owner:"Syh1906",name:"axon-hub-plugins") { autoMergeAllowed } }'
  return JSON.parse(gh('api', 'graphql', '-f', `query=${query}`)).data.repository.autoMergeAllowed
}

export function changedPlugins(paths) {
  const slugs = new Set()
  for (const path of paths) {
    const [root, slug, ...rest] = path.split('/')
    if (root !== 'plugins' || !rest.length) continue
    if (rest[0] !== 'ui' && /\.(md|test\.mjs)$/i.test(path)) continue
    checkSlug(slug)
    slugs.add(slug)
  }
  return [...slugs].sort()
}

export function checkRemoval(previous, next) {
  checkRegistry(next)
  for (const entry of next.plugins) {
    const old = previous.plugins.find(plugin => plugin.id === entry.id)
    const kept = new Set(entry.versions.map(v => v.version))
    if (!old || !isDeepStrictEqual(entry, { ...old, versions: old.versions.filter(v => kept.has(v.version)) })) {
      throw new Error('索引 PR 只能下架版本。新增或更新插件请提交源码。')
    }
  }
}

function changes(base, head) {
  return git('diff', '--no-renames', '--name-only', '-z', base, head, '--', 'plugins', 'registry.json', 'scripts/registry.mjs', 'scripts/release.mjs', '.github/workflows/market.yml').split('\0')
}

function requireMerge(pr, sha, autoMergeEnabled) {
  if (pr.base.repo.full_name !== repository || pr.base.ref !== 'main' || !pr.merged ||
      pr.merge_commit_sha !== sha || pr.merged_by?.type !== 'User' || pr.auto_merge || autoMergeEnabled !== false) {
    throw new Error('仅允许在仓库关闭自动合并时发布由维护者手动合入 main 的 PR。')
  }
}

export function approvedPR(event, head, manual, read = api, auto = autoMergeAllowed) {
  let number
  if (manual) {
    checkSlug(event.inputs.plugin)
    number = event.inputs.pr
    if (!/^[1-9]\d*$/.test(number)) throw new Error('补发需要填写原合并请求编号。')
  } else {
    const prs = read(`commits/${head}/pulls`)
    number = prs.find(pr => pr.merge_commit_sha === head && pr.base.ref === 'main' && pr.merged_at)?.number
    if (!number) throw new Error('未找到与本次推送对应的已合并 PR，停止发布。')
  }
  const pr = read(`pulls/${number}`)
  const sha = manual ? pr.merge_commit_sha : head
  requireMerge(pr, sha, auto())
  if (!manual && event.before !== pr.base.sha) throw new Error('推送范围与 PR 不一致，停止发布。')
  return pr
}

function releasePlugins(pr, head, slug) {
  const sha = pr.merge_commit_sha
  const paths = changes(pr.base.sha, sha)
  if (paths.includes('registry.json')) throw new Error('不能从修改了市场索引的 PR 发布插件。')
  const slugs = changedPlugins(paths)
  if (slug === undefined) return slugs

  git('merge-base', '--is-ancestor', sha, head)
  if (!slugs.includes(slug) || git('diff', '--name-only', sha, head, '--', `plugins/${slug}`)) {
    throw new Error('该 PR 未更新此插件，或插件目录已变化。请核对原 PR 和当前源码。')
  }
  return [slug]
}

export function checkRecovery({ id, version }, merged, head, main, read = git) {
  if (head !== main) throw new Error('main 已更新，请从最新提交重新发起补发。')
  // 下架只改索引，插件目录、标签和附件可能都与第一次发布时相同。
  const commits = read('rev-list', '--first-parent', `${merged}..${head}`, '--', 'registry.json')
  for (const commit of commits.split('\n').filter(Boolean)) {
    const index = JSON.parse(read('show', `${commit}:registry.json`))
    const plugin = index.plugins.find(entry => entry.id === id)
    if (plugin?.versions.some(v => v.version === version)) {
      throw new Error(`${id} ${version} 曾经上架，不能补发。请通过新 PR 发布修复版本。`)
    }
  }
}

function describeRelease(slug, manifest, sha256, pr, update, notes) {
  const { name, version, description, axonhubVersion, permissions = [] } = manifest
  const source = `${web}/tree/${pr.merge_commit_sha}/plugins/${slug}`
  const request = `[PR #${pr.number}](${web}/pull/${pr.number})`
  const asset = `${slug}-${version}.axplugin`
  const title = `${name} v${version}`
  const lines = [
    update ? '## 本版更新' : '## 首版功能', '',
    notes || (update ? `${pr.title}。具体变更见${request}。` : description), '',
  ]
  if (update) lines.push('## 升级前', '', `请备份插件数据，并核对[插件说明](${source})中的配置与权限变化。`, '')
  lines.push(
    '## 兼容性与权限', '',
    `AxonHub 版本范围为 \`${axonhubVersion}\`。所需宿主扩展见[插件说明](${source})。`, '',
    permissions.length ? `申请的权限为 ${permissions.map(p => `\`${p}\``).join('、')}。` : '插件未申请额外权限。', '',
    '## 安装与校验', '',
    `在「插件 → 插件市场」搜索「${name}」。手动安装时，请下载 \`${asset}\` 并按[安装指南](${web}/blob/${pr.merge_commit_sha}/docs/manuals/install.md)核对文件后上传。`, '',
    `SHA-256 \`${sha256}\``, '',
    `[插件说明与源码](${source}) · ${request} · [贡献记录](${web}/pull/${pr.number}/commits)`,
  )
  return { title, body: lines.join('\n'), asset }
}

function pack(slug, base) {
  checkSlug(slug)
  const dir = resolve('plugins', slug)
  const file = `plugins/${slug}/manifest.json`
  if (realpathSync(file) !== resolve(file)) throw new Error(`${file} 不能通过链接指向其他路径。`)
  const manifest = JSON.parse(readFileSync(file))
  const { version } = manifest
  packageInfo(slug, version)
  if (base && git('ls-tree', base, '--', file)) {
    const previous = JSON.parse(git('show', `${base}:${file}`))
    checkUpgrade(slug, previous.version, version)
  }
  const path = join(process.env.RUNNER_TEMP, `${slug}-${version}.axplugin`)
  execFileSync('go', ['run', '-C', '.host/cmd/pack-plugin', '.', dir, '-o', path], { stdio: 'inherit' })
  const notesFile = join(dir, 'releases', `${version}.md`)
  const notes = existsSync(notesFile) ? git('show', `HEAD:plugins/${slug}/releases/${version}.md`).trim() : ''
  return { slug, manifest, path, notes, archive: readFileSync(path) }
}

export function prepareBatch(index, packages, pr) {
  checkRegistry(index)
  const releases = []
  for (const { slug, manifest, archive, notes, path } of packages) {
    const update = index.plugins.some(plugin => plugin.id === manifest.id)
    const { json, sha256, tag } = prepareRelease(index, slug, manifest, archive)
    const details = describeRelease(slug, manifest, sha256, pr, update, notes)
    releases.push({ ...details, path, archive, tag, sha256 })
    index = JSON.parse(json)
  }
  return { releases, index }
}

function tagCommit(tag) {
  const ref = `tags/${tag}`
  return api(`git/matching-refs/${ref}`).find(item => item.ref === `refs/${ref}`)?.object.sha
}

function upload(release, sha, recovery) {
  const { asset, path, tag, title, body } = release
  const existing = tagCommit(tag)
  if (existing) {
    if (!recovery || existing !== sha) throw new Error(`标签 ${tag} 已存在，请核对原 PR 和附件。`)
  } else {
    execFileSync('gh', ['release', 'create', tag, path, '--repo', repository, '--target', sha,
      '--title', title, '--latest=false', '--notes-file', '-'], { input: body })
    if (tagCommit(tag) !== sha) throw new Error(`标签 ${tag} 未指向原 PR 的合并提交。`)
  }
  const published = api(`releases/tags/${tag}`)
  if (published.draft || published.prerelease || !published.assets.some(a => a.name === asset)) {
    throw new Error(`${tag} 缺少正式发布的 ${asset}。`)
  }
  return execFileSync('gh', ['release', 'download', tag, '--repo', repository, '--pattern', asset,
    '--output', '-'], { maxBuffer: 6 * 1024 * 1024 })
}

export function publishBatch(batch, uploadAndDownload, writeIndex) {
  for (const release of batch.releases) {
    if (!release.archive.equals(uploadAndDownload(release))) {
      throw new Error(`${release.asset} 下载内容与打包结果不一致，停止上架。`)
    }
  }
  if (batch.releases.length) writeIndex(batch.index)
}

function publish(event, head, manual) {
  if (git('rev-parse', 'HEAD').trim() !== head) throw new Error('检出的源码与触发发布的提交不一致。')
  const pr = approvedPR(event, head, manual)
  const slugs = releasePlugins(pr, head, manual ? event.inputs.plugin : undefined)
  const packages = slugs.map(slug => pack(slug, pr.base.sha))
  // 排队期间其他插件可能已上架。用同一次读取的内容和文件 SHA 提交，避免覆盖并发修改。
  const file = api('contents/registry.json?ref=main')
  const index = JSON.parse(Buffer.from(file.content, 'base64'))
  const batch = prepareBatch(index, packages, pr)
  if (manual) checkRecovery(packages[0].manifest, pr.merge_commit_sha, head, api('git/ref/heads/main').object.sha)
  publishBatch(batch, release => upload(release, pr.merge_commit_sha, manual), next => {
    const message = `chore: 发布插件 ${batch.releases.map(r => r.tag).join('、')}（#${pr.number}）`
    const content = Buffer.from(JSON.stringify(next, null, 2) + '\n').toString('base64')
    execFileSync('gh', ['api', '--method', 'PUT', `repos/${repository}/contents/registry.json`, '--input', '-'],
      { input: JSON.stringify({ branch: 'main', message, sha: file.sha, content }) })
  })
}

function run(command) {
  const { GITHUB_EVENT_PATH, GITHUB_EVENT_NAME: trigger, GITHUB_SHA: head, GITHUB_REF, GITHUB_REPOSITORY } = process.env
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH))
  const manual = trigger === 'workflow_dispatch'
  if (command === 'publish') {
    if (GITHUB_REPOSITORY !== repository || GITHUB_REF !== 'refs/heads/main' ||
        !(trigger === 'push' || (manual && event.inputs.publish === 'true'))) {
      throw new Error('此事件不能发布插件。')
    }
    publish(event, head, manual)
    return
  }
  const base = trigger === 'pull_request' ? event.pull_request.base.sha : event.before
  const paths = manual ? [] : changes(base, head)
  if (manual) checkSlug(event.inputs.plugin)
  const slugs = manual ? [event.inputs.plugin] : changedPlugins(paths)
  const index = JSON.parse(readFileSync('registry.json'))
  if (trigger === 'pull_request' && paths.includes('registry.json')) {
    if (slugs.length) throw new Error('下架版本请单独提交 PR。')
    checkRemoval(JSON.parse(git('show', `${base}:registry.json`)), index)
  }
  // 修改发布工具时，用现有插件验证打包入口。该检查只在只读的 PR 任务中运行。
  const smoke = trigger === 'pull_request' && !slugs.length &&
    paths.some(path => path.startsWith('scripts/') || path === '.github/workflows/market.yml')
  if (smoke && index.plugins.length) slugs.push(index.plugins[0].id.slice('syh1906.'.length))
  if (command === 'plan') {
    appendFileSync(process.env.GITHUB_OUTPUT, `changed=${slugs.length > 0}\n`)
    console.log(slugs.length ? `待打包插件：${slugs.join('、')}` : '没有需要打包的插件。')
    return
  }
  if (command !== 'preview') throw new Error('请选择 plan、preview 或 publish。')
  const packages = slugs.map(slug => pack(slug, smoke ? undefined : base))
  const candidate = manual || smoke ? { schemaVersion: 1, plugins: [] } : index
  const { releases } = prepareBatch(candidate, packages, event.pull_request ?? {})
  for (const { asset, sha256 } of releases) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${smoke ? '打包器验证用 ' : ''}\`${asset}\` SHA-256 \`${sha256}\`\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run(process.argv[2])
