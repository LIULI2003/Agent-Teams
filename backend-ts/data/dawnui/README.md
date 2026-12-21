# DawnUI 组件快照

- 来源：<https://dawnuix.vercel.app>
- 仓库：<https://github.com/csuyincs-creator/dawnui>
- 固定提交：`adbee9041d7f74d7f44da250656eef1cdcaa86be`
- 许可证：**PolyForm Noncommercial 1.0.0**（仅限非商业用途）
- 组件数：205（8 个合集）

## 许可（重要）

DawnUI 是**仅限非商业用途**的社区作品。个人项目、学习研究、教学与非营利用途免费；
商业使用（客户项目、产品、公司官网）**须先取得作者许可**。把这里的代码落到商业交付物里，
必须先拿到授权；否则只应当作交互与视觉参考。

快照按 PolyForm 的要求保留：`LICENSE.md` 原文、`Required Notice` 行，以及
set-09 用到的第三方授权 `lib/fluid-glass-LICENSE.txt`。

## 数据结构

- `catalog.json`：所有组件的目录（名称、描述、交互说明、类型、合集、来源链接）。
- `set-<合集>.json`：每个合集的样式与逐组件代码段（供视觉适配度分析与交付原代码）。
- `lib/`：作者的原始库文件（core.js、base.css、各合集样式与脚本），预览按原样加载。
- `manifest.json`：来源、版本、许可、拉取时间与每个分片的 SHA-256。

运行时**不访问网络**。组件按合集 / 类型检索，每个组件都带一份由 CSS/JS 静态分析得到的
视觉适配画像（色数、渐变、动画、重投影、外部资源），并按适配度排序。
