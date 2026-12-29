# Spec：01 Live2D 虚拟形象舞台（情绪联动 + 口型同步）

> 状态：已审批  
> 负责人：Architect（起草）→ Frontend（实现）→ Reviewer（审查）

---

## 1. 目标与范围

- **要解决什么问题**：当前主对话页（`ChatView.vue`）仅有纯文字气泡与静态圆形头像，缺少虚拟主播的陪伴感与视觉反馈。本次在前端引入 Live2D Cubism 舞台，与现有回复表演提示（`[...]` / `<...>`）和 TTS 语音播放联动，实现情绪表情切换与口型同步，同时保证缺失模型/弱设备/Safari 环境下零报错优雅降级。
- **本次包含（In Scope）**：
  - [ ] 接入 Live2D Cubism 4 渲染栈：`pixi.js` v7 + `pixi-live2d-display-lipsyncpatch`（Cubism 4 子路径）+ 动态按需加载官方 `live2dcubismcore.min.js`
  - [ ] 模型资产目录与版权隔离：`web/public/live2d/` 下存放本地资产并通过 `.gitignore` 忽略闭源 Core 与模型文件，仅提交示例配置 `config.example.json` 与 `README.md`
  - [ ] 可配置模型加载路径（`config.json` → 环境变量 `VITE_LIVE2D_MODEL_URL` → 默认官方 Sample `Hiyori`），全链路优雅降级为静态形象卡片
  - [ ] 纯函数情绪解析器 `web/src/emotion-parser.js`（复用现有 `[...]` / `<...>` 标签，零后端改动）及离线单测 `server/test/emotion-parser.test.js`
  - [ ] 语音口型同步 Composable `web/src/composables/useAudioLipSync.js`（复用 `ChatView.vue` 单例 `player` + `AnalyserNode`，含 Safari/iOS 无声风险防护与伪口型降级）
  - [ ] 舞台组件 `web/src/components/Live2DStage.vue`（`defineAsyncComponent` 懒加载、切后台暂停渲染、卸载销毁 WebGL、上下文丢失降级）
  - [ ] `ChatView.vue` 响应式双栏布局（桌面 `>= 1024px` 左舞台右聊天、移动端 `< 900px` 彻底隐藏开关与舞台、桌面顶栏持久化开关）与 `web/vite.config.js` 独立拆包
- **本次不做（Out of Scope，防过度发挥）**：
  - 不修改 `server/src/` 任何业务代码、不新增或修改数据库表结构、不改动 `/api/chat` SSE 契约与 `/api/tts` 接口
  - 不修改 `server/person/prompt.md` 或 `server/src/services/context.js`（严禁触碰 KV Cache 前缀）
  - 不向 Git 仓库提交闭源 `live2dcubismcore.min.js` 及任何版权 Live2D 模型文件
  - 不做 3D（VRM/Three.js）、换装商城、自定义捏脸、摄像头面捕或多角色同屏
  - 不调用额外 LLM/情绪分类接口（完全零 API 增量成本）

---

## 2. 数据与接口契约（前后端唯一对齐依据）

### 2.1 数据库变更
无。

### 2.2 后端 API 契约
无（完全复用现有 `/api/chat`、`/api/tts`、`/api/persona`）。

### 2.3 前端文件清单与模块契约

