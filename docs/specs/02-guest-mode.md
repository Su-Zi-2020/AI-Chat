# Spec：02 游客登录模式（纯浏览器本地存储 + 零落库）

> 状态：已审批  
> 负责人：Architect（起草）→ Backend & Frontend（实现）→ Reviewer（审查）

---

## 1. 目标与范围

- **要解决什么问题**：当前访问站点必须通过 GitHub OAuth 登录才能体验对话，门槛较高；新访客希望零注册直接体验与角色对话、语音和 Live2D 舞台，且聊天记录仅保存在自己浏览器本地，不上传/不落盘服务器数据库。
- **本次包含（In Scope）**：
  - [ ] **数据零落库**：游客聊天记录仅保存在浏览器 `localStorage`（带条数上限 60 条、总大小上限 128 KB、异常降级与一键清空/退出），服务端 SQLite 不写入任何 `users`、`sessions`、`messages`、`conversation_state`、`user_memories` 数据
  - [ ] **专用游客对话接口** `POST /api/chat/guest`：无需登录，接受 `{ text, history }`，由服务端按 `BEFORE_HISTORY → history → AFTER_HISTORY` 临时拼装上下文（人设 + 近期历史 + 语料 RAG + 末尾硬规则），严格校验 `history` 条数/角色/字数，保持 KV Cache 静态前缀顺序不被破坏，复刻完整 SSE 流式与断连止损逻辑
  - [ ] **专用游客语音接口** `POST /api/tts/guest`：无需登录，复用 `synthesize()` 磁盘分桶缓存，禁止客户端覆盖 `model`/`voice`，支持环境变量总开关（`GUEST_TTS_ENABLED`）
  - [ ] **严格按 IP 滑动窗口限流**：为游客对话与游客 TTS 分别配置更严格的每分钟 + 每日 IP 限流（可由环境变量覆盖），防止公网匿名刷爆 DeepSeek / Fish Audio 计费额度
  - [ ] **权限隔离**：游客态下不开放控制台（`#console`）、不开放长期记忆抽屉（`记忆`）、不开放角色卡保存与全局模型设置修改；现有需登录/需管理员接口保持 401/403 拦截不变
  - [ ] **前端游客交互**：未登录页新增「游客体验（数据仅存本地）」按钮；进入游客态后顶栏展示「游客模式」标识、一键「GitHub 登录」、本地「清空」与「退出」；完整兼容 Live2D 舞台、情绪联动、口型同步、停止生成与重新生成
  - [ ] **自动化测试与验收**：新增后端离线单测 `server/test/guest-mode.test.js` 与前端纯函数模块 `web/src/guest-storage.js` 单测，配套完整的浏览器自动化测试点清单
- **本次不做（Out of Scope，防过度发挥）**：
  - 不做游客聊天记录迁移/同步到 GitHub 账号（点击「GitHub 登录」后直接加载该 GitHub 账号的服务端历史，不上传本地游客记录）
  - 不做游客长期记忆抽取、按天滚动摘要压缩或跨设备云同步
  - 不为游客建临时数据库表、不签发服务端游客 Cookie/JWT、不引入 Redis 或验证码服务
  - 不允许游客自定义切换 LLM 模型、TTS 引擎或音色（一律使用服务端当前配置，防刷高价模型）
  - 不修改现有登录用户接口（`/api/chat`、`/api/tts`、`/api/messages`、`/api/memories`、`/api/auth/*`）的既有契约与行为

---

## 2. 数据与接口契约（前后端唯一对齐依据）

### 2.1 数据库变更
无。

**数据零落库红线**：
- `POST /api/chat/guest` 与 `POST /api/tts/guest` 严禁对 SQLite 执行任何写操作，严禁调用：
  - `usersDAO.upsertFromGithub` / `sessionsDAO.create`
  - `messagesDAO.appendExchange`
  - `compactIfNeeded`（写 `conversation_state`）
  - `extractMemoriesIfNeeded`（写 `user_memories`）
- 仅允许只读访问：角色卡文件（`server/person/`）、只读语料检索（`retrieveCorpus`）、全局设置只读（`getSetting`）与 TTS 音频磁盘缓存（`synthesize`）。

