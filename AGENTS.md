# AGENTS.md

面向编码代理的项目指引。人读的文档在 `README.md` / `README.zh.md`；本文件只记录
agent 容易做错的事、项目纪律与不写代码就查不到的事实。改动约定时同步更新本文件。

## 项目

DeepSeek Harness（DSH）的 Discord 原生适配器：function/namespace 插件，挂载
Discord Gateway、命令面、流式渲染器与设置卡片到 DSH web profile。TypeScript +
pnpm + vitest；发布走 GitHub Actions（npm OIDC trusted publishing，无发布凭证）。

## 常用命令

```sh
pnpm install --ignore-scripts
pnpm test              # vitest 全量（含 gateway/REST twin E2E）
pnpm typecheck         # tsc --noEmit（exactOptionalPropertyTypes 开启）
pnpm lint              # eslint --max-warnings 0
pnpm build             # lib + client bundle（client 有独立打包步骤，勿跳）
pnpm pack --pack-destination /tmp
```

联调部署（本地构建装进 profile）。**宿主运行期间持有 profile 的
`package.json.lock`（flock），插件 rm/add 会撞锁——必须先停宿主**：

```sh
pnpm build && pnpm pack --pack-destination /tmp
dsh plugin --profile web-test rm @addozhang/dsh-discord   # 必须先 rm
dsh plugin --profile web-test add file:/tmp/addozhang-dsh-discord-<ver>.tgz
# 重启宿主后生效；装完 diff 校验安装副本 == tarball
```

本地构建只往 **`web-test`** 里装（测试环境）；桌面上跑的是 npm 发布版，属正式
环境，联调不要动它——隔离配方与日常命令见「测试与联调约定 → 测试环境 web-test
清单」。

联调观测：`DSH_DISCORD_TRACE=1` 启动，stderr 输出 mux 帧、丢弃点与投递结果
（默认静默）。启动形态：`dsh --profile <name> --no-open --port <n>`——
`dsh web` 里的 `web` 是 **profile 名简写**，`--profile` 给值后不能再跟 app 名。

## 架构地图

- `src/index.ts` — 组合根：全部端口接线、READY reconcile、命令注册、settings 应用
- `src/compose.ts` — 运行时（gateway → ingress → 路由 → 投递 → READY 钩子）
- `src/features/*` — 一个关注点一个模块（审批/提问/绑定/模型/恢复/对账……）
- `src/discord/*` — Discord wire 层（REST 客户端、命令注册、控件、投递队列）
- `src/stream/*` — 事件 → 每线程渲染（head 消息、活动行、typing、finalize）
- `src/client/*` — 浏览器设置卡片（独立 bundle，`pnpm build` 含其打包）
- `src/i18n.ts` — Discord 可见文案，zh 定义 `CopyTable` 类型，en 必须同步
- `src/policy/*` — 授权与披露策略
- 状态只走 storageDomain 三表：`channel_bindings` / `thread_bindings` / `inbound_intents`

## 不变量（改动前先读）

- **at-most-once 投递**：`unknown` 结果可能已送达，绝不盲目重发——nonce 对账；
  nonce 是 Discord wire 字段，**≤ 25 字符**（36 位 UUID 会 50035，用 `newNonce()`）
- **只注册已路由的命令**：注册集里不允许出现没有路由分支的死命令
- **默认静默日志**：流程事件走 Host logger 的 debug，失败形态（…failed/…threw/
  …blocked/…unknown）升 warn；wire 级排错用 `DSH_DISCORD_TRACE=1`
- **deny-first 授权**：guild 白名单是外层边界；级别 member < workspace-admin <
  host-operator；`/permission set` 默认限 Host 操作员（`permissionSelectOperatorOnly: true`，可放开），`/model select` 默认对授权成员开放（`modelSelectOperatorOnly: false`，16.42 可收紧；2026-10-21 修订——旧文误记为默认 operator-only）
- **双语**：所有 Discord 可见文案 zh/en 双份；卡片 locale 键在
  `slot-contract.ts`（类型）+ `client/index.ts`（字典）+ 渲染引用，三处同步
- **opaque custom_id**：DSH 标识符（session/approval id 等）不上 Discord wire，
  组件 id 走 registry 不透明键
- **绑定即所有权**：thread/channel 绑定是 Discord 占用的权威记录；已占用会话
  不再收养，被删除的绑定频道按用户意图 retire 映射。判例（16.104，2026-10-25）：
  删频道连片杀线程后，`/threads/active` 缺席不构成删除证据（归档线程同样缺席）——
  reconcile 对 facts 缺席的线程绑定逐个 `GET /channels/{id}` 精判，404→retire、
  200（含 Discord 归档）→keep、其余→keep-blocked；探针集合随退休单调收缩
- **turn 控制 = 线程共享面（2026-10-21 决策，addo）**：/stop /steer /queue remove
  按线程绑定授权（线程内任意 member 可操作当前 turn）——单人/小团队场景的
  共享驾驶舱模型，有意与 ask 流的 asker-or-thread-owner 不对称；多人 guild
  需要收紧时再改
- **入站只认成员可撰写的基本消息（16.111，2026-11-14 决策，addo；issue #17）**：
  `src/gateway/inbound.ts` 的 `parseMessage()` 按 `payload.type` 只放行 Discord basic
  messages `{0 DEFAULT, 19 REPLY, 20 CHAT_INPUT_COMMAND, 23 CONTEXT_MENU_COMMAND}`，
  其余 `system-message` 拒收，缺失 `type` 放行（内部 fixture / twin 兼容）。绑定线程在
  `routeEvent` 里**不要求 mention**，而系统消息（改名 4 / 置顶 6 / 建线程 18 …）带
  非空 content + 类人 author，旧守卫全放行 → 线程名会被当 prompt 跑一个 turn。
  **21 THREAD_STARTER_MESSAGE 不是用户消息**：官方明确 never have content，真机 REST
  抽样亦为 `type:21, content:"", author=bot`；issue 建议保留 21 无依据，其类型表还漏
  23、把 18 误记成 auto-mod。规格见 `openspec/specs/discord-transport/spec.md`
- **控制频道（类目下 general）**不承载会话，也不参与 /session resume
- **单写者 Session 是产品定位，不是实现边界（16.113，2026-11-15 决策，addo；
  issue #13/#16）**：dsh-discord 是**单人 DSH 的 adapter** —— 一个 bot token ↔ 一个
  host fiber（同 token 双启会 gateway 互踢，见「凭据红线」），而 DSH 的 Session 模型
  没有「用户」维度（`session.create({workspaceId, sessionId})` 无 userId；
  `session.prompt` content parts 只有 text/image；`source.rpcId` 是幂等键不是身份；
  per-Workspace ACL 是 Non-Goal；`openspec/.../2026-09-01-.../design.md:23` Goals
  明写 "single-writer Session semantics"，但 specs 里无对应 requirement）。
  **会话输入不携带 Discord 用户身份是设计前提，不是缺陷**：#16（多人线程分不清
  发言人）与 #13（跟帖者不能代答 Allow once）同属圈外的「多人会话」，**勿按 bug 修，
  更勿给 prompt 加名字前缀** —— 那等于承认多人共用合法，会逼出 owner 判定
  （hostOperator / isGuildOwner / createdBy 三者互不等价，都不是 bot owner）、准入
  （@ vs 线程内自动）、回应范围，以及最关键的「一 user 一 session 还是共享
  session」（后者要 DSH 侧先有身份模型）。**但实现并未强制单写者**：
  `policy/guard.ts` 只查 guild 白名单 + member 授权，`compose.ts:159-171` 绑定线程
  分支不比较 `authorId` 与 `createdBy`，任意授权成员的 content 会**静默跑一个
  turn**；`createdBy` 只用于 `threadOwner()` / `turnActors` / `joinThread()`。
  三个身份面刻意不对称（写 prompt = 授权成员，答 ask = asker-or-thread-owner，
  turn 控制 = 线程共享面）。若坚持单人定位应补路由层边界 + 非属主明确提示。
  **回 issue 措辞**：不能直说「不支持多人」（实现确实允许多个 `memberUserIds` 在
  同一线程发消息，报告者一句话可推翻），要说「按 single-writer 设计、多人共用不在
  支持范围，实现边界缺失会补」。
  README.md / README.zh.md 已统一措辞：共享面只指控制面（/steer、/stop、
  /queue remove），会话输入按单写者设计、多人共用一个 Session 不在支持范围，
  并如实标注路由层尚未强制边界；公开回复勿引 openspec 路径（gitignore）。

## Host 面事实（0.2.2-rc.2 线；2026-10-06 起逐线真机核实；旧线判例保留）

### 服务与调用面

- 宿主接入面 = 三个 cordis 服务：`sessionController`（prompt/create/list/cancel/
  updateQueue/selectModel/modelCatalog/follow/control/resolveAgent）、
  `workspaceController`（create/rename/archiveSession/unarchiveSession/insertBefore/
  follow——**基线 = follow 流首帧** `{type:'baseline', value:{…}}`；`baseline()`
  一元方法存在但是 WorkspaceFeed 内部方法、非 @Remote）、`sessionQuery`
  （`observeSession` → `projections.values.modelSelection` = `{lastUsed, next}`，
  /model 的 current 来源）
- 控制器是**直调**面：plain request 进、plain value 出、业务拒绝是**抛**
  `RemoteError`（`{code, message}`）；`session/` 前缀在 face 层翻译回旧词汇
- `session.prompt` 的 `requestId` **必填**（客户端铸造，宿主按其幂等去重）；
  content parts 仍是 text/image
- 模型目录 = 全局无参 `modelCatalog()`（`{default, routableProviders, groups,
  failures}`）+ 按会话 modelSelection projection 组装；`routable` 由
  `routableProviders.includes(current.provider)` 推导
- **服务方法签名（逐个真机核实，不许凭类型推导）**：`prompt(request, signal)`
  signal 必填；`list(signal)` / `control(signal)` 只收 signal（传 `{}` 会炸）；
  `create/updateQueue/cancel/selectModel(request)` 与 `modelCatalog()` 无 signal；
  `follow(request, signal)` 双参。规则：signal 恒为最后一个参数