| 文件路径 | 变更类型 | 职责 |
| --- | --- | --- |
| `.gitignore` | 修改 | 忽略 `web/public/live2d/` 下除 `README.md`、`config.example.json` 外的所有文件 |
| `web/package.json` | 修改 | 新增 `pixi.js`（`^7.4.2`）与 `pixi-live2d-display-lipsyncpatch` 依赖 |
| `web/vite.config.js` | 修改 | 配置 `manualChunks` 将 `pixi.js` / `pixi-live2d-display-lipsyncpatch` 拆为独立 chunk `live2d-vendor` |
| `web/public/live2d/config.example.json` | 新增 | 模型配置模板（提交到 Git） |
| `web/public/live2d/README.md` | 新增 | 本地放置 `live2dcubismcore.min.js` 与官方 Sample 模型的简明步骤（提交到 Git） |
| `web/src/emotion-parser.js` | 新增 | 纯函数：从含表演提示的原始文本提取标准情绪态与强度（无浏览器 API 依赖） |
| `web/src/composables/useAudioLipSync.js` | 新增 | 复用单例 `Audio` 元素的 Web Audio 音量分析 + Safari 安全降级伪口型 |
| `web/src/components/Live2DStage.vue` | 新增 | Live2D 舞台渲染、情绪/口型驱动、生命周期管理与降级态卡片 |
| `web/src/views/ChatView.vue` | 修改 | 双栏响应式布局、顶栏开关（`localStorage`）、懒加载 `Live2DStage`、串联情绪与口型 |
| `server/test/emotion-parser.test.js` | 新增 | 覆盖 `web/src/emotion-parser.js` 的离线单元测试 |

---

### 2.4 模型配置文件契约（`web/public/live2d/config.json`）

运行时加载优先级：
1. `GET /live2d/config.json`（存在且为合法 JSON 对象时，与默认值浅合并）
2. 环境变量 `import.meta.env.VITE_LIVE2D_MODEL_URL`（仅覆盖 `modelUrl`，当 `config.json` 未指定 `modelUrl` 时生效）
3. 内置默认值（指向官方 Cubism SDK Sample `Hiyori`）

`config.example.json` 结构与默认值：
```json
{
  "coreUrl": "/live2d/live2dcubismcore.min.js",
  "modelUrl": "/live2d/Hiyori/Hiyori.model3.json",
  "scale": 1.0,
  "offsetX": 0,
  "offsetY": 0,
  "expressions": {
    "neutral": null,
    "happy": "F01",
    "shy": "F02",
    "sad": "F03",
    "angry": "F04",
    "surprised": "F05",
    "sleepy": "F06"
  },
  "motions": {
    "happy": "TapBody",
    "surprised": "TapBody"
  }
}
```
- **健壮性要求**：Vite dev server 在文件不存在时可能返回 `200 OK` + `index.html`；读取 `config.json` 与校验 `modelUrl` 时必须检查 `content-type` 包含 `json` 或安全 `JSON.parse`，解析失败一律静默回退默认值或进入降级态，严禁抛出未捕获异常。
- 模型不含配置中指定的 `expression` 或 `motion` 名称时静默跳过，不影响其他功能。

---

### 2.5 纯函数情绪解析器契约（`web/src/emotion-parser.js`）

- **标准情绪枚举**：
  ```js
  export const EMOTIONS = ['neutral', 'happy', 'shy', 'sad', 'angry', 'surprised', 'sleepy'];
  ```
- **函数签名**：
  ```js
  /**
   * 从包含表演提示的原始回复文本中解析标准情绪。
   * 必须接收 stripDeliveryCues() 之前的原始文本。
   *
   * @param {string} rawText
   * @returns {{ emotion: string, intensity: number, cues: string[] }}
   */
  export function parseEmotion(rawText = '')
  ```
