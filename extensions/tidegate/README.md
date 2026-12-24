# Tidegate（潮闸）｜按模型熔断与回退

假设客户端请求 `atlas`，有两个主模型和两个备用模型。主模型 `atlas-a` 连续被限流时，Tidegate 会暂时跳过它，继续使用 `atlas-b`。两者都不可用时，再尝试备用模型。即使备用模型成功，也不会把主模型的失败记录清零。

这是 [AxonHub](https://github.com/Syh1906/axon-hub) 的 **Go 编译期扩展**。宿主的 [JavaScript 尝试钩子](https://github.com/Syh1906/axon-hub/blob/e993cecf40b3a756d81f3c0a4359c6547f8d3023/docs/zh/development/plugins.md#L223)不能更换已选模型。Tidegate 用 Go `-overlay` 接入请求编排器，构建时不改写宿主源码。无需注册市场权限，也不生成可上传的 `.axplugin`。

## 先确定重试方式

| 配置 | 正常时的行为 | 适合的场景 |
| --- | --- | --- |
| 默认分层模式 | 保留宿主的档位优先顺序。同档位先主后备，层内随机排序，每个实际模型最多尝试一次 | 同一层有多条可互换的线路，不希望在一条线路上反复重试 |
| `nativeRetries: true` | 只配置一个主模型。沿用宿主的候选顺序和重试设置，同一请求只统计最后一次主模型尝试的结果，即使中间切换过备用模型 | 已配置好单渠道重试，想在持续失败时才跳过主模型 |

两种模式都受宿主的重试开关、切换预算和停止条件约束。分层模式把每个实际模型作为单独候选。例如要依次尝试完两个主模型和两个备用模型，需启用重试并允许至少 3 次候选切换。已经向客户端发送的流式内容不会重放。若备用模型价格不同，回退会改变实际调用成本。

例如，客户端请求 Fast，主模型只能降到标准档，备用模型支持 Fast。宿主启用同档优先时，Tidegate 先尝试支持 Fast 的备用模型。

**每条路由上的每个主模型独立计数。** 同一路由下，不同 API Key 和渠道组合共享该主模型的熔断状态。备用模型不参与计数。

- **正常**时，60 秒内连续 3 次可计入的失败触发熔断。上游 HTTP 429、408、5xx、可重试传输故障和超时会计入。客户端取消、本地准入拒绝、普通参数错误以及因达到输出上限或内容过滤而未完成的 Responses 请求不计入。主模型成功会清零自己的连续失败次数。
- **熔断**后，75 分钟内跳过该模型。原生重试模式此时也会在同一档位内随机排列备用模型，每个最多尝试一次。没有可用的授权候选时返回冷却错误。
- **试探**时，只放行一笔符合条件的真实请求。成功后恢复，失败后再暂停 75 分钟，取消则释放名额。

流式请求等到终态才判定成功。Tidegate 能识别 HTTP 200 流中的结构化限流错误，例如 `response.failed` 事件的 `response.error.code` 为 `6004`。宿主仍会记录该事件携带的最终用量。正文中的数字不会触发熔断。

## 配置现有路由

复制 [tidegate.example.json](tidegate.example.json) 到部署目录，替换虚构的模型名和编号。**只填 API Key 的数字 ID，不填密钥。** 先在宿主中配置好模型关联、渠道权限和重试策略；此文件不会创建或授权任何渠道。

| 示例 | 在 AxonHub 中对应的设置 |
| --- | --- |
| `atlas` | API Key 101；渠道 201、优先级 0，实际模型 `atlas-a` 和 `atlas-b`；渠道 202、优先级 1，实际模型 `atlas-standard` 和 `atlas-plus` |
| `nova` | API Key 101；主、备渠道均为 203，使用宿主原有顺序和同渠道重试，主模型为 `nova-fast`，备用为 `nova-east` 和 `nova-west` |

- 每条 `routes` 记录的 `model` 对应 API Key 配置映射后、渠道选路使用的模型名（`OriginalModel`）。`primary` 和 `fallback` 填渠道最终使用的实际模型名（`ActualModel`）。不需要备用时可省略 `fallback`。
- `lanes` 的每项指定一组 `apiKeyId`、`primaryChannelId` 和 `fallbackChannelId`。同一路由下，同一 Key 的各组渠道不能交叉。分层模式要求主、备渠道不同，优先级分别为 0 和 1；原生重试模式允许两个 ID 相同。
- Tidegate 只从宿主已授权的候选中选择。模型、Key、渠道组合或分层优先级不匹配时，整笔请求仍由宿主按原策略处理。Responses 续聊按实际选定的模型统计成败。宿主的 WebSocket 探测不参与熔断；匹配本扩展的标题生成请求不会再并发发起第二次尝试。
- 可选顶层字段 `"stateDir": "/var/lib/tidegate"` 指向已存在的绝对目录。允许进程读写该目录即可保存熔断截止时间或 `closed`，写入失败会记录警告。省略时全部状态仅存在内存中。计数与试探锁始终在单进程内，多个副本不能靠共享目录协调。

## 验证与构建

在本扩展目录运行。需要 Python 3.12+、可访问宿主仓库的 GitHub CLI 和宿主 `go.mod` 指定的 Go 工具链。完整构建还需要 Node.js 和宿主 `frontend/package.json` 指定的 pnpm。只对可信的宿主版本运行构建。

```sh
# 下载指定标签，在临时目录运行编排器和扩展测试
python follow.py v1.0.0-rc1-fork.53 --check

# 已有解压或检出的宿主源码时，也可直接测试
python plugin.py /path/to/axon-hub

# 构建匹配版本的前端和 Linux amd64 服务端，包含上述测试
python follow.py v1.0.0-rc1-fork.53
```

已在 [fork.29](https://github.com/Syh1906/axon-hub/tree/e993cecf40b3a756d81f3c0a4359c6547f8d3023) 和 [fork.53](https://github.com/Syh1906/axon-hub/tree/3014d4bf12413d9c44fd2e1160d8c4f71fc74aa9) 上验证编排器兼容性。测试使用示例配置、内存数据库和模拟上游，覆盖候选隔离、主备重试、续聊归属、流式限流、并发试探与重启恢复。升级时先对目标标签运行 `--check`；若编排器接入点已变化，脚本会停止。

完整构建在当前目录生成 `tidegate-v1.0.0-rc1-fork.53-linux-amd64.tar.gz`，包含 `axonhub` 和 `Dockerfile`，不会覆盖同名包。解压到空目录，将 `AXON_BASE` 设为与脚本输出的提交和架构一致的原版镜像，在解压目录执行：

```sh
docker build --network=none --build-arg AXON_BASE="$AXON_BASE" -t axonhub:tidegate .
```

## 启用、验收与停用

1. 扩展默认关闭。在隔离实例中只读挂载配置文件，将环境变量 `AXONHUB_TIDEGATE_CONFIG` 设为容器内路径（如 `/etc/axonhub/tidegate.json`），重启。配置在启动时读取，文件不可读或格式错误时启动失败。
2. 核对启动日志 `tidegate: enabled` 的路由数、`/health` 和首页资源。用模拟上游让一个主模型连续返回 429，确认日志出现 `open`，下一笔请求跳过它，另一个主模型仍能成功。自动化测试使用可控时钟验证 `probe` 和 `recovered`，无需在真实服务上制造故障。
3. 停用时移除环境变量并重启即可恢复宿主选路。要移除扩展代码，换回同版本原版镜像。保留状态目录时，再次启用会读取之前的截止时间。