- `session.list` 行无 archived 标记（归档集只在 workspace 基线）；响应是
  `{items}`，行无 `agentPreset`
- **`ctx.connection.rpc.handle` 对外部插件不可用**（路由挂 connection 服务自己的
  ctx，外部调用抛 inject 错误；runtime `ctx.inject` 对已启动插件是静默 no-op）。
  受支持做法 = 自己注册：`ctx.effect(() => ctx.get('webServer').register(
  {kind:'prefix', path, handler}))` + `connection.requestRejection(req)` 围栏 +
  手工复刻 channel 信封协议（见 `installAdapterStatusRpc`；endpoint 段模式
  `/^[A-Za-z0-9_$.-]+$/`，方法必须等于 endpoint）

### 事件流与渲染围栏

- 事件流 = `sessionController.follow({address}, signal)`，**必须带
  `assistantStream: true`**——不带时宿主只推开窗快照、live tail 永不推送。
  两种载体都要认：快照开窗 `{type:'snapshot', records:[{type:'event',
  event:{…}}]}`（双层信封）与 live 单记录 `{type:'event', event:{…}}`
  （host-events.ts 的 batch 归一）
- **snapshot 开窗必须翻译**：turn 常在 prompt 准入与 follow 订阅之间完成；
  按会话 seq 水位去重保证重订阅幂等
- **渲染水位围栏**：thread binding 持久化 `renderedSeq`，`track()` 播种 floor、
  渲染层在 turn/end 回写；无水位的旧 binding 首快照整体抑制。重启/reconnect 后
  零重放 + 错过后缀精确补投（真机多次验证）；回写偶发 `stale-revision` 跳过会
  自愈；崩溃窗口内 ≤1 turn 的有限重复成文接受（宁重复不丢消息）
- **user/message 回显**（catch-up/live，`source.kind==='user'` 过滤；`discord:`
  rpcId 仅新 runtime 首窗回显，plugin 注入永不渲染）——回显的是消息**原文**，
  含密内容（如 token）会泄漏进线程；脱敏规则待做
- assistant-stream 帧词汇：`{type:'start'|'chunk'|'end', attemptId, revision,
  index, …}`；chunk 子型 block-start/block-end/text-delta/tool-call-delta/
  finish/usage。工具调用在 durable `tool/call` 之前就开始流式下发
- `tool/result` 失败标志 = `message.content[0].isError === true`（无顶层 error 键）
- tool view 策划已从 wire 消失：渲染器本地推导（shell 家族取 arguments.command
  首行经 `shellCommandTitle` 消毒；其余工具退到 allowlist 标签）
- Gateway 断连 stderr 可见：`[dsh-discord] gateway close: N`（1006=链路异常，
  4000=会话失效强制 re-identify）；重连 + READY reconcile 自愈，断连窗口内
  autocomplete 报 "Loading options failed" 属预期

### 审批 / 提问 / 权限

- ask waterfall 对**外部插件不可达**（profile 按 bundle 组多棵事件树，只枚举基座
  树注册表）。受支持做法 = **服务边界补丁**：包一层 `ApprovalService.request` /
  `UserQuestionService.ask`（`installAskServicePatches`）——线程绑定会话 claim 走
  Discord 按钮流，其余透传。**claim 方向是双面的（16.105，2026-10-30）**：claim 时
  经 relay signal（自有 AbortController 转发宿主 abort）把原请求同时转发给原始入口，
  web 端出同款卡，两端先答先得——web 赢 → `on{Approval,Question}Resolved` 退休
  Discord 控件；Discord 赢 → `relay.abort()` 收口 web 等待。宿主归一化事实（真机
  核实 0.2.1-rc.3）：审批 `request` 把无答题者/异常 **resolve `'unavailable'`**（仅
  `allowed-once`/`rejected` 裁决；policy=`never` 时宿主短路 resolve `'rejected'`，
  web 腿即时赢——绑定会话的 Discord 审批按钮闪现即灰，符合宿主策略语义）；提问无
  答题者 reject `NO_PROVIDER`（吞掉）。claim 路径现在也走真实入口 → 审批 ask/decided
  审计对开始落盘（旧判例"补丁路径不写审计对"作废）。passthrough 方向（ask 发出后才
  绑定，Discord 永不可见）保持现状——2026-10-26 决策，issue #11 记录。
  **claim 有可渲染前提（16.107，2026-11-07）**：question store 的 fail-closed 拒收
  边界（≤5 问 / ≤24 选项 / 标签 ≤100 字符；最初还有"每题必有 options"和 25 选项，
  其中"每题必有 options"已被 **16.108** 取消、选项上限同批收窄到 24——宿主工具
  schema 里 options 可选、web 端出文本输入，无选项开放题是合法且高频的 ask 形态）
  在 claim **之前**由 `questionBoundsError()`/`questionItemsOf()` 预检（与 `open()`
  共用同一纯函数，结构上不可漂移），不可渲染批次整体 passthrough + 线程投一条
  `questionWebOnlyNotice` 双语系统行——判例来源 issue #12：claim 后拒收 = 活的宿主
  Promise 搁浅（无控件/无 store 记录/sweep 不可见，legacy 模式永续 typing）。兜底：
  open 拒收若因漂移再现，直调 cancelPort 取消所属 turn（拒收无记录，abandon 的
  claim 路径无从工作），`discord_question_open_failed` warn 级。
  **16.108 修订（2026-11-07，参考 kimaki questions.ts）**：无选项开放题转正为
  **可渲染**——单选项 select（唯一选项 "Type your answer"，value 复用
  `CUSTOM_ANSWER_VALUE`）→ 现有 custom-text modal → `{selected: [], custom}`，
  modal 路由与 draft 校验天然 option-agnostic，零新 wire 概念；`options-required`
  拒收类删除，deflection 退守纯硬边界（>5 问 / >24 选项 / 标签 >100）。**Other
  槽位判例**：渲染器恒追加 custom 选项 → store 上限必须是 **24**（25 会 26 溢出
  撞 Discord 50035，twin 测不出——kimaki `MAX_OPTIONS = 24 // one is Other` 同款）
  **16.109 修订（2026-11-07，真机回归）**：MODAL callback（type 9）的 `data.title`
  是**必填**（1–45 字符）——wire 层自 Phase 3 起一直没发它，Discord 回 400 并把整个
  交互丢弃，客户端表现是 select 点下去毫无反应（无 ephemeral 报错、无日志）。
  16.108 把开放题整条路押在 modal 上之后，这个洞从"几乎没人点 Other"变成 100% 必现。
  `ModalDescriptor.title` 一直算好了却没人转发，单测也只断言 descriptor、不查 wire。
  两处围栏缺一不可：wire 上补 `title`，值侧过 45 字符**单行**限制（`modalLine()`：
  折叠空白 + 45 截断，空文本退 `Your answer`），text-input `label` 走同一函数
  （同样 45 上限，之前直接用原始 header）。twin 只校验 40060（重复 ack），不做表单
  校验 → **wire 形状必须在 twin 测试里显式断言**（`data.title`），否则"测不出"重演。
  **真机验证（2026-11-07，web-test @ Bot Test Server）**：0.6.7 基线上无选项题渲染成
  "Type your answer"，点选后**无弹窗、无日志**（静默丢弃，与 issue #12 症状一致）；
  换本地修复构建后弹窗正常（标题即模型的问题）。驱动脚本 `scripts/devtools-cdp-ask.mjs`
  （`--expect modal|silent`、`--thread` 复用已渲染控件、`--pre` 先勾选项、`--answer`
  走 modal 提交）。**真机三段判例（这轮全踩到了，缺一段就会误判"通过"）**：
  1. **modal 提交只写 draft，不会结算批次**。`renderQuestionControls` 只要五行预算够就
     追加 "Submit answers" 行，用户不点它 `question` 就一直 pending、turn 永远不回来。
     只验到"弹窗出现 + modal recorded"等于什么都没验——真机头四轮全部停在这里。
  2. **别用线程文案当"已作答"的证据**。问题文案本身写着"answers stay editable until
     you submit"，任何 `/answer|提交/` 匹配都会把它当确认，`check()` 恒真。可靠信号只有
     两个：wire 上 `control.disabled === true`（retire），以及**答题后宿主在同线程发出
     新消息**（会话真的被接上）。
  3. **retire 的控件 `aria-disabled="true"`**，点它同样无反应，与 400 丢弃外观相同；
     多选 select 勾选后弹层**不自动关闭**，交互要等弹层关闭才发出，脚本必须补一次
     "点外部"（`Input.dispatchMouseEvent`）。
  补齐后的闭环：无选项题与"多选 + 先勾 A 再选 Other"两条链路均 PASS——弹窗出现 →
  提交行 → 控件全 disable → 宿主复述"你选中的是「写代码」，补充文本是「…」"。
  **16.110 修订（2026-11-07）**：多选 + Other 会**丢掉同批勾选**——`handleModalSubmit`
  硬编码 `selected: []` 且 `setDraft` 整条覆盖 draft，勾了 A、B 再选 Other 写 C 只剩 C。
  Kimaki 判例（`otherPicks: Map<formID:key, labels>`）：开 modal 前把同一 submission 里的
  非 custom 值记进 **registry context**（`otherPicks`，与 `questionId` 同级，仍走 opaque
  custom_id 不上 wire），modal submit 时 `selected: [...otherPicks]`。单选取 Other 时
  filter 后天然为空数组，无需分支。伪造的 picks 仍受 `validateDraftAnswer` 的 label
  集合校验兜底，绕不过去。**版本锚点**：16.108 = 0.6.7；16.109 + 16.110 同船
  发 **0.6.8**（issue #12 的修复就在这条船上）