- **解析规则**：
  1. 提取所有 `[...]`（匹配 `/\[([^\]\n]{1,80})\]/g`）与尖括号标签 `<whisper>` / `<emphasis>`，原始提示片段按出现顺序写入 `cues`。
  2. **优先级**：按 `server/person/prompt.md` 的写法，开头第一个 `[...]` 定义整段主基调，优先匹配；若首段未命中明确情绪词，再依次扫描后续 `[...]`（如 `[laughing]`、`[sighing]`）以及 `<whisper>`。
  3. **关键词映射表**：
     - `happy`：`笑|开心|高兴|乐|得意|调侃|俏皮|来劲|兴奋|欢快|明快|laughing|chuckling`
     - `shy`：`害羞|不好意思|脸红|小声|悄悄|撒娇|温柔|柔声|轻声|温暖|whisper`
     - `sad`：`失落|难过|委屈|叹气|遗憾|伤感|低落|无奈|怀念|sighing`
     - `angry`：`嫌弃|嘴硬|生气|吐槽|不满|反驳|烦|炸毛|冷哼|阴阳|毒舌|恼`
     - `surprised`：`惊讶|震惊|诧异|吓|突然|愣|gasping`
     - `sleepy`：`懒洋洋|困|打哈欠|散漫|迷糊|慵懒|疲惫|慢吞吞|yawning`
     - 无匹配或空文本：`neutral`
  4. **强度计算（`intensity` ∈ `[0, 1]`）**：
     - `neutral` 固定 `0`；
     - 其余情绪基础值 `0.6`；
     - 文本包含 `<emphasis>` 或高强度词（`大笑|兴奋|震惊|炸毛|突然来劲|laughing|gasping`）提升至 `0.9`；
     - 文本包含 `<whisper>` 或轻度修饰词（`带点|有点|轻微|小声`）调整为 `0.45`。

---

### 2.6 口型同步 Composable 契约（`web/src/composables/useAudioLipSync.js`）

```js
/**
 * 复用 ChatView 的单例 HTMLAudioElement 驱动口型开合值。
 * @param {HTMLAudioElement} audioEl
 * @returns {{
 *   mouthOpen: import('vue').Ref<number>,       // [0, 1]
 *   isActive: import('vue').Ref<boolean>,       // 是否正在输出口型
 *   mode: import('vue').Ref<'idle' | 'analyser' | 'fallback'>,
 *   ensureConnected: () => Promise<void>,       // 必须在用户手势中调用
 *   start: () => void,                          // 音频开始播放时调用
 *   stop: () => void,                           // 音频停止/播完时调用
 *   dispose: () => void                         // 组件卸载时清理 rAF
 * }}
 */
export function useAudioLipSync(audioEl)
```

---

### 2.7 舞台组件契约（`web/src/components/Live2DStage.vue`）

- **Props**：
  - `emotion: { type: String, default: 'neutral' }`
  - `emotionIntensity: { type: Number, default: 0 }`
  - `mouthOpen: { type: Number, default: 0 }`（范围 `0 ~ 1`）
  - `speaking: { type: Boolean, default: false }`
  - `personaName: { type: String, default: '' }`
  - `avatarUrl: { type: String, default: '' }`
  - `avatarEmoji: { type: String, default: '🌿' }`
- **Emits**：
  - `status-change`：payload 为 `'loading' | 'ready' | 'fallback'`
- **持久化开关**：
  - `localStorage` key：`live2d-enabled`（`'1'` 开启 / `'0'` 关闭）
  - 视口边界：`< 900px` 移动端彻底隐藏顶栏开关且不渲染 Live2D 舞台（无论 `localStorage` 值如何，均不加载 WebGL/Core）；`>= 900px` 未写入过 `localStorage` 时默认开启（`true`）。

---

## 3. 边界条件与成本/安全约束

### 3.1 Live2D Cubism 运行时与 Vite 8 适配
1. **动态加载闭源 Core**：不在 `web/index.html` 静态写死 `<script>`，改为在 `Live2DStage.vue` 挂载时按 `config.coreUrl` 动态插入 `<script>`（模块级单例 Promise 防重复加载），并在加载完成后校验 `typeof window.Live2DCubismCore !== 'undefined'`。这样移动端或关闭舞台时零网络开销。
2. **仅引入 Cubism 4 子路径**：使用 `pixi-live2d-display-lipsyncpatch/cubism4`（避免依赖 Cubism 2 的 `live2d.min.js`）。
3. **显式注册 Ticker**：在加载模型前调用 `Live2DModel.registerTicker(Ticker)`（从 `pixi.js` 导入），不依赖全局 `window.PIXI`，防止 Vite 8 ESM 打包后 Ticker 未挂载导致模型静止。
4. **口型参数写入**：在 Pixi Ticker（或 `model.internalModel.motionManager` 更新后回调）中安全调用 `coreModel.setParameterValueById('ParamMouthOpenY', mouthOpen)`，用 `try/catch` 兜底兼容非标准参数名的模型。

