# 安装、升级与停用

> Parent: [文档索引](../index.md)
> Audience: user — 管理 AxonHub 实例的站点所有者
> Genre: manual — 选择、核验和管理插件版本
> Persistence: durable — 适用于多个插件
> Describes: current — 说明现有安装方式
> Visibility: public — 公开操作说明
> Maintain: living — 随宿主安装流程更新

## 选定版本

在[索引](../../registry.json)中找到所需的插件标识，核对 `versions` 下的版本和 `axonhubVersion` 要求。还要阅读插件目录的说明，确认当前宿主支持它使用的扩展。相同基础版本的不同维护分支可能提供不同能力。

[潮闸](../../plugins/tidegate/)还要求宿主支持 `apply_model_circuit_breaker`。这个插件的版本范围和所需能力分别写在 `requires.axonhubVersion` 和 `requires.capabilities` 中，版本记录省略顶层 `axonhubVersion`，旧宿主会跳过该版本。请先升级到支持潮闸的宿主。

如果宿主已接入此索引，可在「插件 → 插件市场」核对插件标识和版本后直接安装。若市场不可用，可下载对应的 `.axplugin` 文件并手动上传。

## 核对下载文件

以下命令以 `demo-1.0.0.axplugin` 为例，使用时替换成下载的文件名。在文件所在目录执行适合当前系统的一条命令。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath ./demo-1.0.0.axplugin
```

```sh
# Linux
sha256sum demo-1.0.0.axplugin
# macOS
shasum -a 256 demo-1.0.0.axplugin
```

将输出与同一版本的 `sha256` 逐位比较，字母大小写可以忽略。摘要只能确认文件与索引一致。若摘要不符，停止安装并按[安全报告](../../SECURITY.md)反馈。

## 启用和升级

1. 在「插件 → 已安装」上传插件包。首次安装后先保持停用，按插件说明填写配置。
2. 核对读写范围、外部网络访问和可见字段，按需授权。启用后确认运行状态及插件说明列出的验证结果。
3. 升级前备份插件依赖的数据。核对新版本声明的权限和数据变化，再按安装入口升级同一标识的插件。

遇到异常先在「已安装」停用插件。停用可保留配置供核对。删除插件可能清除安装数据，恢复前请先阅读该插件的版本说明。
