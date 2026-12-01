# DSH 插件实习项目

本仓库用于交付 DeepSeek Harness 的插件源码、测试和实验报告。项目范围包括必选 A 搜索工具与 turn 日志、B1 识图、B2 上下文压缩、B3 Deep Research，以及 B3 的人工确认和自动审阅重写。

## 首次准备

上游要求 Node.js `24.9.0` 或更高版本，并指定使用 pnpm `11.28.5`。以下命令使用 Windows PowerShell。从交付仓库根目录把上游克隆到同级目录。已有检出时直接核对版本即可。

```powershell
git clone --depth 1 --branch dsh-v0.2.2-rc.5 https://github.com/deepseek-ai/deepseek-harness.git ..\deepseek-harness
git -C ..\deepseek-harness rev-parse HEAD
```

确认 commit 为 `9c2670d3bce5275e0d1610272958121af87787bb` 并读完 `SAFETY.md` 后，在交付仓库根目录安装插件依赖，再进入上游源码目录构建。

```powershell
npm install --prefix .\plugin --legacy-peer-deps --no-package-lock
Set-Location '..\deepseek-harness'
pnpm install --frozen-lockfile
pnpm run build
```

## 启动 Web 并添加插件

在 `deepseek-harness` 源码目录启动 Web。`custom_search_tool` 使用启动终端的 `DEEPSEEK_API_KEY` 直连 DeepSeek Search API。内置搜索沿用 DSH profile 的配置。

```powershell
pnpm dsh web --port 0
```

`--port 0` 让系统选一个可用端口。如果浏览器没有自动打开，就打开终端 `dsh web:` 后打印的完整地址。

在 Web 侧栏选择「插件 → 添加插件」，在「包名或地址」里输入 `link:` 加上交付仓库 `plugin` 目录的绝对路径。把下面的路径换成你的实际路径。

```text
link:C:/projects/dsh-internship-plugins/plugin
```

点击「安装」，完成后点「立即启用」。Web 会把安装记录保存在当前 profile。启用后，选择工作区并新建标准模式会话，即可测试 `custom_search_tool`。

如果此前已链接同一个插件目录，重启一次 Web 加载更新，再刷新浏览器页面。

### 演示完整 turn 日志

在 Web 侧栏打开「插件」，进入 `dsh-internship-plugin` 的详情，开启「Turn 事件日志」组件。等它显示「运行中」后再发起搜索，启动 Web 的终端会逐行打印 `[turn-trace]` 事件。该组件默认关闭，演示结束后可以在同一页面关闭。

在一次标准会话中，Agent 调用 `custom_search_tool` 查询 Python 3.15.0 的正式发布日期，并引用官方记录回答。[查看必选 A 的问题、终端日志与回答](docs/a-verification.md)

### 演示 B1 识图

启动 Web 前，在同一终端设置 `ZHIPU_API_KEY`。插件将上传的归一化图片发送给智谱 `glm-5.3-flash`，使用 `high` 推理强度。[模型文档](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash)

在 Web 插件详情中开启默认关闭的「B1 图片预处理」，选择 DeepSeek Flash，在新标准模式会话上传一张图片并提问。用户气泡显示原问题和图片预览。DeepSeek 收到原问题和智谱描述，附件 ID 和本地路径用于保存和预览。展开会话过程可以查看智谱描述。终端的 `[b1-vision]` 日志记录处理路径、耗时和用量。

B1 会话的事件日志保存在本地，包括用于 fork 和 resume 的智谱描述。预览组件通过 DSH 的会话级排除规则跳过 DeepSeek 请求中的 `dsh_session_log` 字段，防止附件记录随请求发送。

`read_image` 仍可读取工作区里的其他图片。B1 会拦截对同一会话中已处理附件的重读，并记录 `read-image/blocked`。关闭「B1 图片预处理」后，在新会话提交同一张图即可查看原生识图路径，已有会话仍可查看已保存的图片预览。

### 演示 B2 工具输出截断

在插件详情中开启默认关闭的「B2 工具输出截断」。在标准模式会话中生成一条文本超过 8,192 个 Unicode 码点的工具结果。B2 在它首次发给模型前保留前 4,096 和后 1,024 个码点，并在省略标记内给出 `callId`。非文本附件和错误状态随工具结果保留。