---

### 2.2 后端配置新增（`server/src/config/index.js`）

在 `config` 中新增 `guest` 配置段（全部支持环境变量覆盖，零硬编码敏感信息）：

```js
guest: {
    // 游客请求允许携带的历史消息条数上限（10 轮 = 20 条）
    maxHistoryMessages: Number(process.env.GUEST_MAX_HISTORY_MESSAGES ?? 20),
    // 游客 history 所有消息的字符总上限（防 token 轰炸）
    maxHistoryTotalChars: Number(process.env.GUEST_MAX_HISTORY_CHARS ?? 16000),
    // 游客对话按 IP 限流（每分钟 / 每日）
    chatMaxPerMin: Number(process.env.GUEST_CHAT_MAX_PER_MIN ?? 6),
    chatMaxPerDay: Number(process.env.GUEST_CHAT_MAX_PER_DAY ?? 30),
    // 游客 TTS 开关与按 IP 限流（每分钟 / 每日）
    ttsEnabled: (process.env.GUEST_TTS_ENABLED ?? 'true') !== 'false',
    ttsMaxPerMin: Number(process.env.GUEST_TTS_MAX_PER_MIN ?? 5),
    ttsMaxPerDay: Number(process.env.GUEST_TTS_MAX_PER_DAY ?? 20),
}
```

---

### 2.3 后端 API 契约

#### 1) 公开配置扩展：`POST /api/config`（`server/src/app.js`）
- **鉴权**：公开（无需登录）
- **响应体增量字段**（向后兼容，保留原有全部字段）：
  ```json
  {
    "code": 0,
    "message": "success",
    "data": {
      "maxInputChars": 2000,
      "guest": {
        "enabled": true,
        "ttsEnabled": true,
        "maxHistoryMessages": 20
      }
    }
  }
  ```

#### 2) 游客流式对话：`POST /api/chat/guest`（`server/src/routes/chat.js`）
- **鉴权**：无需登录（不挂 `requireUser`）
- **限流**：挂载两层独立按 IP 滑动窗口限流中间件（均不读取 `req.user`，严格按 IP 分桶）：
  1. `guest-chat-min`：`windowMs = 60_000`，`max = config.guest.chatMaxPerMin`（默认 `6`），超限返回 HTTP `429` + `CODE.TOO_MANY_REQUESTS (1007)` + `Retry-After`
  2. `guest-chat-day`：`windowMs = 24 * 60 * 60_000`，`max = config.guest.chatMaxPerDay`（默认 `30`），超限提示「今日游客体验额度已用完，登录 GitHub 可继续聊哦」
- **请求体**：
  ```json
  {
    "text": "今天花店忙吗？",
    "history": [
      { "role": "user", "content": "你好呀" },
      { "role": "assistant", "content": "[微笑] 欢迎光临花店呀。" }
    ]
  }
  ```
- **参数严格校验规则**（导出纯函数 `validateGuestHistory(rawHistory, opts)` 便于单测）：
  1. `text`：必填非空字符串，`[...text.trim()].length <= config.context.maxMessageChars`（默认 2000），不合法返回 `400` + `CODE.BAD_PARAM (1001)`。
  2. `history`：可选，缺省视为 `[]`；若传入则必须为 `Array`：
     - 长度 `<= config.guest.maxHistoryMessages`（默认 `20`），超出返回 `400` + `CODE.BAD_PARAM`；
     - 每项必须为非空对象，且 `role` 严格限定为 `'user'` 或 `'assistant'`（**严禁 `'system'`**，防提示词注入）；
     - 每项 `content` 必须为非空字符串（`trim()` 后非空），单条长度 `[...content].length <= config.context.maxMessageChars`；
     - 所有项的 `[...content].length` 之和 `<= config.guest.maxHistoryTotalChars`（默认 `16000`），超出返回 `400` + `CODE.BAD_PARAM`。
  3. 忽略请求体中的 `model` 字段：游客始终使用 `resolveModel(getSetting('chat_model') ?? config.model)`，防止匿名用户指定昂贵模型。
