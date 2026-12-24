# AxonHub 插件市场

这里提供 [AxonHub](https://github.com/Syh1906/axon-hub) 的可选插件。站点所有者可以按需安装、授权和升级，每个插件独立发布。

[查看插件源码](plugins/) · [下载已发布版本](https://github.com/Syh1906/axon-hub-plugins/releases) · [安装指南](docs/manuals/install.md) · [提交问题](https://github.com/Syh1906/axon-hub-plugins/issues)

## 查找和安装插件

在 AxonHub 的「插件 → 插件市场」里查找来源为 **Syh1906** 的插件。打开插件说明，确认宿主版本和所需权限后安装并启用。

[市场索引](registry.json)列出已上架的插件和版本。`plugins` 为空时，表示尚无正式上架的插件。源码目录也可能包含仍在测试的插件。

如果宿主尚未接入本市场，可从对应版本下载 `.axplugin` 文件，按[安装指南](docs/manuals/install.md)核对 SHA-256，再通过「插件 → 已安装 → 上传插件包」安装。GitHub 自动生成的源码压缩包不能直接安装。

## 编译期扩展

[Tidegate（潮闸）](extensions/tidegate/) 按上游模型独立熔断，优先尝试可用的主模型，再回退到备用模型。它需要随 AxonHub 重新编译，不能通过插件市场安装。

## 本地检查

安装 Git 和 Node.js 22.7 或更高版本后，运行以下命令检查市场索引、发布规则和插件行为。无需安装 npm 依赖。

```sh
git clone https://github.com/Syh1906/axon-hub-plugins.git
cd axon-hub-plugins
node scripts/registry.mjs
node --test
```

新插件放在 `plugins/<目录名>/`。提交 PR 后会自动检查和试打包。维护者审查并手动合入 `main` 后，工作流自动发布变更的插件并更新市场索引。本地打包和版本要求见[贡献指南](CONTRIBUTING.md)。

## 项目资料

- [文档索引](docs/index.md)按使用和维护任务列出入口。
- [发布手册](docs/manuals/release.md)介绍合并前检查、自动发布和中断恢复。
- [安全报告](SECURITY.md)说明如何反馈风险和处理敏感信息。
- 本仓库采用 [Apache License 2.0](LICENSE)。
