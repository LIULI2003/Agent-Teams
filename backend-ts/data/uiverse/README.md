# Uiverse Galaxy 组件快照

- 来源：<https://uiverse.io>
- 仓库：<https://github.com/uiverse-io/galaxy>
- 固定提交：`adbd2adde0a299a3956ea288fb444ec01891ca41`
- 许可证：MIT
- 组件数：3802

`catalog.json` 是轻量索引，`manifest.json` 记录来源、版本、许可证、拉取时间及每个分片的 SHA-256；其余 JSON 按分类保存真实 HTML/CSS。部分组件使用 Tailwind 类，组件代码仍按官方仓库原样保留。

运行时不访问 GitHub。应用通过 `uiverseCatalog`、`uiverseList`、`uiverseSearch`、`uiverseGet`、`uiverseGetMany`、`uiverseRecommend` 六个 RPC 读取；团队成员通过 `uiverse_search` / `uiverse_get` 获取原代码并适配进项目。

组件检索按任务关键词选相关分类（不指定分类时只推任务命中的分类），每个分类内按「相关性 → 视觉适配度 → 可直接渲染」确定性排序，不再随机抽取。每个组件都带一份由 CSS/HTML 静态分析得到的视觉适配画像：色数、渐变、动画、重投影、外部资源依赖，以及 0-100 的适配分（分越高越接近本项目的视觉语言，分越低越要整块改写）。

项目本身不从这里搬组件：UI 设计方案优先复用项目现有组件与样式令牌，Uiverse 只在确实缺控件时作参考；落到项目里的参考必须改写成本项目的色板与层级，不得引入新的 UI 库或第三方样式依赖。

刷新固定版本时使用 `scripts/refresh-uiverse-snapshot.mjs`，然后运行 `node scripts/build-uiverse-snapshot.mjs`。