- 权限预设三档 `read-only` / `workspace-write` / `danger-full-access`（沙箱+审批
  捆绑）。读 = `permissionPresets.catalog()` + `observeSession` 的 permissions
  投影 `{currentValue}`；写 = 宿主唯一认可的 `/permission` 命令路径：
  `resolveAgent(sessionId)` → `{agent}`（opaque）→ `commands.execute(agent,
  '/permission <name>', [], signal)`；命令生命周期自动记 `command/run` +
  `command/done` 审计对，切换产生 durable `permission/preset` 事件（渲染层出系统行）
- 图片 modality 门：`inputModalities` / `MODEL_DOES_NOT_SUPPORT_IMAGES` /
  `RemoteError('session/attachment-invalid')`；settings.yaml `input: [text, image]`
  解锁方式有效（pi-ai 路由用 `input`/`modelOverrides`；DeepSeek 直连
  `llm-deepseek-api-key` 用 `inputModalities`/`models`，且该路由的
  `resolveListedCatalog` 硬编码 `overrides: {}`，不接受 modelOverrides）
- **`session/attachment-invalid` ≠ 「模型不支持图片」（16.114，2026-11-16 真机判例）**：
  `details.reason` 至少有 `MODEL_DOES_NOT_SUPPORT_IMAGES` / `INVALID_IMAGE` /
  `IMAGE_TYPE_MISMATCH` / `IMAGE_TOO_LARGE` / `TOO_MANY_IMAGES` / `IMAGES_TOO_LARGE` /
  `FILE_NOT_STAGED`（见宿主 `dsh-client-ui-conversation/src/client/image-labels.ts`），
  只有第一个该提示改模型，其余都是文件问题。插件曾按 `code` 分流，把 1×1 探针
  PNG 的 `INVALID_IMAGE` 误报成 modality 门，白查了一轮 profile 配置 ——
  现在 `RemoteError.details.reason` 从 `host-face.ts` 透传到组合根并写进 trace。
  `deepseek-official/deepseek-flash`（0.2.2-rc.3）在内置目录与官方 `/models`
  listing 里都声明 `[text, image]`，**不需要 profile 覆盖**；真机图片探针必须用
  正常尺寸素材（256×256），1×1 / 70 B PNG 会被判无效。判据：换真实图能跑通
  + trace 的 `detail` 才是权威，别拿错误码当原因

### settings / Config 模型（0.1.7 profile-backed forms）

- 注册模型 = 插件静态 `Config` schema（`meta.volatile` 字段是免重挂载表单项）；
  `installSection` / `.get(ns)` 已删除；`settings.yaml` 首启自动导入 profile
  文档并改名 `.imported`；`settingsController` remote（describe/update/replace，
  redactSecrets 视图）可用
- 客户端：`ctx.configForms.get<T>(ns)`（`settingsScope` 已删）；`ConfigForm` 与旧
  SettingsScope 协议同构（getSnapshot/subscribe/set/unset）
- volatile 语义：schemastery `.volatile()` 字段以 `Volatile<T>` 到达 apply 的
  config（`.get()` 取不可变快照）；宿主原地推送、纤维零重挂载；ns =
  cordis.patch.yml 行 `id`（我们 = `dsh-discord`）；通知 =
  `settings/document-updated` (ns, revision)（boot 全 ns 洪泛，按 ns 过滤）；
  locale 读 = `settings.describe()` 找 `ns==='locale'` 的 `value.preference`；
  volatile mode 使字段 default 类型变 `Volatile<T>`——schema 常量不能标
  `z<DiscordSettings>` 注解
- **判例（16.106 修订，2026-10-31）：宿主内部包（settings/config-editor/
  app-boot/storage-domain/credentials 等 `@deepseek-ai/dsh-*`）绝不进插件
  dependencies——没有例外**。旧判例"真运行时依赖可保留"作废：0.2.1-rc.5 宿主把
  精确版本兼容门扩展到了 profile 树的插件行，任何被携带的 dsh 内部包副本都会在
  宿主升级后立即禁用自身（见下方 16.106）。运行时值就地内联（先例：
  `credential.ts` 的 branded ref、`state/domain.ts` 的 `defineDomain`/
  `domainTable` 镜像），类型走 devDependencies 的 `import type`；
  `test/packaging.test.ts` 双守卫（dependencies 无 `@deepseek-ai/dsh-*` +
  src 对其只允许 type import）防回归

### 全局态与多 profile（2026-09-24 实测）

- `~/.dsh/sessions`（journal）、`~/.dsh/storages/dsh_discord.json`（三表）跨
  profile 共享——profile 只隔离插件树与配置。凭据**默认**也是全局一份
  （`~/.dsh/.credentials.yaml`），但 `dsh-credentials-local` 支持 `config.path`，
  profile patch 可以指到自己的文件（2026-11-08 起 web-test 就这么做，见
  「测试环境 web-test 清单」）——两套环境因此能用不同 bot 且同时在线
- 同机双宿主：**同 bot token = gateway 互踢**（后连者顶掉前者，且宿主有
  "1006 后零重连"缺陷），三表并发写另有竞争风险；**不同 bot 可以并存**——
  2026-11-08 起正式（桌面端）与测试（web-test）就是两个 bot 同时在线，
  只用 guild 白名单区分流量
- 无效 token 的失败相位：REST 阶段（命令注册）失败时卡片只显示无 hint 的
  disconnected——invalid-token 判定依赖 gateway close 4004（UX 缺口）
- rc.1+ 宿主有**插件精确版本兼容门**。0.2.0 判例（2026-10-06）：本插件
  dependencies 自带的 `dsh-storage-domain@0.1.7-rc.1` 在 0.2.0-rc.2 宿主上被门禁 →
  `storageDomain` 服务缺失 → workspace/sessionController 级联 pending，插件永不激活
  （startError 不会出现——是依赖行先死）。**0.2.1-rc.5 起门禁同样适用于 profile
  树的插件行本身**（`disabling profile plugin row … is incompatible with dsh …`），
  且宿主提供应急豁免：`dsh plugin --profile <p> allow-version <pkg>@<ver>
  --dsh-version <runtime> --accept-risk`（`version-exemptions` 子命令可列出）。
  **16.106（2026-10-31）：适配器 0.6.5+ 不再携带任何 dsh 内部包依赖——门禁从
  结构上无法再被本插件触发**；0.6.1–0.6.4 恰钉 `0.2.1-rc.3`（rc.5+ 宿主上必死，
  升级适配器即修复）；0.6.0 钉 0.2.0-rc.2，0.5.x 钉 0.1.7-rc.1，反向混搭同样被禁。
  **陷阱：手工往 profile `package.json` dependencies 里钉
  `@deepseek-ai/dsh-storage-domain` 做缓解的，修复上线后必须摘除——下一次宿主
  升级它会自己撞门禁**（profile 模板只装 dsh-base+dsh-web-app，storage-domain
  服务由运行时自带，profile 树本不需要这份直接依赖）
- storage-domain 依赖 schemastery `~3.18.4`（0.2.1 线起 `~3.18.5`）——插件 pin
  必须对齐（.pnpm 出现两实例 → 声明发射 TS2742）；0.1.7→0.2.0 的 storage-domain 与
  dsh-credentials **lib 代码逐字节相同**，唯一差异是 peer pin——跨线 bump 是零
  API 风险操作（diff 两个 npm tarball 即可证明）。0.2.0→0.2.1 不再逐字节相同但
  同为低风险（见下方 0.2.1 审计段）
- 0.2.0 宿主会**主动结束 session follow 流**（命令交互后 `follow-end
  aborted=false`，0.1.7 未观察到）：插件 re-arm 重订阅 → snapshot 开窗按
  renderedSeq 水位补投后缀 → turn 后的非 turn 行（如 permission 系统行）会
  重复渲染一次（turn 内容有持久化水位保护不重放）。属"宁重复不丢消息"已接受
  类别；重启后快照不再追加重复
- npm 隔离前缀装 dsh 时，目录里**必须先有 package.json**（`npm init -y`）——
  否则 npm 向上找 monorepo 根的 `workspace:` 协议依赖报 EUNSUPPORTEDPROTOCOL；
  或直接装到 /tmp 下的独立目录（审计脚本就是这么做的）
- CDP 测 Discord **ephemeral 回复不跨标签会话**：新开标签/刷新后旧的 ephemeral
  消息不可见（客户端本地态）。验证含按钮的 ephemeral 流必须命令→确认在同一
  页面会话内完成
- bot token 经聊天/剪贴板转写**会损坏**（实测首段末字符 N↔M 漂移 + secret 段
  缺字符，REST 401）；可靠路径 = 开发者门户 Reset（需 MFA）后**程序化从页面
  DOM 读出**直接落凭据文件。首段 base64 解码应等于 application id，可作快速
  自检

**验证基线**：2026-10-06 dsh 0.2.0-rc.2——适配器 0.6.0-rc.1（storage-domain/
credentials 0.2.0-rc.2 同版矩阵）真机通过（全量激活/卡片/状态 RPC/8 命令注册
与执行/project bind+确认流/@mention 会话+流式渲染+finalize/permission 双向
切换+持久系统行/model show/零重放+后缀补投/guild forget）；审计 **51 OK 全绿**
（0.1.7-rc.1 基线为 49 OK + 2 已知 CHANGED，接触面零漂移）。0.1.7-rc.1 旧基线
见 openspec/changes/archive 的 0.1.7-migration。

**0.2.1-alpha.1 冒烟（2026-10-06）**：API 面 51 OK 零漂移，但依赖门把
`storage-domain@0.2.0-rc.2` 禁用（alpha 内部线已移 0.2.1-alpha.1）→ 同款级联
pending——矩阵预期行为，不发布；等 dsh 0.2.1 进 rc 时发 `0.6.0-alpha.N`/
`-rc.N` 配对。alpha 冒烟必须用**全新空 home**（无凭据 → 不连 gateway，避开
单宿主互踢）。