### 3.2 优雅降级矩阵（绝不白屏、绝不阻断聊天/语音）

| 故障场景 | 检测方式 | 降级行为 |
| --- | --- | --- |
| WebGL 不可用 | 离屏 canvas 检测 `webgl2` / `webgl` 均返回 `null` | 直接切 `fallback` 态，不加载 Core 与模型 |
| `live2dcubismcore.min.js` 缺失或 404/HTML | script `onerror` 或加载后 `window.Live2DCubismCore` 不存在 | 切 `fallback` 态，提示本地放置 Core 文件说明 |
| `model3.json` 缺失或解析失败 | `Live2DModel.from()` reject 或预检返回非 JSON | 切 `fallback` 态，展示静态头像卡片与简短提示 |
| `webglcontextlost` 运行时上下文丢失 | 监听 canvas `webglcontextlost`（调用 `e.preventDefault()`） | 暂停渲染并切 `fallback` 态；收到 `webglcontextrestored` 或用户点击“重试”时可重新初始化 |

降级态卡片必须保持与温室卡片一致的玻璃态视觉，显示角色 `avatarUrl`（或 `avatarEmoji`）、角色名、当前情绪小标签与一行非侵入提示（不弹 `alert`，不阻断右侧聊天与 TTS）。

### 3.3 Safari / iOS Web Audio 无声防护（关键红线）
`AudioContext.createMediaElementSource(player)` 一旦执行，`<audio>` 的声音就会被接管到 Web Audio 图；若 `AudioContext` 未能进入 `running` 状态，将导致 **整条语音完全无声**。必须严格执行以下顺序：
1. 在 `ChatView.vue` 的 `toggleSpeak()` 中，先执行现有 `await unlockPlayer()`，紧接着在**同一用户手势调用链**中调用 `await lipSync.ensureConnected()`。
2. `ensureConnected()` 内部：
   - 仅当 `window.AudioContext || window.webkitAudioContext` 存在时创建/复用单例 `AudioContext`；
   - 执行 `await ctx.resume()`（带 `try/catch`）；
   - **仅当 `ctx.state === 'running'`** 时，才对 `audioEl` 调用一次 `ctx.createMediaElementSource(audioEl)`（用 `WeakMap` 缓存已绑定的 `{ source, analyser }`，防止同一 `<audio>` 二次调用抛 `InvalidStateError`）并连接 `source → analyser → ctx.destination`；
   - 若不支持、抛错或 `ctx.state !== 'running'`：**绝不调用 `createMediaElementSource`**，保留 `<audio>` 原生播放通道确保 100% 有声，并将 `mode` 置为 `'fallback'`。
3. 口型数值计算：
   - `'analyser'` 模式：`fftSize = 256`，每帧计算时域数据 RMS，低于噪声门限 `0.02` 归零，经线性增益 + EMA 平滑（`alpha = 0.35`）钳位至 `[0, 1]`；
   - `'fallback'` 模式：当 `!audioEl.paused && !audioEl.ended` 时，用多频正弦叠加（`0.15 ~ 0.72`）驱动自然张合，暂停或结束后平滑归零。

