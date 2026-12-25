import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const releases = 'https://github.com/Syh1906/axon-hub-plugins/releases/download'
const groupList = 'show_group_list'
const circuitGrant = 'apply_model_circuit_breaker'
// fork.55 和 fork.56 已有熔断权限，但缺少重试修复。
const tidegateCapability = 'model_circuit_breaker_v2'
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function required(value, label) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error(`请检查 ${label}，需要非空字符串且两端不能有空白。`)
  }
}

export function checkSlug(slug) {
  if (typeof slug !== 'string' || !slugPattern.test(slug) || slug.length > 56) {
    throw new Error('目录名应由小写字母、数字和单连字符组成，长度最多 56 个字符。')
  }
}

export function packageInfo(slug, version) {
  if (typeof version !== 'string' || !versionPattern.test(version) || version.length > 128) {
    throw new Error(`${slug} 的正式版本应采用主版本.次版本.修订号，例如 1.0.0。`)
  }
  const tag = `${slug}-v${version}`
  return { tag, url: `${releases}/${tag}/${slug}-${version}.axplugin` }
}

export function checkRegistry(index) {
  if (index?.schemaVersion !== 1 || !Array.isArray(index.plugins)) {
    throw new Error('索引需要 schemaVersion 1 和 plugins 数组。')
  }
  const ids = new Set()
  for (const plugin of index.plugins) {
    const { id, name, description, versions } = plugin
    required(id, 'id')
    const slug = id.slice('syh1906.'.length)
    checkSlug(slug)
    if (id !== `syh1906.${slug}` || ids.has(id)) throw new Error(`插件标识不属于本市场或已重复：${id}`)
    ids.add(id)
    required(name, `${id}.name`)
    required(description, `${id}.description`)
    if (!Array.isArray(versions) || !versions.length) throw new Error(`${id} 缺少发布版本。`)
    const seen = new Set()
    for (const { version, url, sha256, axonhubVersion, requires } of versions) {
      const expected = packageInfo(slug, version)
      if (seen.has(version)) throw new Error(`${id} 的版本 ${version} 已存在。`)
      seen.add(version)
      if (slug !== 'tidegate' && requires === undefined) {
        required(axonhubVersion, `${id}.axonhubVersion`)
      } else {
        const expectedCapability = slug === 'tidegate' ? tidegateCapability : groupList
        const capabilities = requires?.capabilities
        if (axonhubVersion !== undefined || !Array.isArray(capabilities) ||
            capabilities.length !== 1 || capabilities[0] !== expectedCapability) {
          throw new Error(`${id} 的 requires 必须单独声明 ${expectedCapability}。`)
        }
        required(requires.axonhubVersion, `${id}.requires.axonhubVersion`)
      }
      if (url !== expected.url) throw new Error(`${id} 的下载地址应为 ${expected.url}`)
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error(`${id} 的 ${version} 缺少有效的 SHA-256。`)
      }
    }
  }
}

export function checkUpgrade(slug, previous, version) {
  packageInfo(slug, version)
  packageInfo(slug, previous)
  const before = previous.split('.').map(BigInt)
  const after = version.split('.').map(BigInt)
  const i = after.findIndex((part, i) => part !== before[i])
  if (i < 0) throw new Error(`${slug} 的版本 ${version} 已存在，请提高 manifest.json 中的版本号。`)
  if (after[i] < before[i]) throw new Error(`${slug} 的版本号必须高于 ${previous}。`)
}

export function prepareRelease(index, slug, manifest, archive) {
  checkSlug(slug)
  const { id, name, description, version, axonhubVersion } = manifest
  if (id !== `syh1906.${slug}` || manifest.schemaVersion !== 1 || manifest.pluginApiVersion !== 1) {
    throw new Error('请核对目录名、插件标识、schemaVersion 和 pluginApiVersion。')
  }
  if (!archive.length || archive.length > 5 * 1024 * 1024) throw new Error('插件包不能为空或超过 5 MiB。')
  const { tag, url } = packageInfo(slug, version)
  const sha256 = createHash('sha256').update(archive).digest('hex')
  const prior = index.plugins.find(plugin => plugin.id === id)
  for (const old of prior?.versions ?? []) checkUpgrade(slug, old.version, version)
  const permissions = manifest.permissions ?? []
  if (!Array.isArray(permissions)) throw new Error(`${id} 的 permissions 必须为数组。`)
  if (slug === 'tidegate' ? permissions.length !== 1 || permissions[0] !== circuitGrant : permissions.includes(circuitGrant)) {
    throw new Error('模型熔断权限仅供潮闸单独申请。')
  }
  // 旧宿主只读取顶层版本范围，省略它可以让旧宿主继续选择上一个兼容版本。
  const capability = slug === 'tidegate' ? tidegateCapability : permissions.find(value => value === groupList)
  const requirement = capability
    ? { requires: { axonhubVersion, capabilities: [capability] } }
    : { axonhubVersion }
  const entry = { id, name, description, versions: [{ version, url, sha256, ...requirement }, ...(prior?.versions ?? [])] }
  const plugins = prior ? index.plugins.map(plugin => plugin === prior ? entry : plugin) : [...index.plugins, entry]
  const next = { ...index, plugins }
  checkRegistry(next)
  const json = JSON.stringify(next, null, 2) + '\n'
  if (Buffer.byteLength(json) > 1024 * 1024) throw new Error('发布后的索引超过 1 MiB。')
  return { tag, url, sha256, json }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [slug, file] = process.argv.slice(2)
  const raw = readFileSync(new URL('../registry.json', import.meta.url))
  if (raw.length > 1024 * 1024) throw new Error('索引超过 1 MiB。')
  const index = JSON.parse(raw)
  checkRegistry(index)
  if (slug === undefined) {
    console.log(`索引检查通过，共 ${index.plugins.length} 个插件。`)
  } else {
    checkSlug(slug)
    const manifest = JSON.parse(readFileSync(new URL(`../plugins/${slug}/manifest.json`, import.meta.url)))
    const { json } = prepareRelease(index, slug, manifest, readFileSync(file))
    process.stdout.write(json)
  }
}