**0.2.1-rc.2 审计（2026-10-18）**：dist-tags 三线齐动（latest=next=
0.2.1-rc.2，alpha=0.2.1-alpha.5）。审计 **51 OK 全绿**，但一项检查语义已翻转：
`dsh-client-ui-slots` 自 0.2.1 起**离开宿主安装树**（降为 dsh-client-ui-settings
的 type-chain devDependency，不再传递安装），包本身仍发布（0.2.1-rc.2 在册）。
插件只用其类型（`LocaleNamespaceMap` 增补 + `InjectFace`/`PropsLocale`/
`PropsRuntime`/`TranslateNS`），全部仍在且纯增量（`inline?: true`、
`KeyedStandardSource` 可选 member 参）——零代码影响；审计脚本已按版本感知翻转
（≥0.2.1 缺席=正确，查 registry 在册）。依赖矩阵 diff（0.2.0-rc.2→0.2.1-rc.2）：

- storage-domain：核心 API（open/表句柄/domain/changed）不变，仅文档注释；peer
  → dsh-storage 0.2.1-rc.2 + cordis ~4.0.5，deps → schemastery ~3.18.5（**插件
  pin 必须 3.18.4→3.18.5**）+ zod 钉 4.4.3；`./invariant` 导出删除（插件从未用）
- credentials：**语义变化——存储值优先于环境变量**：`set()` 不再因 env 遮蔽而
  拒绝（消除 token 保存的一个失败模式，利好）、`unset()` 后 env 回退重新生效；
  `./invariant` 同删；describe/resolve 面不变，插件 `describeDiscordCredential`
  的 resolve 探针逻辑不受影响
- settings（type 面删除）：`ConfigFormSnapshot.mode`、memory 持久化路径、
  mirror `unavailable` 终态全删——grep 证实插件零引用
- 宿主树内 peer 就位：dsh-storage / dsh-brand 均 0.2.1-rc.2；dsh-invariants
  已从宿主树消失（两包 peer 均已弃用）
- **0.6.1-rc.1 发布配方**：dependencies {dsh-credentials, dsh-storage-domain}
  → 0.2.1-rc.2；devDependencies {cordis→4.0.5, dsh-client-store,
  dsh-client-ui-renderer, dsh-client-ui-settings, dsh-client-ui-slots,
  dsh-settings} → 0.2.1-rc.2；schemastery → 3.18.5；然后全功能真机验证（CDP）

**验证基线（0.2.1-rc.2 线，2026-10-20 真机通过）**：本地构建（deps 0.2.1-rc.2 矩阵）
在隔离 CLI + 一次性 profile `web-021rc2` 上全量通过——插件 running 无 pending、
设置卡片（**Settings → Discord section**，非 Plugins 列表页）含 Connected 状态/
guild 配置/auto-archive/language、adapter.status RPC、8 命令注册与执行
（/guild forget 完整确认流）、/project bind（autocomplete→Confirm bind→commit，
workspace 绑定 #tmp）、@mention 会话创建+projection 流+回复渲染。764/764 测试绿。
typecheck 唯一触点 = 测试 fixture 的 `mode` 字段（settings type 面删除，src 零改动）。

**新判例（2026-10-20 验证踩出）**：

- **token 聊天转写连首段都会漂**：MTU0↔MTQ0（app id 首位数字 5↔4）两次 401；
  secret 段形状不能做有效性判据（新版就是 38 字符）。**先 REST users/@me 验证再落盘**；
  可靠路径不变：门户 Reset 后从页面 DOM 读出（`/tmp/portal-token-read2.mjs` 模式：
  通用 token 正则 + REST 200 + guild 成员校验后才写）
- **隔离 CLI 跑真实 home 的 profile 会从共享 hoisted 根解析 bundles**（`~/.dsh/
  profiles/node_modules`，2026-11-27 核实为 alpha.2 整树）→ 混合树。干净线做法：隔离
  `DSH_HOME`，并拷入真实 `storages/workspace.json`（否则无 workspace 可 bind）
- pnpm 11 `allowBuilds`：install 后 workspace yaml 自动生成占位（"set this to true
  or false"），koffi/node-pty/protobufjs/dsh-subprocess-local/@google/genai 全设 true
  重装；**卡死形态**（0 CPU 无子进程）= `rm -rf node_modules` 重装即愈
- **同 token 双客户端抢 gateway 事件**：bot token 给错（opencode 的 token）时，
  opencode serve 与适配器互踢事件流——表现是命令注册成功但 interaction 永远
  "The application did not respond"。先核对 `users/@me` 的 bot 身份再查别处
- CDP 细节：开发者门户 tab 也在 discord.com 域——锚定 `discord.com/channels/`；
  旧 ephemeral 消息的按钮（"Confirm forget"）在页面会话内一直可点——确认按钮
  必须按精确文案匹配（"Confirm bind"）；mention 自动补全行是 `[role=option]`，
  `^dsh` 前缀匹配（`\bdsh\b` 会因 "dshdsh#0905" 无词边界而漏）；`<@&id>` = 角色
  mention（@DSH 是角色不是 bot），REST 拉原始消息看 mentions 数组是权威判定

**验证基线（0.2.1-rc.5 线，2026-10-31 真机通过；0.6.5-rc.1 = 去依赖版）**：
真 guild（1517134847850709032，token = app 1541450442419081316）上
`real-machine-full.sh` 5/6 阶段过 + mention E2E 以 REST 证据人工判过：smoke 9/9
（identity/9 命令注册/D1 权限/probe nonce）、ack ×3 ~300ms、bind 交互半程
（autocomplete→confirm 到达宿主；commit 因 #temp 为 bot 不可读私有频道被
deny-first 正确拒绝——**换可读频道才能验 channel_bindings 真写入**）、
mention 全链（线程+head embed+工具行+finalize 成文、turn 完成、
thread binding + intent 落盘）。设置卡片（Settings→Discord）：guild 白名单
（已覆盖标记）+ 自动归档四档 + Bot 语言三选 + Feedback/保存。**UI 工作区与会话
列表恢复**（原始故障症状解除）。去依赖修复面本身另由：隔离空 home 冒烟
（零门禁/零 pending/插件全量激活）+ 审计 51 OK + 打包守卫 + 漂移矩阵 +
825/825 twin 覆盖。

**新判例（2026-10-31 验证踩出，两条 follow-up 不阻塞发版）**：

- **gateway close 1006 后 40 分钟零重连**（08:30 前的宿主实例）：desktop App 短暂
  重启（同 token 互踢）后适配器只记录一次 close、其后无任何重连/reconcile trace，
  probe 消息无反应——重启宿主即恢复。与旧判例"重连+READY reconcile 自愈"矛盾，
  需复现定性（怀疑重连退避/纤维卡死）；0.6.5-rc.1 未改 gateway 代码，非本次回归
- **`discord_ack_failed: rejected` ×3**：与 slash/component dispatch 一一对应但
  交互功能全部成功（回复可见、bind 确认完成）——疑似良性（重复/过期 token 的
  ack 被 Discord 拒）但 **trace 只打 outcome 不带 status/error.code，无从精判**；
  follow-up = 补 trace 细节后复现分类。旧基线（rc.3 宿主）trace hygiene 全绿，
  此信号为 rc.5 宿主线新出现
- 套件校准坑：`devtools-cdp-mention.mjs` bot 消息过滤**钉死测试 app id**
  （1550676723773739048）——换 guild 跑必假阴性；套件默认 GUILD/频道全是
  测试 guild 的；`#temp`（真 guild）是私有频道，bot 50001 Missing Access
- 凭据槽换 app 是常态故障源：token 属于哪个 app（REST users/@me）× 命令
  敲在哪个 guild，二者错位 = interaction 永远到不了宿主（"The application did
  not respond"），与适配器无关——先对 app id 再查别的
- 测试宿主端口换 3081 以外时记得同步 `real-machine-full.sh` 的 TRACE 默认值
  与 `devtools-chrome.sh` 的 HOST_URL

**0.2.2-rc.1 审计（2026-11-04，next 通道；0.6.5 起依赖矩阵钉在 0.2.2-rc.1）**：

- 审计 **51 OK 零漂移**；CLI（npm 全局 `/opt/homebrew`）已升 0.2.2-rc.1。注意 npm
  全局升级可能留 `.dsh-XXXX` 临时 bin 链接导致 `dsh` 命令消失——重装同版本即修
- 依赖矩阵 diff（0.2.1-rc.5→0.2.2-rc.1，tarball 级）：**credentials lib 逐字节相同**
  （纯 peer 移动）；storage-domain 核心 API 不变纯增量（`deleteMany` 批删 +
  `unknown-state` 隔离语义，均未用）；**cordis 4.0.5→4.1.0**——类型面内部重构 +
  `LoggerLevel` const enum INFO/WARN 数值互换（插件对 cordis 全部 type-only
  `Context` 导入、零运行时引用，咬不到；新代码若比较 logger 数值级别需警惕）；
  **schemastery 3.18.5→3.19.0 lib 逐字节相同**（纯版本 pin 对齐）；客户端类型包
  全部纯增量（dsh-client-ui-settings 新可选 slot `settings.section.icon` +
  `SettingsSectionIconOwnerProps`，可择机采纳；dsh-settings 内部 fiber 访问适配
  cordis 4.1.0）
- 本地验证：typecheck/lint/build/825 测试全绿 + 隔离空 home 冒烟通过（0.2.2-rc.1
  CLI + 0.6.5 tarball：零门禁/零 pending/插件全量激活，`adapter.status` RPC 200
  返回 `token: unconfigured` 正确信封——cookie 认证链路：先 GET `/?token=` 303
  铸 cookie 再 POST channel 信封）
- **发版记录（0.6.6 stable，2026-11-05）**：原配方写的是 0.6.6-rc.1，实际发
  **stable**——0.6.5→0.6.6 的 lib 代码零变化（仅 devDeps 矩阵/locale meta/详情页
  文档/图标），运行时唯一变化 schemastery 3.18.5→3.19.0 的 lib 逐字节相同，双宿主
  线（0.2.1 latest / 0.2.2 next）审计全绿 + 隔离冒烟双过——零行为风险；且 star
  引流 CTA 的受众在 `latest` 通道，-rc 只上 `next` 到不了下载用户。