### 3.4 布局、流式情绪更新与性能优化
1. **桌面双栏（`>= 1024px`）**：当 `live2dEnabled` 为 `true` 时，`.app` 内渲染 `.workspace` 双栏容器（总宽 `min(1160px, 100%)`，高 `min(760px, calc(100vh - 56px))`），左侧舞台卡片宽 `380px`（`flex-shrink: 0`），右侧 `.shop` 自适应占满剩余宽度；关闭开关时退回单栏居中 `.shop`（`width: min(720px, 100%)`）。
2. **中屏与移动端（`< 1024px` / `< 900px`）**：`900px ~ 1023px` 中屏开启开关时，舞台以顶部紧凑卡片（高度 `220px`）呈现，不挤压输入框；`< 900px` 移动端彻底隐藏顶栏开关与舞台，不加载任何 Live2D 资源。
3. **流式情绪防抖与自动回落**：`ChatView.vue` 在 `onDelta` 收到增量后，仅当累计内容包含闭合 `]` 或 `>`（以及流结束时）调用 `parseEmotion()`；当一轮回复结束且未在播语音超过 `8000ms` 后，情绪自动平滑回落为 `neutral`。
4. **资源与生命周期**：
   - `ChatView.vue` 使用 `defineAsyncComponent(() => import('../components/Live2DStage.vue'))` 懒加载；
   - `web/vite.config.js` 拆出独立 `live2d-vendor` chunk；
   - 渲染器 `resolution: Math.min(window.devicePixelRatio || 1, 2)`，`antialias: true`，`backgroundAlpha: 0`（透出温室背景）；
   - 监听 `document.visibilitychange`，切后台 `app.ticker.stop()`，回前台 `app.ticker.start()`；
   - `onUnmounted` 彻底移除事件监听并调用 `model?.destroy(...)` 与 `app?.destroy(true, ...)`，确保切换 `#console` 或反复开关舞台不泄漏 WebGL 上下文。

### 3.5 版权、安全与成本红线
- `.gitignore` 规则：
  ```gitignore
  # Live2D 闭源 Core 与版权模型资产（仅保留示例配置与说明文档）
  web/public/live2d/*
  !web/public/live2d/README.md
  !web/public/live2d/config.example.json
  ```
- **KV Cache 与外部 API**：零改动后端，不影响 KV Cache 前缀，不增加任何 LLM / TTS / Embedding 调用。

---

## 4. 验收标准（机器可测优先）

- [ ] **离线单测通过**：新增 `server/test/emotion-parser.test.js`，覆盖 7 种情绪、中英文表演标签、首标签优先级、`<whisper>`/`<emphasis>` 强度调整、空值/无标签兜底；执行 `cd server && node --test --test-isolation=none test/*.test.js` 全绿。
- [ ] **前端生产构建与拆包检查**：执行 `cd web && ./node_modules/.bin/vite build` 成功，且构建产物 `web/dist/assets/` 中包含独立的 `live2d-vendor` chunk（与主入口 chunk 分离）。
- [ ] **Git 忽略规则校验**：在 `web/public/live2d/` 下放置测试文件时 `git check-ignore web/public/live2d/live2dcubismcore.min.js web/public/live2d/Hiyori/Hiyori.model3.json` 返回被忽略，而 `web/public/live2d/config.example.json` 与 `web/public/live2d/README.md` 不被忽略。
- [ ] **人工抽查点（≤ 3 条）**：
  1. 无模型/无 Core 环境下打开桌面端 `ChatView`：左侧显示优雅降级静态卡片，控制台无未捕获报错，发消息与点喇叭播语音 100% 正常；
  2. 放入官方 `live2dcubismcore.min.js` 与 `Hiyori` 模型后：桌面端双栏正常渲染 Live2D，收到含 `[laughing]` / `[温柔地安慰]` 等回复时表情切换，点击喇叭播语音时口型随声音张合（切后台暂停、开关按钮持久化到 `localStorage`）；
  3. 移动端宽度（`< 900px`）彻底隐藏顶栏 Live2D 开关与舞台，不加载 Live2D WebGL，聊天界面无布局挤压。
- [ ] **是否需要跑 `npm run eval:persona`**：否（未改动人设、上下文装配或 RAG）。
