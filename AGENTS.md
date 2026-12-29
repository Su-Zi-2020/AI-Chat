# AGENTS.md — AI 虚拟角色对话项目协作宪章

> 所有参与本项目开发的 Agent（架构师 / 后端 / 前端 / 审查员）在动手前必须先读完本文件。
> 目标：让 AI 按契约自主开发、自动验证、独立审查，人类只在 **Spec 审批** 和 **最终合并** 两个节点拍板。

---

## 1. 项目概览与目录边界

- **前端（`web/`）**：Vue 3 + Vite（端口 `5174`）
  - `web/src/api.js`：前端调用后端接口的**唯一出口**（统一信封解析与 SSE 读取）
  - `web/src/delivery-cues.js`：剥离给 TTS 用的表演提示标签（展示层必须经过这里）
  - `web/src/views/`：`ChatView.vue`（主对话）、`ConsoleView.vue`（调试控制台）
- **后端（`server/`）**：Express + SQLite（`better-sqlite3`，WAL 模式，端口 `3100`）
  - **单向依赖规则**：`routes → services → db/dao → db/index`（禁止反向依赖）
  - `server/src/http/respond.js`：统一业务信封（`code: 0` 为成功）
  - `server/src/services/context.js`：上下文装配与按天滚动压缩
  - `server/src/services/rag.js`：SQLite FTS5 + `BAAI/bge-m3`（无 key 降级本地哈希向量）+ RRF 混合检索
  - `server/src/services/tts.js`：Fish Audio TTS 文本清洗与 `sha1(model|voice|clean)` 磁盘分桶缓存
  - `server/src/middleware/rate-limit.js`：IP + `userId` 双维度滑动窗口限流
  - `server/person/`：角色卡配置（`persona.yaml` + `prompt.md` + `avatar.png`）
- **接口与需求文档（`docs/`）**：
  - `docs/api.md`：现有接口契约
  - `docs/specs/`：每次功能迭代的 Spec 说明书（模板见 `docs/specs/_template.md`）
- **角色规范（`.agents/roles/`）**：`architect.md` / `backend.md` / `frontend.md` / `reviewer.md`

---

## 2. 不可破坏的架构红线（Hard Invariants）

任何改动都**不得破坏**以下约束，除非对应的 `spec.md` 明确要求变更并同步更新测试：

1. **KV Cache 前缀稳定**：
   - `server/src/services/context.js` 中，`BEFORE_HISTORY` 只能放静态/低频变化块（`personaBlock`、`longTermBlock`、`segmentBlocks`）；
   - 每轮动态变化块（`sessionBlock`、`stateBlock`、`worldbookBlock`、`memoryBlock`、`tailBlock`）必须放在 `AFTER_HISTORY`，严禁把时间戳塞到人设前面破坏前缀缓存。
2. **仅 `history` 可裁剪**：
   - 上下文超预算时只允许裁剪 `history`（且必须用 `dropOldestExchange` 成对丢弃，不能把 `assistant` 顶到最前面），人设、摘要、状态、末尾硬规则必须保底。
3. **双通道表演提示规则**：
   - 前端展示层必须调用 `stripDeliveryCues()` 隐藏 `[...]` 和 `<emphasis>/<whisper>` 等标签；
   - 后端 `cleanTtsText()` 必须把中文舞台词（如 `（笑）`）转为感叹词、去掉圆括号动作与 Markdown 符号，但**必须原样保留** `[...]` 与 `<...>` 表演标签给 Fish Audio 引擎。
4. **SSE 流式与计费止损**：
   - `/api/chat` 必须等上游吐出第一帧后再切 `200 text/event-stream`，并带 `x-accel-buffering: no`；
   - 监听 `res.on('close')` 联动 `AbortController` 及时掐断上游请求；空回复绝不写入历史表。
5. **TTS 缓存分桶与防毒化**：
   - 缓存键必须包含 `model|voice|clean`；返回体若以 `{`（JSON 错误体）开头严禁写入音频缓存。
   - Fish Audio 的 `model` 必须走请求头，不能只放 body。
6. **安全与成本边界**：
   - 严禁把 API Key、`.env`、`server/config/config.js` 提交进 Git 或硬编码到前端；
   - 公开读取角色卡接口不得泄露完整 Prompt，保存接口必须走管理员白名单鉴权；
   - 日常单测禁止调用真实收费 LLM / TTS / Embedding API（必须零费用离线跑通）。

---

## 3. 自动化验证命令（Definition of Done）

改动代码后，**必须**在对应目录跑通以下验证，才能汇报完成：

```bash
# 1. 后端核心单测（零外部依赖、零 API 费用；沙盒内推荐直接用 node 命令）
cd server && node --test --test-isolation=none test/*.test.js
# （本地终端也可运行 npm test）

# 2. 前端生产构建检查（确保无语法/打包错误；沙盒内推荐直接调 vite）
cd web && ./node_modules/.bin/vite build
# （本地终端也可运行 npm run build）

# 3. 前端运行时真浏览器冒烟验收（凡涉及 UI / 浏览器运行时改动必跑，不可仅以 vite build 替代）：
#    - 启动本地服务并由浏览器自动化按 spec.md 的「测试点清单」逐条验证；
#    - 省 Token 分层原则：先用纯文本断言（Console 0 Error、Network 无异常、关键 DOM/Canvas 非空、视口与持久化校验），
#      全绿后仅对 1~2 个关键终稿状态截图做视觉核对；有运行时报错必须自行循环修到绿灯再汇报人类。

# 4. 仅当改动了人设（server/person/）、上下文装配（context.js）或 RAG（rag.js）时，
#    由人工确认后运行真实模型评测：
cd server && npm run eval:persona
```

---

## 4. 防偷懒与止损规则

- **禁止造假通过**：严禁通过删除测试、放宽断言、注释报错或 `skip` 用例来让 `npm test` 变绿。
- **单次任务止损**：同一个报错连续排查修复 **3 轮**仍未解决时，停止盲目试错，整理现状、报错日志与 2 个备选方案汇报给人类拍板。
- **最小改动原则**：只修改与当前 `spec.md` 直接相关的文件，不要顺手重构无关代码或修改代码格式风格。

---

## 5. 标准迭代流程（4 步 SOP）

1. **定契约（Architect）**：根据人类需求产出 `docs/specs/<编号>-<名称>.md`（含接口契约、体验/体积红线、自测入口与测试点清单），人类审批通过后再动工。
2. **并行实现与自愈验收（Backend / Frontend）**：严格按 Spec 写代码与单测，自行跑通 `node --test`、`vite build` 及前端真浏览器冒烟验收（Console 0 Error + 1~2 张终稿截图），修到真绿灯才汇报。
3. **独立审查（Reviewer）**：新开上下文，对照 `git diff`、`spec.md` 与本文件逐条审查，不通过则打回修复。
4. **人类拍板**：查看自动化测试与浏览器验收报告（含终稿截图）+ Reviewer 结论 + 关键 diff，确认后提交合并。