- **0.2.2 线真机现状（2026-11-13 更新，欠账已清）**：`real-machine-full.sh`
  **6/6 全功能矩阵已在 0.2.2-rc.2 上跑通**（REST smoke 9/9、ack ×3、bind 流、
  mention E2E 线程→工具行→流式→finalize、trace hygiene 零失败形态），会话/队列/
  中断面一并覆盖——此前停在 0.2.1-rc.5 那次（5/6 阶段 + mention 人工判）的欠账
  就此结清，详见下方「0.2.2-rc.2 审计与真机验证」。0.6.8 的改动面（ask 全链路）
  另在 rc.1 上真机验过（select → 多选勾选 + Other → modal 提交 → 批量整表退场 →
  宿主续跑，每步断言，见 16.109/16.110 的真机块）
- **判例（2026-11-05 真机，desktop auto-update 到 0.2.2-rc.1 后触发）**：0.2.2 的
  插件管理器更新流会**热切换 fiber**（旧 fiber 卸载 → 新 fiber 同进程激活；0.2.1
  是重启制）——插件 `apply()` 里任何 `webServer.register()` **必须返回 disposer**
  （register 的返回值或 `ctx.effect` 包裹），否则卸载残留注册、更新时撞
  `webserver: duplicate exact route "…"` 被拒。dsh-host-webserver 的 register 契约
  （重复抛 + 返回删除器）0.2.1/0.2.2 逐字节相同——泄漏一直在，热更新只是暴露它。
  实例：dsh-3d-model-viewer 0.4.1 的 exact route 无清理 → desktop 上更新被拒，
  0.4.2 返回 disposer 修复；本插件无此问题（installAdapterStatusRpc 走 ctx.effect）
- **Desktop 已 auto-update 到 0.2.2-rc.1（2026-11-05 核实）**——README 配对表的
  "0.2.1 线"表述当时滞后于真实桌面生态；2026-11-08 已把配对表改成
  `0.6.8` / `0.2.2-rc.1`
- **发版记录（0.6.7 stable，2026-11-07）**：16.108 取消"不可渲染就转 web"的
  绕行——无选项开放题改为原生渲染（custom-text modal 承接），同时把选项上限
  收到 24、删掉"每题必有 options"的前置假设。真机基线：web-test @ Bot Test
  Server，无选项题当场出 modal
- **发版记录（0.6.8 stable，2026-11-07）**：修 issue #12——type-9 回调漏发
  `data.title`，Discord 直接 400 丢弃交互（无 modal、无 ephemeral 报错、无日志），
  症状就是"点了没反应"；同时修多选 + Other 把已勾项吞掉。配套 `modalLine()`
  兜住 45 字符上限（旧代码把 raw `question.header` 塞进 label，长标题同样会炸）。
  真机验证走 `scripts/devtools-cdp-ask.mjs`（四条路径：多选 + Other、单选 Other、
  长标题、无选项题），发布后又在 web-test 上装精确版 0.6.8 复验一次——**装发布版
  复验**这一步不能省，twin 只建模 40060，表单校验它一概不测
- **发版记录（0.6.10 stable，2026-11-16）**：16.114 打通线程附件——非图片文本
  文件在 ingress 保留（`NormalizedMessage.files`）、经独立
  `file-collection.ts` 边界（256/512 KiB、严格 UTF-8、CDN allowlist）文本化后
  作为 `text` part 提交，`hasTask` 纳入 files 使纯附件消息不再静默，
  二进制附件与收集失败各有可见提示，`contentHash` 覆盖附件文本，
  `echoRedact` 阻止文件内容回显。真机五组（纯文本 / 纯 txt / 文字+txt /
  1×1 无效 PNG / 256×256 有效 PNG）全通过，93 files / 891 tests。
  **判例**：图片 modality 门本来就是通的，`session/attachment-invalid` 的
  `details.reason` 必须透传后按 reason 分流（详见 16.114 判例条）；
  曾误按 code 报「模型不支持图片」，白查一轮 profile 配置。
  README / plugin-detail 双语、OpenSpec 16.114 与两份 spec 同步

**0.2.2-rc.2 审计与真机验证（2026-11-13，next 通道；CLI 已升 rc.2）**：

- 版本判读：`latest` 仍 = 0.2.2-rc.1（11-04），最新发布 = 0.2.2-rc.2（11-12，
  仅 `next`）。用户确认 CLI 保持 rc.2（例外见「真机测试铁律」），桌面端 App 不动
  （asar 内嵌核心不随全局 CLI 变，仍 0.2.2-rc.1）
- **升级踩坑（新判例）**：PATH 里的 `npm`/`node` 是 WorkBuddy 自带的 22.22.2
  （prefix `~/.workbuddy/binaries/node/versions/22.22.2-6`），而 `dsh` 指向
  `/opt/homebrew/bin/dsh`。直接 `npm i -g` 只装进 WorkBuddy prefix，
  `dsh --version` 纹丝不动 → 必须 `/opt/homebrew/bin/npm i -g
  @deepseek-ai/dsh@<ver>`；误装的副本要卸掉，否则 PATH 里两份 bin 链接。
  rc.1/rc.2 的 engines 都是 `>=24.9.0`，node 22 只报 EBADENGINE（历史如此，
  宿主实跑正常），**不是 rc.2 新增要求**
- 审计 **51 OK 零漂移**（rc.2 与 `--latest` 双线）；依赖矩阵 rc.1→rc.2：内部包
  整体 bump，cordis 4.1.0 / schemastery 3.19.0 不变；sessionController host 面
  10 个方法签名逐字相同、事件帧计数一致；`client.js` 是内部 module-loader 重构
  （src 零引用，插件只经 host-face 服务面）。门禁只查 `engines.dsh` /
  `@deepseek-ai/dsh-*` peer，插件 0.6.11 起自带 `engines.dsh`（peer 仅 cordis ^4.0.3）
- 本地 typecheck / lint / build / **841 测试**全绿；rc.2 CLI + web-test 0.6.8
  实跑：零门禁/零 pending、`adapter.status` RPC 200（`token: configured,
  connection: connected`）、REST smoke 9/9、`real-machine-full.sh` **6 passed /
  0 failed**（ack 305/299/287ms）
- **rc.2 那次不发版（2026-11-13 用户确认）**：运行时代码零变化，0.6.5+ 去依赖化
  后 patch 级宿主 bump 不再触发门禁；配对表只做文档同步（README 双语），不产空
  版本。发版触发条件 = 审计出现 MISSING/CHANGED、插件自身功能/修复、或宿主跨
  minor 线需重钉 devDeps 矩阵（**2026-11-14 因 issue #17 运行时修复命中第一条，
  已发 0.6.9**）

**0.2.2-rc.3 审计与跟随（2026-11-14，next 通道；CLI 已升 rc.3）**：

- dist-tags：`latest` 仍 rc.1、`next` = rc.3（11-13）。审计 rc.3 与 `--latest`
  双线 **51 OK 零漂移**；宿主内部包整体 rc.1→rc.3，cordis 4.1.0 /
  schemastery 3.19.0 不变
- **跟随配方（16.112，2026-11-14，addo）**：devDependencies 7 个 dsh 类型包
  rc.1 → rc.3，`zod` 由 `^4.4.3` 精确钉 **4.6.6**。判例：**宿主自 0.2.2-rc.2
  起把 zod 从 4.4.3 升到 4.6.6**（rc.1 仍是 4.4.3）；插件不跟随会同时存在两份
  `ZodType`，typecheck/build 报 TS2739「missing validate / validateAsync」
  （`src/state/domain.ts` 的 `domainTable` 类型链）。11-13 只升 CLI 未跟随
  devDeps 故未暴露。spiceflow/twin 自带 4.4.3 不参与类型链，无害
- 本地 typecheck / lint / build / **845 测试**全绿
- 真机（rc.3 CLI + web-test 装本地构建）：`real-machine-full.sh` **5/6**——
  REST smoke 9/9、ack ×3 ~300ms、mention E2E 全链 + trace hygiene 零失败形态
  均过；唯一 bind stage 是**环境幂等**：11-13 矩阵已把 `abctab-internal` 绑定，
  脚本注释本就写明 `UNBOUND_CHANNEL ... it WILL be bound`，冷启动标签的
  autocomplete 又读不到选项 → 非 rc.3 回归。绑定数据面核实 12 条
  channel_bindings / 43 条 thread_bindings 正常加载
- **issue #17 真机专项 PASS**：REST 重命名绑定会话线程 → Discord 真实推
  `type:4` 系统消息（content = 新名字）→ 线程内除该条外零 bot 消息、trace
  增量零 continuation/turn 帧，线程名已还原。注意用 bot token 改名时系统消息
  author 就是 bot，**人改名的场景由单测覆盖**；连续 PATCH 会撞 Discord 429
  （retry_after 可达 ~170s），专项脚本需带重试
- **发版 0.6.9** = 系统消息过滤 + devDeps 矩阵跟随 rc.3 + zod 钉 4.6.6

**0.2.2-rc.5 审计与真机验证（2026-11-20，latest/next 双线对齐；CLI 已升 rc.5）**：

- dist-tags：`latest` / `next` 均已移至 `0.2.2-rc.5`（`alpha` = `0.2.2-alpha.3`）。
  审计 **51 OK / 0 CHANGED / 0 MISSING** 零漂移；依赖矩阵：`cordis 4.1.0`、
  `schemastery 3.19.0`、`dsh-storage-domain` 依赖 `zod 4.6.6` 均与插件一致。
- devDependencies 7 个 `@deepseek-ai/dsh-*` 类型包同步 `0.2.2-rc.3` → `0.2.2-rc.5`；
  本地 typecheck / lint / build / **93 files / 891 tests** 全绿。
- 真机（rc.5 CLI + `web-test` 0.6.10）：零门禁/零 pending，`adapter.status` RPC 200
  （`token: configured, connection: connected`）；`real-machine-full.sh` **5/6**
  （REST smoke 9/9、ack 310/312/295ms、mention E2E 全链 + trace hygiene 零失败形态；
  bind stage 同样是 `abctab-internal` 已绑定的环境幂等，非回归）。