- **上下文装配**（`server/src/services/context.js` 新增 `buildGuestContextWithMeta(history, query)`）：
  - 严格复用现有 `BEFORE_HISTORY` 和 `AFTER_HISTORY` 流水线常量（**严禁修改其块顺序**）：
    - `BEFORE_HISTORY`：`personaBlock`（静态人设 + 示例；`longTermBlock` 与 `segmentBlocks` 为空）→ 与登录用户共享完全一致的 KV Cache 静态前缀；
    - `history`：将校验通过的 `history` 逐条做 `clipMessage`，若开头存在孤立 `assistant` 或超出 `C.maxInputTokens - fixedTokens`，统一使用 `dropOldestExchange` 成对裁剪；
    - `AFTER_HISTORY`：`sessionBlock`（`userId = null`，不查 `usersDAO`，仅注入当前时钟，不注入观众名）+ `stateBlock` + `worldbookBlock`（调用只读 `retrieveCorpus(query, 3)`）+ `memoryBlock`（为空）+ `tailBlock`。
- **响应体**：
  - 上游失败 / 参数错误 / 限流：返回标准 JSON 信封 `{ code, message }`（HTTP 400 / 429 / 500 / 502）。
  - 上游吐出第一帧后：切 `HTTP 200` + `Content-Type: text/event-stream; charset=utf-8` + `X-Accel-Buffering: no`，帧格式与 `POST /api/chat` 完全一致：
    - `data: {"type":"start"}\n\n`
    - `data: {"type":"status","step":"retrieving","corpusCount":N,"memoryCount":0}\n\n`（仅 `corpusCount > 0` 时发送）
    - `data: {"delta":"…"}\n\n`
    - `data: {"type":"done"}\n\n` 或 `data: {"type":"error","message":"…"}\n\n`
  - **止损与日志**：
    - 复用与 `/api/chat` 相同的 `AbortController` 断连中断与空回复拦截逻辑（抽出路由内部公共函数 `streamChatResponse` 避免重复代码）；
    - 结构化日志打印 `[chat:guest] ip=... in=... cache_hit=... out=... chars=... finish=...`；
    - **绝不落库、不触发压缩与记忆抽取**。

#### 3) 游客语音合成：`POST /api/tts/guest`（`server/src/routes/tts.js`）
- **鉴权**：无需登录（不挂 `requireUser`）
- **开关与限流**：
  1. 若 `!config.guest.ttsEnabled`，直接返回 `403` + `CODE.FORBIDDEN (1006)` + `'游客模式暂未开放语音合成，请登录后使用'`；
  2. `guest-tts-min`：`windowMs = 60_000`，`max = config.guest.ttsMaxPerMin`（默认 `5`）；
  3. `guest-tts-day`：`windowMs = 24 * 60 * 60_000`，`max = config.guest.ttsMaxPerDay`（默认 `20`），超限提示「今日游客语音额度已用完，登录 GitHub 可继续使用」。
- **请求体**：
  ```json
  { "text": "[微笑] 欢迎光临花店呀。" }
  ```
- **校验与处理**：
  - `text` 必填非空字符串，`[...text].length <= 500`；
  - 忽略客户端传入的 `model` / `voice`，固定使用 `getSetting('tts_model') || undefined` 与 `getSetting('tts_voice') || undefined`；
  - 调用现有 `synthesize(text, { model, voice })`（复用磁盘分桶缓存与防毒化逻辑），返回音频二进制流或标准错误信封。

#### 4) 限流中间件扩展：`server/src/middleware/rate-limit.js`
- 为 `createRateLimit` 增加可选参数 `keyByUser = true`（默认 `true`，完全向后兼容）：
  - 当 `keyByUser: false`（用于所有游客路由）时，仅按 `${name}:ip:${ip}` 分桶，避免已登录态残留 cookie 影响或混淆游客分桶逻辑。

---

### 2.4 权限隔离矩阵

