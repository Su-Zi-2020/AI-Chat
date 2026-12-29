# Live2D 本地模型资产配置说明

出于版权与许可限制，本仓库**不包含**闭源的 `live2dcubismcore.min.js` 及任何 Live2D 模型文件（`.gitignore` 已忽略本目录下除 `README.md` 与 `config.example.json` 外的所有文件）。

未放置本地资产时，前端会自动优雅降级为静态角色卡片，不影响对话与 TTS 语音功能。如需启用完整 Live2D 舞台，请按以下步骤操作：

## 1. 下载 Live2D Cubism Core

1. 访问 Live2D 官网下载 **Cubism SDK for Web**：<https://www.live2d.com/en/sdk/download/web/>
2. 解压后找到 `Core/live2dcubismcore.min.js`
3. 将其复制到本目录：
   ```text
   web/public/live2d/live2dcubismcore.min.js
   ```

## 2. 下载官方免费 Sample 模型

1. 访问 Live2D 官方 Sample 数据页面（<https://www.live2d.com/en/learn/sample/>）或直接从 Cubism SDK 的 `Samples/Resources/` 目录获取官方免费模型（如 `Hiyori` 或 `Mao`）。
2. 将整个模型文件夹放到本目录，例如使用 `Hiyori` 时目录结构如下：
   ```text
   web/public/live2d/
   ├── config.example.json
   ├── config.json
   ├── live2dcubismcore.min.js
   └── Hiyori/
       ├── Hiyori.model3.json
       ├── Hiyori.moc3
       └── ...
   ```

## 3. 创建本地配置文件

在 `web/public/live2d/` 目录下复制示例配置：

```bash
cp config.example.json config.json
```

若使用其他模型（如 `Mao`），修改 `config.json` 中的 `modelUrl`、`scale`、`offsetX`、`offsetY` 以及对应的 `expressions` / `motions` 映射即可；也可以通过前端环境变量 `VITE_LIVE2D_MODEL_URL` 指定默认模型路径。