- **不发版（用户确认）**：运行时代码零变化，0.6.5+ 去依赖化后 patch 级宿主升级
  不触发门禁，仅同步 devDeps 与 README 配对表。

**0.2.3-alpha.2 审计与冒烟（2026-11-23，alpha 通道；CLI 已升 alpha.2，用户要求）**：

- dist-tags：`latest` = `next` = `0.2.2-rc.5`，`alpha` = `0.2.3-alpha.2`。审计
  **51 OK——假绿**：发布版 0.6.10 在 alpha.2 上**拒绝激活**（`connection lacks
  'requestRejection'`），审计脚本未覆盖。**审计全绿 ≠ 能激活**，alpha 冒烟不可省
- **破坏点 1（alpha.1 引入；rc.5 仍有）**：`connection.requestRejection` 移除。
  rc.5 的 webServer 无路由鉴权（鉴权是注册方的事 → 插件围栏**必需**）；alpha.1+
  的 `webServer.register` 路由 `auth` 缺省即 `required`，`webserver/authorize` 在
  handler 前拦截（实测未鉴权 401、跨站标记 403，带 cookie 也拒）
- **破坏点 2（陷阱）**：`connection.admit()` **对外部插件不可调**——内部读
  `this.authentication`（`ctx['connection.authentication']`），cordis 服务代理把
  `this.ctx` 绑到**调用方**，未 inject 即抛 `cannot get property
  "connection.authentication" without inject`。症状：已鉴权请求一律 **400 空体**
  （webServer 兜底 catch，warn 不出 stderr）。**别拿 admit 替代**
- **发版 0.6.11 stable + 0.6.12-rc.1（16.115/16.116，2026-11-27；同一构建，分居
  `latest` / `next`）**：探针改 `connection: ['rpc']`；围栏
  `connection.requestRejection?.(request)`；路由显式 `auth: 'required'`；
  `engines.dsh: ^0.2.1-rc.2`（宿主按 `includePrerelease` 求值，`<0.3.0` 挡不住 0.3
  alpha，须用 caret；不满足时 `dsh plugin add` 直接拒绝并回滚）。93 files / 896
  tests。复验：rc.5 真机 bind/mention/ask PASS，alpha.2 套件 5/6 + 设置卡片；门禁
  正反对照双线通过
- **真机（2026-11-23，alpha.2 CLI + `web-test` 装补丁构建，测后已还原）**：
  `real-machine-full.sh` **5/6**，与 rc.5 基线一致（REST 9/9、ack ~300ms、mention
  全链 + trace 零失败；bind 段仍是 `abctab-internal` 已绑定的环境幂等）。补测均
  PASS：开放题、多选 + Other（合并语义成立）、单选普通选项、**审批**（Allow
  once → `allowed-once` → 命令执行 → 按钮退休）。未验：图片附件
- **真机判例**：① 指向线程 `1574016375746199585` 的 `50001` 是**正式 bot** 的
  绑定（三表跨 profile 共享），非回归；②「Waiting for approval…」状态行在提问
  挂起时也会出现（`setApprovalWait` 共用）；③ `ask.mjs --pre` 只适用多选、
  `--entry` 须完整标签、`--expect silent` 不按提交行，`ack.mjs` 吃 `.`；④ `web-test` 的 `dsh-subagent-acp@0.2.2-rc.5` 被 alpha 版本门拒载，非本插件
- **构建期钉版**：跟随 alpha 线时 schemastery 须 `3.19.0` → `3.20.0-alpha.1`，
  否则 `pnpm build` 报 TS2742（typecheck 过、build 才暴露）；devDeps 7 包 → `0.2.3-alpha.2`、cordis → `4.2.0-alpha.1` 后 typecheck / lint / **93
  files / 891 tests** 全绿，`zod 4.6.6` 不变
- **桌面 App 已 auto-update 到 0.2.3-alpha.2（2026-11-23）**：desktop profile 曾是
  发布版 0.6.10（同代码必撞同一探针）；经用户授权用 `plugin_manager
  install_bundle` 热装本地包，发布后换回 npm `0.6.11-rc.1`，fiber active、无需重启。
  **依赖别留 /tmp**（重启即清）
- **Node**：alpha 起 `engines.node = ^24.22.3 || >=26.13.1`；本机 v26.0.0 偏低，
  仅 EBADENGINE 警告、宿主能启动；Node 未升级
- upgrade guide（rc.5 → alpha.2）各项：插件零引用

**0.2.3-alpha.3 审计与真机验证（2026-12-01，alpha 通道；CLI 已升 alpha.3，用户要求；issue #19）**：

- dist-tags：`latest` = `next` = `0.2.2-rc.5`，`alpha` = `0.2.3-alpha.3`。CI 审计触发
  issue #19（52 OK / 1 CHANGED / 0 MISSING）：唯一变动为 `dsh-client-ui-slots` 重新
  回到宿主安装树——`dsh-web-app@0.2.3-alpha.3` 重新将其列为直接依赖，且该包新增
  `immediately: true` 的 client 入口；`ctx.slots`（`SlotRegistry`）仍由
  `dsh-client-ui-renderer` 持有，`LocaleNamespaceMap` 等契约兼容。审计脚本已按三段
  世代（`<0.2.1` 树内 / `0.2.1..0.2.3-alpha.2` 仅 registry / `>=0.2.3-alpha.3`
  `dsh-web-app` 直接依赖）同步更新，双线（`0.2.3-alpha.3` 与 `--latest`）均恢复
  **53 OK 全绿**
- 宿主树核心依赖：`cordis 4.2.0-alpha.2`、`schemastery 3.20.0-alpha.2`、`zod 4.6.6`；
  运行时零破坏点，不发版（仅更新审计脚本与本文档）
- 真机（`0.2.3-alpha.3` CLI + `web-test` 装发布版 `0.6.12-rc.1`，Bot Test Server）：
  零门禁/零 pending（仅无关插件 `dsh-subagent-acp@0.2.2-rc.5` 被版本门拒载）；
  `adapter.status` RPC 未鉴权 `401`、cookie 鉴权 `200`（`token: configured,
  connection: connected`）；CDP 验 Settings → Discord 设置卡片正常挂载并显示
  `Connected` 与白名单、`Runtime/Log errors: []`；REST smoke 9/9；slash ack
  （`/model show` 296ms、`/project list` 317ms、`/queue list` 310ms、
  `/permission show` 307ms、`/model select` 306ms）；`/model select` 三段交互级联
  菜单（Provider → Model → Reasoning）切模型 PASS；`devtools-cdp-mention.mjs`
  全链（线程 → `⚙️ 1 tool calls this turn ✓ (Shell ×1)` → 流式 → finalize + trace
  零失败）PASS；`devtools-cdp-ask.mjs` 开放题全链（select → modal 弹出与提交 →
  Submit → 控件全 disable → 宿主续跑复述 + trace 零失败）PASS；`project bind`
  段同为 `abctab-internal` 已绑定的环境幂等
- 环境侧注：`web-test` 原默认模型 `zai-coding-cn/glm-5.4` 先因未设思考档位返回上游
  400（code `1210`），设 `low` 后返回上游 429（code `1113` 余额不足）；通过
  `/model select` 切至 `deepseek-official/deepseek-flash` 完成全链验证

**0.2.3-alpha.4 审计、适配与真机验证（2026-12-07，alpha 通道；CLI 已升 alpha.4；issue #20）**：

- dist-tags：`latest` = `next` = `0.2.2-rc.5`，`alpha` = `0.2.3-alpha.4`。CI 审计触发
  issue #20（52 OK / 0 CHANGED / 1 MISSING）：**破坏点**为 `sessionController.modelCatalog()`
  从 `dsh-api-session-controller` 移除，迁移至 `@deepseek-ai/dsh-api-settings-controller`
  注册的新 Cordis 服务 **`modelController.catalog()`**（namespace `models`，RPC
  `models/catalog`，返回值 `{default, routableProviders, groups, failures}` 与旧版一致，
  模型项新增可选展示字段 `badge`）。发布版 `0.6.11` / `0.6.12-rc.1` 的启动探针硬性要求
  `sessionController.modelCatalog` → 在 `0.2.3-alpha.4` 上拒绝激活
- **双代际适配（16.117，2026-12-07）**：
  - Cordis 4.x `inject` 无可选依赖语法，`modelController` 不可写入必需 `inject`（否则
    `<=0.2.3-alpha.3` 永挂 pending）；通过 `ctx.get('modelController')` 按需读取
  - `src/startup.ts` 将 `modelCatalog` 移出 `sessionController` 固定列表，改为跨代 OR
    契约校验：`sessionController.modelCatalog` 或 `modelController.catalog` 至少存在其一
  - `src/dsh/host-face.ts` 的 `resolveHostFace()` 挂载懒解析 `modelController`，`sessionModels()`
    优先调用 `modelController.catalog()`、回退 `session.modelCatalog()`
  - `scripts/host-surface-audit.sh` 拆分 2b 节按版本分代校验（`>=0.2.3-alpha.4` 55 OK /
    `<=0.2.3-alpha.3` 53 OK，双线全绿）
- 宿主树核心依赖：`cordis 4.2.0-alpha.3`、`schemastery 3.20.0-alpha.3`、`zod 4.6.6`
- 本地检查：`pnpm build` / `typecheck` / `lint` / **94 files / 905 tests** 全绿
- 真机（`0.2.3-alpha.4` CLI + `web-test` 装本地修复 tarball，Bot Test Server）：
  - 零门禁/零 pending 激活，启动瞬间 `ctx.get('modelController')` 已就绪
  - `bash scripts/real-machine-full.sh` **8 passed / 0 failed**（RPC 401/200 + Web
    Settings → Discord 卡片零报错、REST smoke 9/9、ack 297/294/296ms、幂等 bind、
    mention E2E 线程 `1579376564955648193` + finalize、ask modal E2E 线程
    `1579376726226501633` 弹窗→提交→退休→续跑 + trace 零失败）
  - 绑定线程 `1579376726226501633` 内专项验证 `modelController.catalog()`：`/model show`
    287ms 返回 `Current model: deepseek-official/deepseek-flash · Available providers: 4`；
    `/model select` 288ms 正常弹出 `Select a provider` 交互选择器
