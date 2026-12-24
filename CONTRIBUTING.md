# 贡献插件

在 [AxonHub 插件开发说明](https://github.com/Syh1906/axon-hub/blob/release/v1.0.x/docs/zh/development/plugins.md)中核对宿主支持的接口。使用本分支新增能力的插件，要在插件说明里写明已验证的宿主版本和所需功能。

## 准备源码

在 `plugins/<目录名>/` 下建立独立插件。目录名使用小写英文字母、数字和单连字符，最多 56 个字符。插件标识固定为 `syh1906.<目录名>`。例如目录 `usage-notes` 对应 `syh1906.usage-notes`。

- `manifest.json` 需声明 `schemaVersion: 1`、`pluginApiVersion: 1`、`id`、`name`、`description`、`version` 和 `axonhubVersion`。只申请功能实际使用的权限。
- 把脚本放在 `plugin.js`，有交互界面时将页面和资源放在 `ui/`。运行数据由宿主管理，示例数据使用虚构值。
- `README.md` 写明使用场景、兼容版本、权限用途、验证步骤、停用影响和升级注意事项。列出插件专属测试命令。
- 测试应覆盖正常操作、权限不足及影响数据的失败路径。界面变动请附使用模拟数据的实际截图。

## 在本地打包

以下示例假设本仓库与宿主仓库位于同一父目录，已安装宿主 `cmd/pack-plugin/go.mod` 要求的 Go 版本。在本仓库根目录执行，将 `usage-notes` 换成实际目录名。

```sh
go run -C ../axon-hub/cmd/pack-plugin . ../../../axon-hub-plugins/plugins/usage-notes
```

如果当前工作目录是宿主项目根目录，且插件仓库位于 `plugins/market`，请使用下面的命令。

```sh
go run -C cmd/pack-plugin . ../../plugins/market/plugins/usage-notes
```

两种方式都在插件源码目录旁生成 `usage-notes.axplugin`。用隔离的测试实例完成安装、授权、操作、停用和升级验证。打包成功只能说明归档可生成，宿主安装时还会校验清单和接口。

## 版本和发布说明

每个插件独立使用 `主版本.次版本.修订号`，例如 `1.0.0`。修改清单、脚本或界面资源时，在同一个 PR 中提高 `manifest.json` 的 `version`。只改 `ui/` 以外的 Markdown 文档或 `*.test.mjs` 测试时无需升版。插件测试放在插件目录下，使用 Node.js 内置测试框架。

可以在插件目录的 `releases/<版本号>.md` 中写本版功能、升级步骤和权限变化，例如 `plugins/usage-notes/releases/1.1.0.md`。工作流会把正文放进 GitHub Release。省略时，首版采用清单描述，后续版本采用 PR 标题和链接。文件名、校验值和安装入口由工作流补充。

## 提交变更

1. 按[本地检查](README.md#本地检查)运行测试，并执行插件说明中的测试命令。
2. 每次提交聚焦一个插件或一项公共能力。提交标题使用 `<type>: <中文摘要>`，例如 `feat: 增加用量备注插件`。
3. 在合并请求中说明行为变化、新增权限和验证结果。只提交源码、文档和测试。维护者手动合并后，[发布工作流](docs/manuals/release.md)会生成安装包和正式索引条目。

提交贡献时请确认有权按仓库的 [Apache-2.0 许可证](LICENSE)分发相关内容。
