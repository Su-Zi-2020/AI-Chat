# index/ — 知识检索索引（预留，暂未使用）

这里放**人设知识检索索引**。在 LAPLACE Eidolon 里，一个 persona 的 `index/` 长这样：

```
index/
  stream_chunks.zvec          直播转写的检索表（Zvec：向量 + jieba FTS + 标量索引）
  stream_chunks.meta.json     建表记录（embedding 模型/维度、行数、源文件 mtime）
  persona_facts.zvec          设定集 / 事件集的检索表
  persona_facts.meta.json
  stream_catalog.json         直播目录（「上次什么时候播的」这类时间问题用）
```

## 它是什么

- 由 `sources/<id>/` 的**原料**（facts 设定集、streams 转写）**离线构建**出来的**派生产物**
- Eidolon 用 `pnpm laplace-ingest-facts` / `laplace-ingest-streams` 生成
- **可重建**：换了 embedding 模型或维度，就要重建

## 为什么仓库里没有

Eidolon 的规则是：persona 模板可以公开分发，**index/ 不进 git**——

- 体积大（向量索引）
- 是派生产物（不该提交）
- 含转写内容（不是模板该带的）

它实际放在本地的 `<data home>/personas/<id>/index/`。

## 我们项目现在

- **还没有检索层**，这个目录是占位，代码不读它
- 以后接检索时把索引生成到这里；实际数据记得 gitignore，只留本说明
- 原料（设定集、直播转写）预计放同级 `sources/`
