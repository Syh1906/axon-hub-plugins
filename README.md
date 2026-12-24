# AxonHub 插件市场

> Parent: 无
> Audience: user — 安装和维护 AxonHub 插件的用户
> Genre: manual — 查找插件、安装版本包和校验目录
> Persistence: durable — 覆盖多个插件版本
> Describes: current — 以已发布的插件和现有工具为准
> Visibility: public — 公开使用说明
> Maintain: living — 随安装和发布方式更新

这里集中维护 [Syh1906/axon-hub](https://github.com/Syh1906/axon-hub) 的可选插件。每个插件都有自己的源码、版本和安装包，管理员可以单独安装、授权和升级。

[浏览插件源码](plugins/) · [下载版本包](https://github.com/Syh1906/axon-hub-plugins/releases) · [查看市场索引](registry.json) · [提交问题](https://github.com/Syh1906/axon-hub-plugins/issues)

## 安装一个插件

先从 [市场索引](registry.json) 选定插件和版本。`plugins` 为空表示还没有正式上架的插件。每个版本的 `url` 指向可安装的 `.axplugin` 文件，`sha256` 用来核对下载内容。

1. 打开对应插件的说明，核对宿主版本、所需权限和升级影响。
2. 下载 `.axplugin` 并核对文件摘要。GitHub 自动生成的源码压缩包不能直接安装。
3. 用站点所有者账号打开「插件 → 已安装 → 上传插件包」。填写必要配置，核对权限后启用。

完整步骤见[安装、升级与停用](docs/manuals/install.md)。仅在宿主已接入本索引时，才能直接从内置插件市场选择这里的插件。

## 本地检查

安装 Git 和 Node.js 22 或更高版本后，运行以下命令检查目录和发布规则。无需安装 npm 依赖。

```sh
git clone https://github.com/Syh1906/axon-hub-plugins.git
cd axon-hub-plugins
node scripts/registry.mjs
node --test scripts/registry.test.mjs
```

新插件放在 `plugins/<目录名>/`。本地打包命令和产物位置见[贡献指南](CONTRIBUTING.md)。

## 项目资料

- [文档索引](docs/index.md)按使用和维护任务列出入口。
- [发布手册](docs/manuals/release.md)介绍单个插件的试打包、正式发布及中断恢复。
- [安全报告](SECURITY.md)说明如何反馈风险和处理敏感信息。
- 本仓库采用 [Apache License 2.0](LICENSE)。
