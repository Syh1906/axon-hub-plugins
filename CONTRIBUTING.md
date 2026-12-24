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

## 提交变更

1. 按[本地检查](README.md#本地检查)运行索引测试，并执行插件说明中的测试命令。
2. 每次提交聚焦一个插件或一项公共能力。提交标题使用 `<type>: <中文摘要>`，例如 `feat: 增加用量备注插件`。
3. 在合并请求中说明行为变化、新增权限和验证结果。只提交源码、文档和测试。版本包及正式索引条目由[发布工作流](docs/manuals/release.md)生成。

提交贡献时请确认有权按仓库的 [Apache-2.0 许可证](LICENSE)分发相关内容。