- **插件列表显示名/描述/图标（`locale/` meta 约定）**：宿主 `dsh-app-boot` 的
  `readPluginMeta`（`pluginPackages.metaOf`）不执行插件代码、只读静态资源——
  标题回退链 = `locale/<lang>.json` 的 `meta.title` → package.json `name` →
  模块名（**不配 locale 就显示裸包名**）；描述 = `meta.description` →
  package.json `description`；图标 = package.json `icon` 字段（相对路径，
  SVG/PNG/JPEG/WebP ≤256KiB，base64 data URL）。约束：`en.json` 是锚点，同目录
  每个 `*.json` 文件名必须是语言 id（`LANGUAGE_ID` 正则）、须在 exports 放行
  `./locale/*.json` 且进 tarball `files`（先例：dsh-turn-toc；本插件 0.6.5+
  已配 `locale/{zh,en}.json` + `icon.svg`）
- **插件详情页富文本（`meta.detail`，`dsh-plugin-detail` 包）**：详情页文档选择
  = `locale/<lang>.json` 的 `meta.detail`（包内相对 `.md`/`.markdown` 路径）沿
  语言链（如 zh-CN→zh→en）取第一个声明者；**没声明才回退 README**
  （README.md→readme.md→… 顺序）——不声明时详情页就是整页大 README。渲染约束
  （`DetailDocument`/`MarkdownText`）：raw HTML 略过、**相对链接退化为纯文本**、
  绝对 http(s) 链接是真实外链锚点、绝对 http(s) 图片与包内相对图片可用
  （shields.io 徽章 OK，`[![Star](badge)](repo)` 可点）；YAML front matter 被
  剥掉；上限 = 文档 1MiB / 图片 5MiB；未安装态（marketplace）从 npm file CDN
  读同一份文档 → 详情文档必须进 tarball。读取不走 exports/ESM 解析（fs/CDN
  直读），无需 exports 条目。本插件已配 `docs/plugin-detail.{zh,en}.md`
  （含 star 引流 CTA），验证法 = 隔离 profile 里 import 宿主
  `dsh-plugin-detail` 的 `readPackageDocument(localFiles(dir, ver), '',
  languageChain(lang), …)` 断言 origin=locale

## 测试与联调约定

### 真机测试铁律（2026-11-07 定稿，违反即重来）

- **CLI = latest 稳定**：`npm view @deepseek-ai/dsh dist-tags` 的 `latest` 对齐
  `dsh --version`；不追 alpha/next（除非明确要求）
- **当前例外（2026-12-07，用户要求）**：为验证 `0.2.3-alpha.4`，CLI **在
  alpha.4**，不与 `latest`（rc.5）对齐。alpha.4 上须用含 16.117 修复的构建（`0.6.11` /
  `0.6.12-rc.1` 因缺少 `sessionController.modelCatalog` 拒活）；
  node v26.0.0 低于 alpha engines（仅警告）。回基线：`/opt/homebrew/bin/npm i -g
  @deepseek-ai/dsh@0.2.2-rc.5`
- **环境三件套**：CLI 宿主 + `web-test` profile + 调试 Chrome（9222）；测试
  guild = **Bot Test Server**（1562450757805146123），bot = **DSH Test**
  （app 1550676723773739048）；token 读 profile 自己的凭据文件（见下节清单），
  先 REST `users/@me` 验 app id 再用
- **绝不碰 desktop profile**：desktop 是日用宿主（App 正在跑，改前先确认；
  它的 patch/插件目录/凭据一律不动；验证结束恢复 App 运行态）。例外须用户明示
  授权（2026-11-23 热装补丁包一次；`plugin_manager` 可免停宿主）
- **控制变量**：先装 npm **发布版**（精确版本号）验证配置基线（白名单/
  绑定频道/命令注册），基线通过后才换本地修复构建对比测试
- **凭据按 profile 隔离**：web-test 指自己的凭据文件，桌面端用全局那份，两套
  bot 可同时在线、无需切换（配方见下节）；测完**不需要**还原槽位，但**装完
  插件/换过 token 都要重启宿主**才算数
- **别起独立 gateway 探针**：同 token identify 会踢掉宿主会话（1006），
  且宿主有"1006 后零重连"已知缺陷（10-31 判例）；需要旁证时先停宿主
- **只配 allowedGuildIds ≠ 能用（2026-11-07 判例）**：消息路径不带
  permissions 位（`isGuildOwner`/member.permissions 只有 interaction 才有）——
  缺 `memberUserIds`/`hostOperatorUserIds` 时 mention 被 deny-first 静默拒
  （no-grant），slash 却照常工作（自带 member.permissions）→ 极易误判为
  gateway/投递问题；且 `discord_dispatch_rejected` warn 走 host logger，
  **不出现在 CLI stderr**——定位手段 = gateway/compose 临时 console.error
  仪表（验完即撤）。白名单配置 = guild 白名单 + 成员授权两项，缺一不可

### 测试环境 web-test 清单（2026-11-08 定稿）

正式与测试共用一台机器，靠 **profile + 独立凭据文件 + guild 白名单** 三件套隔离。
桌面端（App）是正式环境，web-test 是插件的测试环境，两者可同时在线。

| 项 | 正式 | 测试 |
|---|---|---|
| 宿主 | DSH 桌面端 App（`/Applications/DeepSeek Harness.app`） | `dsh --profile web-test --port 3081` |
| profile | `~/.dsh/profiles/desktop` | `~/.dsh/profiles/web-test` |
| guild | `Agents Hub` 1517134847850709032 | `Bot Test Server` 1562450757805146123 |
| bot | `dsh` 1541450442419081316 | `DSH Test` 1550676723773739048 |
| 凭据文件 | `~/.dsh/.credentials.yaml`（全局默认） | `~/.dsh/profiles/web-test/.credentials.yaml` |

**为什么必须分文件**：插件在 `src/credential.ts` 硬编码 `DSH_DISCORD_BOT_TOKEN`，
dsh-credentials 又是 store 优先、env 只兜底 → 单槽时两个环境互相覆盖，谁写谁生效
（2026-11-08 事故就是这么把桌面端弄哑的）。`dsh-credentials-local` 的
`resolveSpec` 支持 `config.path`，profile patch 可按 id 定向覆盖：

```yaml
# ~/.dsh/profiles/web-test/cordis.patch.yml（追加在数组末尾）
- id: credentials
  config:
    path: /Users/addo/.dsh/profiles/web-test/.credentials.yaml
```

profile 凭据文件 = 全局文件的副本 + **只替换** `DSH_DISCORD_BOT_TOKEN`，权限必须
`600`（provider 拒绝 group/other 可读的凭据文档，这是硬校验）。

日常操作：

```sh
# 装/换插件版本（一律精确版本号，装完核对 node_modules 里的 version）
dsh plugin --profile web-test rm @addozhang/dsh-discord
dsh plugin --profile web-test add @addozhang/dsh-discord@0.6.8

# 起测试宿主（trace 单独一个文件，便于脚本只扫本轮增量）
DSH_DISCORD_TRACE=1 dsh --profile web-test --no-open --port 3081 >> /tmp/web-test.log 2>&1

# 真机驱动：token 读 profile 那份，不是全局那份
DISCORD_BOT_TOKEN=$(grep -m1 DSH_DISCORD_BOT_TOKEN ~/.dsh/profiles/web-test/.credentials.yaml \
  | sed -E 's/^[^:]*: *//; s/^["'"'"']//; s/["'"'"']$//') \
  node scripts/devtools-cdp-ask.mjs "用工具问我 1 个开放式问题" \
    --channel 1562614126172184586 --answer "…" --expect modal --trace /tmp/web-test.log
```

- 换 token / 装插件后**必须重启宿主**（凭据与插件树都是启动时读入）
- 回滚隔离：删掉 patch 末尾那段 `id: credentials` 覆盖，web-test 即回到全局槽
- **provider 配置（2026-11-25）**：patch 的 `llm-pi-ai`（zai-coding-cn、quotamux）与
  `agent-default-model`（glm-5.4）两行自 desktop 同步，桌面改后需手动再同步；凭据的
  provider refs 两边相同，**不同步** Discord token 与远程连接会话密钥
- 排查「Discord 完全没反应」的顺序：`users/@me` 看身份 → `users/@me/guilds`
  比 `allowedGuildIds` → 宿主是否重启过 → 最后才怀疑插件逻辑

### 测试纪律

- 行为变更先写失败测试（RED→GREEN）；wire 形状走 twin E2E，
  纯逻辑走模块单测
- twin（discord-digital-twin）**不建模 Discord 表单校验**——nonce 长度这类
  wire 约束 twin 测不出来；wire 契约改动必须真机验证一次
- twin 的 `waitForMessage` 扫频道全量历史：测试谓词必须跨用例唯一
- 失败路径的日志必须可观测：失败形态事件升 warn（默认级别可见）

### CDP 驱动真机（rc 级验证要求）

- Chrome 带 `--remote-debugging-port=9222`；CDP 键盘事件需要页面焦点
  （`Emulation.setFocusEmulationEnabled` + `Page.bringToFront`）；`Input.insertText`
  能插入文本但 Discord 斜杠命令检测需逐键 keyDown；命令菜单的过滤与分组标签
  （dsh 分组）可点击
- 不要用 DOM API 清空 Slate 编辑器（内部模型脱同步，后续行为诡异）——整页
  reload 重置
- Discord 消息列表虚拟化：视口不在直播沿时新消息不进 DOM，读尾部前先滚到底
- REST 可替代部分 UI 验证：guild commands 列表、频道消息尾读（带 bot token）