终端的 `[b2-compaction]` 日志记录截断的会话、轮次、工具调用和前后长度。完整工具输出留在会话日志，后续请求沿用同一预览。默认开启的「B2 工具原文回读」提供 `b2_read_tool_output`。模型可凭 `callId` 搜索关键词或按行号回读，每次最多返回 512 个估算 token。关闭压缩后也能回读已裁剪的结果。DSH 原生压缩继续按整体上下文压力运行。

做对照时，先预热相同前缀，再分支执行同一批工具调用。短结果使用上游 `benchmarks` 的固定载荷，长结果使用可核对中段字段的样例。记录工具结果首次出现和之后两轮的输入、缓存命中、成功率，以及回读增加的请求和用量。

### 演示 B3 深度研究

在插件详情中开启「B3 深度研究」。在新标准会话中选择 DeepSeek Flash，保留「自定义搜索」组件开启，并确认 Web 设置里的网页读取可用。可以用下面的问题开始。

```text
/deep-research 比较 Node.js 22 和 24 的迁移要点，覆盖模块加载、运行时、弃用和破坏性变更，并引用官方发布说明。
```

发起研究时，未命名的会话会使用研究问题的首句或首分句作为标题。Planner 生成 3–5 项大纲后打开 DSH 原生审核面板。点击「要求修改」并发送 `/research-edit <修改意见>`，可审核更新后的版本。点击「同意执行」后，研究在后台运行，输入框恢复编辑。点击主会话顶部的「后台任务」可查看子任务完成数量，以及撰写、审阅、补查、修改和复审的当前进度。报告完成时会出现在发起研究的会话中。在同一会话发送 `/research-review` 可以查看当前状态、保存的报告或待审核的大纲。

```text
研究问题 → Planner → 人工审核
                        ↓ 确认
            Executor → 并行启动 3–5 个独立子会话
                        ↓ 摘要和引用编号
                     Writer → Reviewer → Markdown 报告
                        ↑         │
                        └─ 退回一次 ┘
```

每个子标题启动一个隔离的 `spawn` 子会话，可以搜索、直接打开官方页面、跟进链接，并用 `b3_read_page` 按关键词或位置回读本子会话已获取的网页。工具返回下一页位置和上游截断状态。每次 Planner 请求限时 60 秒，每个子任务限时 3 分钟。可在主会话的「后台任务」中取消研究。

子 agent 按发现提交主张、来源和摘录。插件将 Markdown 解析为可见文字，逐条定位原文，并随报告保存通过核对的摘录、来源 URL 和子会话 ID。Writer 接收章节摘要、主张及其对应的来源编号和摘录。Reviewer 核对整份报告的结论与引用，后台任务显示审阅和复审状态。缺少原文的章节可集中补查一次，然后 Writer 根据原稿重写，复审未解决的问题随报告展示。

整轮研究、写作、重写、审阅和复审均无 B3 插件计时上限。写作和审阅请求遵循模型服务的空闲超时与输出预算。审阅响应被截断、为空或格式无效时会重试一次。终端记录首个响应、首段正文、总耗时和结束原因。

日常 B3 默认使用固定预算。每份报告的所有子会话共享最多 17 次搜索和 23 次网页读取，首次研究最多用 15 次搜索和 20 次读取，剩余额度留给定向补查。页内回读直接访问内存。复现不限次实验时，可通过启动补丁将 `internship-deep-research` 的 `config.budgetMode` 设为 `unlimited`。终端的 `[b3-research]` 事件记录实际网络调用、被拒的摘录、补查以及模型用量。[Subagent 接口](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/docs/subsystems/subagent.md)

#### 三题对照结果

两组使用相同的 Node.js、Python 和 PostgreSQL 问题，每题各运行一次，模型均为 `deepseek-flash`，关闭推理。下表采用当时的固定预算，每题全程最多 15 次搜索和 20 次网页读取。耗时取中位数，其余为三题合计。输入包含缓存 token，B3 计入所有子会话、写作与审阅。

| 组别 | 耗时 | 输入 / 输出 token | 搜索 / 网络读取 | 有效 / 全部引用 | 有原文支撑的抽查主张 |
|---|---:|---:|---:|---:|---:|
| 原生单 agent，固定预算 | 42.39 秒 | 1,867,625 / 15,212 | 22 / 30 | 51 / 77 | 11 / 23 |
| B3，固定预算 | 64.43 秒 | 1,736,478 / 61,602 | 17 / 51 | 27 / 31 | 17 / 25 |