| 接口 / 页面 | 登录管理员 | 普通登录用户 | 游客（无 Cookie） |
| --- | --- | --- | --- |
| `POST /api/config` / `POST /api/persona` | 允许（完整人设） | 允许（仅公开名/头像） | 允许（仅公开名/头像） |
| `POST /api/chat/guest` | 允许（受游客 IP 限流） | 允许（受游客 IP 限流） | 允许（受游客 IP 限流，零落库） |
| `POST /api/tts/guest` | 允许（受游客 IP 限流） | 允许（受游客 IP 限流） | 允许（受游客 IP 限流，受总开关控制） |
| `POST /api/chat` / `POST /api/tts` | 允许 | 允许 | **拒绝（401 `CODE.UNAUTHORIZED`）** |
| `POST /api/messages` / `/clear` | 允许 | 允许 | **拒绝（401 `CODE.UNAUTHORIZED`）** |
| `POST /api/memories` / `/delete` | 允许 | 允许 | **拒绝（401 `CODE.UNAUTHORIZED`）** |
| `#console` / `/api/console/*` / `/api/settings` / `/api/persona/save` | 允许 | **拒绝（403 `CODE.FORBIDDEN`）** | **拒绝（401 `CODE.UNAUTHORIZED`；页面显示无权限提示）** |

---

### 2.5 前端文件清单与本地存储契约

| 文件路径 | 变更类型 | 职责 |
| --- | --- | --- |
| `web/src/guest-storage.js` | 新增 | 纯函数/无副作用封装：游客态标记与本地消息读写、条数上限（60 条）与字节上限（128 KB）裁剪、构造发给后端的 `history`（最近 20 条，过滤错误占位与空消息）、`QuotaExceededError` 与损坏 JSON 容错 |
| `web/src/api.js` | 修改 | 新增 `streamGuestChat({ text, history, onDelta, onStatus, signal })`（复用内部 SSE 解析函数）与 `guestTtsBlob(text)` |
| `web/src/views/ChatView.vue` | 修改 | 登录页新增「游客体验（数据仅存本地）」按钮；顶栏区分「已登录 / 游客模式 / 未登录」三态；游客态读写 `guest-storage.js`，隐藏「控制台」与「记忆」，底部提示仅存本地；登录态与游客态无缝切换 |
| `server/src/config/index.js` | 修改 | 新增 `config.guest` 配置段 |
| `server/src/middleware/rate-limit.js` | 修改 | `createRateLimit` 支持 `keyByUser` 选项（默认 `true`） |
| `server/src/services/context.js` | 修改 | `sessionBlock` 兼容 `userId: null`；新增 `buildGuestContextWithMeta(history, query)` |
| `server/src/routes/chat.js` | 修改 | 抽出公共 SSE 输出逻辑，新增 `POST /api/chat/guest` 与 `validateGuestHistory` |
| `server/src/routes/tts.js` | 修改 | 新增 `POST /api/tts/guest` |
| `server/src/app.js` | 修改 | `/api/config` 返回 `guest` 公开配置 |
| `server/test/guest-mode.test.js` | 新增 | 覆盖校验、KV Cache 顺序、零落库、IP 限流、权限隔离与 `guest-storage.js` 离线单测 |

**`localStorage` 键名与数据结构（`web/src/guest-storage.js`）**：
- `guest-mode`：`'1'` 表示当前处于游客模式；退出游客模式或已通过 GitHub 登录时移除该键。
- `guest-messages-v1`：JSON 数组，每项仅持久化纯净字段：
  ```json
  [
    { "role": "user", "content": "你好", "ts": 1735390000000 },
    { "role": "assistant", "content": "[微笑] 你好呀。", "ts": 1735390002000 }
  ]
  ```