## 已知陷阱（本仓库真实发生过）

- `dsh plugin add` 对同名 tarball 可能是空操作（pnpm "added 0"）——重装必须先
  `rm` 再 `add`，并 diff 校验安装副本
- `dsh plugin add pkg@dist-tag` 可能解析到过期缓存版本——发版后一律用**精确
  版本号**安装，装完核对 node_modules 里的 version 字段
- **发布被 Rekor 409 打断不是发版失败**（v0.6.8 实测）：npm 打印
  `TLOG_CREATE_ENTRY_ERROR / an equivalent entry already exists in the
  transparency log` 时，是签名 POST 的响应丢了、客户端重传被当成重复条目
  （上游 npm/cli#10078、sigstore-js#1708，npm 未启用 `fetchOnConflict`），
  **tarball 根本没进 registry**。判定顺序：先 `npm view pkg@ver` 确认 404，
  再直接 `gh run rerun <id> --failed`——前两次 409、第三次 6 秒发布成功，
  无需改版本号或改代码
- **发布成功 ≠ 立刻可查**：registry 元数据写入有异步延迟（v0.6.8 约 60 秒），
  `npm view` 在这段时间报 404。别据此判定失败并急着重发/跳版本；
  轮询 `https://registry.npmjs.org/<pkg>/<ver>` 到 200 为准
- compose 后 `lib/` 与源码可能不同步：`pnpm pack` 前必须 `pnpm build`
- `exactOptionalPropertyTypes` 开启：可选属性不能显式赋 `undefined`
- eslint：async 函数无 await（桩函数用 `() => Promise.resolve(...)`）、
  `no-unnecessary-condition` 对窄化后的联合类型敏感
- 冒烟 profile 运维：pnpm 11 `allowBuilds` 门会拦 `koffi`（profile 的
  pnpm-workspace.yaml 设 `koffi: true`）；中断的 add 留 `package.json.lock`
  僵尸（删锁重试；重跑 add 不补登记 bundle 列表，按 README 手动登记）；
  `@deepseek-ai/dsh-web-app` npm `latest` 是死版本——精确版本号安装
- 部署目标是 `~/.dsh/profiles/web-test`（旧测试 profile `web` 停在 0.6.5，别再
  往里装）；凭据默认在 `~/.dsh/.credentials.yaml`
  （全局共享，勿打印；可按 profile 覆盖，见测试环境清单）；一次性 profile 用完清理
- **正式 / 测试两套环境靠 profile 级凭据隔离**（2026-11-08 起）：配方与清单见
  「测试与联调约定 → 测试环境 web-test 清单」。一句话版本：web-test 的 patch 里把
  `id: credentials` 的 `path` 指到 `~/.dsh/profiles/web-test/.credentials.yaml`
  （600，全局文件副本 + 只换 discord token），桌面端继续用全局那份
- **凭据是启动时读进内存的，换 token 必须重启宿主**（桌面端人工重启：
  `open -a` 在自动化 shell 里静默失败，要用 Finder 的 AppleScript 或让用户点）
- 事故存档（2026-11-08）：凭据隔离前测试覆盖了全局槽位又忘还原 → 桌面端连的是
  测试 bot（不在用户服务器）→「Discord 完全没反应」。排查顺序见上

### Desktop 形态（2026-10-06 实测本机 /Applications/DeepSeek Harness.app）

- Desktop = Electron 壳（`app.asar` 内嵌 dsh 核心 + web app）+ `Resources/runtime`
  工具链（node/pnpm/python，boot 时装进 `~/.dsh/dsh-runtimes/dsh-primary-runtime`）。
  `desktop-host` 直接 `import { runProfile } from '@deepseek-ai/dsh/profile-boot'`——
  **与 CLI 完全同一条 profile-boot 管线**，固定启 `~/.dsh/profiles/desktop`
- **App 版本号 == 内嵌 dsh 核心版本**（monorepo 同 tag 发版；2026-10-21 本机实测
  0.2.1-rc.2 = 核心 0.2.1-rc.2——App 已从 10-06 的 0.1.7-rc.2 静默 auto-update 过，
  印证"更新会静默换核心线"；desktop profile 已装适配器 0.6.1-rc.1 且 patch 里
  `enabled: true`）→ 兼容性判断直接按 desktop 版本对照适配器矩阵，无需拆包
- 不走 npm（`@deepseek-ai/dsh-desktop` E404）；分发 = electron-updater generic
  feed（`https://download.deepseek.com/dsh-desk/feeds/<plat>/`，channel nightly）
  + 下载页。**auto-update 会静默换核心线**——desktop 用户可能在 App 更新后
  突然撞依赖门（表现为适配器行 pending），README 配对表是唯一防线
- 插件安装面不变：`dsh plugin --profile desktop add …`（desktop-host cli.ts
  即"带 Desktop 打包包管理器的普通 CLI"）；desktop profile 的 bundle 组成与
  web 相同（dsh-base + dsh-web-app + 插件）
- **Desktop 验证法**（desktop 发新版后）：
  1. 读版本：`plutil -p '/Applications/DeepSeek Harness.app/Contents/Info.plist'
     | grep ShortVersion` → 对照矩阵选适配器线（0.1.7→0.5.x，0.2.0→0.6.0，
     0.2.1→0.6.1+）
  2. API 面照跑 `host-surface-audit.sh <同版本号>`——desktop 核心就是同名
     npm 包，审计直接适用
  3. 冒烟：desktop profile 装对应适配器 → `open -a 'DeepSeek Harness' --args
     --remote-debugging-port=9223`（Electron 吃 Chrome 开关）→ **同一套 CDP
     脚本**驱动桌面窗口验证卡片/设置表单（窗口即 web app）；gateway/命令走
     REST + trace 同 CLI 流程
  4. **同 token 才是红线**：desktop profile 与 web profile 同用 `~/.dsh`（三表共享，
     凭据默认也共享）——**同一个 bot token 起两个宿主 = gateway 互踢 + 三表并发写**。
     自 2026-11-08 起凭据可按 profile 隔离，于是"两个 profile 各用各的 bot"合法且
     已在正式/测试上常态运行；仍禁止的是同一 token 双启（互踢后宿主还有"1006 后
     零重连"缺陷）。验证要求因此从"只允许一个 profile 启用插件"放宽为
     "两个都启用时必须 bot 不同 + guild 白名单不重叠"

## dsh 官方版本升级 playbook

### 检测（每次 dsh 发版后 30 秒）

```sh
npm view @deepseek-ai/dsh dist-tags --json       # 看 alpha/next/latest 哪个动了
scripts/host-surface-audit.sh                     # 审计 alpha（默认）
scripts/host-surface-audit.sh --latest            # 审计 stable
```

脚本输出三色报告（✓ OK / ⚠ CHANGED / ✗ MISSING）；exit 0 = 不用动，exit 1 = 需要跟进。

### 分级响应

| dsh 通道 | 动作 | 发布 |
|---|---|---|
| alpha | 跑审计脚本 + 本地装 profile 冒烟 | 不发布；破坏点记 AGENTS.md |
| rc/next | 审计 + 全功能真机验证（CDP 驱动 Discord） | 发对应 `-rc.N`（CI 自动 `--tag next`） |
| latest（stable） | 全量验证 | 发正式版，依赖去 alpha 钉 stable |

### 已固化的规则（0.1.6 迁移踩出来的）

- **宿主接触面只允许出现在 3 个文件**：`src/dsh/host-face.ts`（RPC）、
  `src/dsh/host-events.ts`（事件）、`src/dsh/host-asks.ts`（审批/提问）——新增接触点
  必须同步 startup.ts 契约探针
- **方法签名不许凭类型推导**：signal 位置/必填性/返回形状逐个真机核实后记入上方事实表
- **任何 `ctx.on` / `ctx.inject` 的运行时行为先探针后编码**（runtime inject 对已启动
  插件是静默 no-op；作用域 waterfall 对外部插件不可达）
- **不在 alpha 通道上发 `latest`**（CI 已固化 dist-tag 映射：alpha→alpha、beta→beta、
  rc→next）

### 接触面清单（审计脚本覆盖的全部）

10 inject 服务（+commands、permissionPresets）+ 9 sessionController 方法
（+resolveAgent）+ 模型目录双代际检查（`<=0.2.3-alpha.3` 1 项 / `>=0.2.3-alpha.4`
3 项：`modelController` 服务、`catalog()`、`modelCatalog()` 退役）+ 6 workspaceController 方法 +
2 ask 服务入口 + 5 项权限面检查 + 4 settings 面检查（+2 已删符号确认未复活）+
4 client 类型包（+2 已死包确认未复活）+ 通道围栏双语义项 + 双层事件信封与
snapshot 帧 = 当前 **53 项（`<=0.2.3-alpha.3`）/ 55 项（`>=0.2.3-alpha.4`）检查**（脚本随迁移增补；0.2.1-rc.2 基线全绿；installSection
检查语义已随 Config 迁移完成翻转——缺席=正确，回归出现才告警；dsh-client-ui-slots
检查语义按三段世代感知切换（`<0.2.1` 树内、`0.2.1..0.2.3-alpha.2` 仅 registry、
`>=0.2.3-alpha.3` 重新作为 `dsh-web-app` 直接依赖回到宿主树）；baseline() 内部一元
存在与否均 OK，仅记录形态）

## OpenSpec 工作流

- 行为变更 = `tasks.md` 加编号条目（16.x，含决策人与理由）+ `design.md`
  对应章节 + `specs/<capability>/spec.md` 同步；`openspec/` 不入库（本地）
- 提交遵循 conventional commits；发布 = `npm version <level> -m "%s" &&
  git push --follow-tags`（`-m "%s"` 不加会让提交/tag 注释带 `v` 前缀，与历史
  `0.6.8` 这类消息不一致；tag 名本身仍是 `v<ver>`），GitHub Actions 自动
  npm publish（OIDC，无 token）
- README.md / README.zh.md 双语同步；命令表、已知限制随命令面变化更新