本轮 B3 输入 token 较少，输出 token 较多，中位耗时更长。B3 的有效引用比例为 87%，原生单 agent 为 66%。原生单 agent 提供的有效引用总数更多。三份 B3 报告复审后均有待核实项，已在报告中标注。

有效引用按去重网页计数，要求复核模型能从该页摘录确认至少一项相关陈述。两组链接在核验时均可打开。逐条主张另要求所引原文足以支撑整条表述。

### 导出 Web profile

在 Web 启用插件后，从上游源码目录运行以下命令，查看当前 Web profile 的完整配置。

```powershell
pnpm dsh --profile web --dump-config
```

## 已验证的上游基线

- 上游版本为 `dsh-v0.2.2-rc.5`，固定 commit 为 `9c2670d3bce5275e0d1610272958121af87787bb`。[上游 commit](https://github.com/deepseek-ai/deepseek-harness/commit/9c2670d3bce5275e0d1610272958121af87787bb)
- 在 Windows 使用 Node.js `24.18.0` 和 pnpm `11.28.5` 完成依赖安装。完整构建通过，10 个构建检查全部成功。

## 运行离线测试

完成首次准备并构建同级目录的 DSH 后，在**交付仓库根目录**运行下列命令。搜索测试使用构建好的 DSH 工具定义和模拟的 API 响应，整套测试可在 Web 关闭时运行。

```powershell
node --test "tests/*.test.mjs"
```

## 系统架构与插件扩展点

Web profile 通过 `cordis.patch.yml` 加载插件。下图从左到右展示任务、组件及其 DSH 挂载点。组件名省略共同前缀 `internship-`，完整名称见下方插件树。

```mermaid
flowchart LR
  host["DSH Web profile"]
  host --- a["A<br/>搜索与日志"]
  host --- b1["B1<br/>图片处理"]
  host --- b2["B2<br/>工具输出压缩"]
  host --- b3["B3<br/>深度研究"]

  a --- search["custom-search<br/>ctx.tools.register"]
  search --> searchOut["调用 DeepSeek Search API<br/>返回前 3 条搜索结果"]
  a --- trace["turn-trace<br/>session/event · internal/dispatch"]
  trace --> traceOut["在终端打印完整 turn 事件"]

  b1 --- vision["vision-preprocess<br/>agent/pre-step · tools/pre-execute"]
  vision --> visionOut["智谱描述写入会话并交给主模型<br/>拦截已处理附件的重读"]
  b1 --- preview["vision-preview<br/>uiConversation.events.register"]
  preview --> previewOut["按会话元数据还原图片预览"]

  b2 --- compact["tool-output-compaction<br/>agent/pre-step"]
  compact --> compactOut["长工具结果首次送模前截断"]
  b2 --- recall["tool-output-recall<br/>ctx.tools.register"]
  recall --> recallOut["按 callId 回读原文片段"]

  b3 --- research["deep-research<br/>ctx.commands.register"]
  research --> report["ctx.subagents.startActivation 并行调研<br/>Writer 与 Reviewer 生成并审阅报告"]
```

## 实际 Web 插件树

根据本机 Web profile 的配置导出和启动结果，按 bundle 归组。图中保留了 Web、搜索、子 agent 及 A、B1–B3 相关节点。

```text
Web profile
├─ dsh-base
│  ├─ tools
│  ├─ subagent
│  ├─ subagent-spawn-in-process
│  ├─ web （DSH 原生搜索与网页读取服务）
│  ├─ web-search-deepseek
│  ├─ web-deepseek-api
│  └─ web-fetch-http
├─ dsh-web-app
│  ├─ webserver
│  ├─ web-runtime
│  └─ preset-standard
│     └─ tool-web （标准会话的 web_search、web_fetch）
└─ dsh-internship-plugin
   ├─ internship-custom-search （A：直连 DeepSeek Search API）
   ├─ internship-turn-trace （A：终端事件日志）
   ├─ internship-vision-preprocess （B1：智谱图片预处理）
   ├─ internship-vision-preview （B1：Web 图片预览）
   │  └─ internship-vision-preview-client （启动时注册的 Web 组件）
   ├─ internship-tool-output-compaction （B2：工具输出截断）
   ├─ internship-tool-output-recall （B2：工具原文回读）
   └─ internship-deep-research （B3：并行研究与审阅）
      └─ internship-research-client （启动时注册的 Web 组件）
```

## 目录结构

```text
plugin/                 插件源码和 profile patch
tests/                  插件测试及实验样例
WORKFLOW.md             本地开发记录与 AI 协作复盘
```