- **容量与持久化规则**：
  1. 最多保留 **60 条** 消息（30 轮），且序列化后总长度不超过 **128 KB（131,072 字符）**；超限时循环丢弃最旧消息（若首条残余 `assistant` 一并丢弃，保证从 `user` 开始）。
  2. 不持久化临时 UI 字段（`playState`、`playError`、`statusText`）与失败占位消息（`isError: true` 或空内容）。
  3. 用户点击发送时立即持久化用户消息；流式回复 `done`（或非空手动停止）后持久化助手消息；若请求报错（网络断开 / 429 / 502），错误气泡仅显示在当前视图中（标记 `isError: true`），不写入 `localStorage` 且不作为后续 `history` 发给后端。
  4. `regenerateLast()` 在游客态下发送 `history` 时，仅截取**最后一条 `user` 消息之前**的已保存历史（不含待重生成的本轮 `user` 与旧 `assistant`），防止重复拼接。
  5. `退出` 行为：移除 `guest-mode` 标记、停止语音与流式生成、返回未登录页（保留 `guest-messages-v1`，避免误点导致本地记录瞬间丢失）；点击 `清空` 时弹窗确认后彻底清空 `guest-messages-v1` 与界面消息。

---

## 3. 边界条件、体验红线与成本/安全约束

- **空值 / 并发 / 超时 / 断连**：
  - 游客在流式生成中点击「停止」或关闭标签页，触发 `AbortController` 立即切断上游 LLM 流，不白烧 Token；
  - 游客 `localStorage` 被手动篡改或损坏（非法 JSON / 非数组）时自动回退为 `[]` 且控制台零未捕获异常；
  - 浏览器隐私模式或配额满触发 `QuotaExceededError` 时，自动折半裁剪重试一次，仍失败则降级为仅内存态运行，不阻断聊天；
  - 已处于游客态的用户点击顶栏「GitHub 登录」完成 OAuth 回调回到首页后，`onMounted` 检测到 `user != null`，自动退出游客态并加载 GitHub 账号的服务端历史（不混合、不上传游客数据）。
- **体验与资源红线**：
  - 游客态与登录态共享同一套 Live2D 舞台策略：桌面端（`>= 900px`）默认开启并支持顶栏开关持久化，移动端（`< 900px`）彻底隐藏开关与舞台，零额外包体积增量（`guest-storage.js` < 3 KB）；
  - 展示层依然强制经过 `stripDeliveryCues()` 隐藏 `[...]` / `<...>` 标签（不破坏红线 #3）。
- **零成本自测/调试入口**：
  - 后端与存储纯逻辑离线单测：`cd server && node --test --test-isolation=none test/*.test.js`（零真实 API 调用、零费用）；
  - 浏览器端可在 DevTools 控制台执行 `localStorage.setItem('guest-mode', '1')` 或预置 `guest-messages-v1` 快速验证持久化、超限裁剪与离线/报错降级，无需消耗真实 DeepSeek/Fish Audio 额度。
- **UI 原型策略**：
  - 复用 `ChatView.vue` 现有玻璃拟态浅绿花店视觉风格，仅在登录卡片新增次级按钮（`.secondary`）与顶栏游客徽章（`.guest-badge`），无需单独出静态原型或生图。
- **是否影响 KV Cache 前缀或外部计费 API**：
  - **不破坏 KV Cache 前缀**：`buildGuestContextWithMeta` 与登录态共用完全相同的 `BEFORE_HISTORY`（`personaBlock` 置顶）与 `AFTER_HISTORY` 顺序；
  - **严格控制外部计费 API**：游客接口不触发摘要压缩 LLM、不触发记忆抽取 LLM、禁止指定高价模型，并施加比登录用户更严的按 IP 分钟+日限流与可选 TTS 总开关。

---

## 4. 验收标准（机器可测优先）

- [ ] **后端单测**：新增 `server/test/guest-mode.test.js`，运行 `cd server && node --test --test-isolation=none test/*.test.js` 全绿，至少覆盖：
  1. `validateGuestHistory` 合法/非法结构、`role: 'system'` 注入拦截、超 20 条拦截、单条超 2000 字拦截、总字数超 16000 拦截；
  2. `buildGuestContextWithMeta` 严格保持 `personaBlock` 在最前、`sessionBlock/stateBlock/worldbookBlock/tailBlock` 在 `history` 之后，且 `history` 超预算时使用 `dropOldestExchange` 成对裁剪；
  3. 游客上下文装配与路由零 SQLite 写入（验证 `users`/`messages`/`conversation_state`/`user_memories` 行数无变化）；
  4. `createRateLimit({ keyByUser: false })` 严格按 IP 限流并返回 `429` + `CODE.TOO_MANY_REQUESTS` + `Retry-After`；
  5. 未登录请求 `/api/chat`、`/api/tts`、`/api/messages`、`/api/memories`、`/api/console/chat`、`/api/settings`、`/api/persona/save` 全部返回 `401`；
  6. `web/src/guest-storage.js` 的 60 条上限、128 KB 上限、孤立 `assistant` 清理、`isError` 过滤、损坏 JSON 容错。
- [ ] **前端构建**：`cd web && ./node_modules/.bin/vite build` 通过，无报错。
- [ ] **浏览器自动化测试点清单**（先逐条执行纯文本断言：Console 0 Error / Network / DOM / Storage，全绿后再截 1~2 张终稿图）：
  1. **未登录页入口检查**：访问首页（无登录 Cookie），断言登录区同时存在「用 GitHub 登录」链接与「游客体验（数据仅存本地）」按钮，Console 0 Error。
  2. **进入游客模式与权限隔离**：点击「游客体验（数据仅存本地）」，断言 `localStorage.getItem('guest-mode') === '1'`、顶栏显示「游客模式」标识与「GitHub 登录」「清空」「退出」按钮、顶栏**不存在**「控制台」与「记忆」按钮、输入框可见且可用、底部显示本地存储提示；Network 中**未发起** `/api/messages` 或 `/api/memories` 请求。
  3. **游客发消息与断网/无 Key 报错容错**：输入一条测试消息并发送，断言 Network 发起 `POST /api/chat/guest`（非 `/api/chat`）；若环境配齐 Key 则流式渲染助手气泡，若无 Key/断网则气泡优雅展示 `出错：…` 且无未捕获异常（Console 0 Error），且错误气泡不写入 `localStorage['guest-messages-v1']`。
  4. **刷新后本地消息保留**：确认 `localStorage['guest-messages-v1']` 包含已发送的用户消息（及成功时的助手回复），执行页面刷新（`reload`），断言自动保持游客态且本地消息完整保留在 DOM 中。
  5. **游客态 Live2D 舞台与开关切换（桌面端 `1280×800`）**：断言顶栏显示「舞台：开」按钮、`.stage-slot` 渲染正常（Canvas 或降级卡片非空，Console 0 Error）；点击「舞台：开」切换为「舞台：关」并断言 `.stage-slot` 消失且 `localStorage['live2d-enabled'] === '0'`；再次点击恢复开启。
  6. **移动端隐藏开关（`375×812`）**：切至移动端视口，断言 `.stage-toggle` 与 `.stage-slot` 均不渲染，游客聊天输入与气泡布局无横向溢出。
  7. **清空本地数据与退出游客态**：点击「清空」（确认弹窗）后断言消息列表归空且 `localStorage['guest-messages-v1']` 被清空，且 Network 未调用 `/api/messages/clear`；点击「退出」后断言 `localStorage.getItem('guest-mode')` 为 `null` 且回到未登录页。
  8. **控制台路由越权拦截**：游客态下直接访问 `#console`，断言页面渲染「你没有权限使用控制台」，无法使用控制台功能。
  9. **终稿视觉截图（全绿后仅截 2 张）**：
     - 截图 1：未登录页（展示「用 GitHub 登录」与「游客体验（数据仅存本地）」双按钮排版）。
     - 截图 2：桌面端（`1280×800`）游客模式对话页（含 Live2D 舞台 + 顶栏「游客模式」标识 + 本地对话气泡）。
- [ ] **仅需人类主观抽查的点（≤ 2 条）**：
  1. 未登录页双按钮与顶栏「游客模式」标识的视觉层级是否清爽不拥挤；
  2. 真实公网部署前确认 `GUEST_CHAT_MAX_PER_DAY` / `GUEST_TTS_MAX_PER_DAY` 默认额度是否符合个人预算预期。
- [ ] **是否需要跑 `npm run eval:persona`**：否（未改动 `server/person/` 人设、未改变 `BEFORE_HISTORY`/`AFTER_HISTORY` 块顺序与 RAG 逻辑）。
