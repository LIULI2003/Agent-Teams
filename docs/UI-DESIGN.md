# UI 设计提案与画布

> 2026-11-28。这个模块把“前端工作开始前先确认设计方向”接进现有的输入框接管交互。
>
> 新版设计方案见 [`UI-DESIGN-V2.md`](UI-DESIGN-V2.md) 与
> [`design/design-workbench-2.0.png`](design/design-workbench-2.0.png)。

## UIUXProMax 官方数据接入

设计推荐现在使用 UIUXProMax 固定版本快照，不再把本地内置模板声称为 UIUXProMax 方案。

| 项目 | 值 |
|---|---|
| 官网 | <https://www.uiuxpromax.com> |
| 仓库 | <https://github.com/nextlevelbuilder/ui-ux-pro-max-skill> |
| 固定提交 | `968fb3156775cd86f2b2be8652fa25971b9ecacd` |
| 许可证 | MIT |
| 快照目录 | `ui-react/src/data/uiuxpro/` |
| 适配层 | `ui-react/src/lib/uiuxProMaxAdapter.js` |

接入方式：

- 应用运行时只读本地固定快照，不依赖网络。
- 官方 `styles.csv / products.csv / colors.csv / typography.csv / ux-guidelines.csv`
  经适配层解析，用于选择产品类型、视觉风格、配色、字体和 UX 检查项。
- 页面与交付文件仍来自当前项目和已批准任务；官方数据只提供设计智能，不替代业务页面蓝图。
- 每套方案记录 `provider / website / repository / commit / license / fetchedAt`，
  执行提示词与最终交付确认会携带同一份来源信息。
- `manifest.json` 和 `snapshot.json` 记录源文件 SHA-256；来源、许可证或快照不完整时
  适配层不会标记为就绪。

重新拉取固定版本：

```powershell
node scripts/refresh-uiuxpro-snapshot.mjs
node scripts/build-uiuxpro-snapshot.mjs
node ui-react/verify-ui-design.mjs
```

## 用户路径

1. 用户发送需求后先正常规划；首条消息本身不会弹出 UI 设计卡。
2. 计划批准并拆分出真实前端任务后，在该任务第一次调用执行成员之前暂停；系统创建
   `pending_questions(kind=ui-design)`，输入框被「UI 设计提案」卡接管。
3. 卡片同时读取本轮任务图（任务名、负责人、产物）和工作区 `package.json`，页面蓝图、
   导航、组件和预览行都来自实际分工，而不是只按首条需求套固定模板。
4. 每个提案是一套完整 Design Kit，而不是一张页面效果图：包含共享壳层、导航、主题令牌和 4 个业务页面。
5. 选择方案进入本地设计画布，可在整套页面间切换，并切换桌面 / 平板 / 手机、点击图层查看设计令牌。
6. 点「套用整套方案并搭建」后，画布先预演骨架、导航、内容、令牌、响应式五步，再把答案写回
   `ui-design` 问题；后端把设计硬约束注入前端任务，成员这时才真正开始写文件。
7. 团队必须交付共享导航壳、页面标题/面包屑、全部业务页面、空/加载/错误状态和移动端方案；文件、代码、任务、浏览器仍走现有工作台。

## 设置里的 UI 库

库目录在 `ui-react/src/lib/uiLibraries.js`，目前内置 16 个开源组件体系。设置页可启用/禁用、
按 React / Vue / Tailwind 筛选、搜索组件并选默认主方案。

| 库 | 适合 | 许可证 |
|---|---|---|
| [shadcn/ui](https://ui.shadcn.com) | 可复制组件、Tailwind、完全掌控视觉 | MIT |
| [Mantine](https://mantine.dev) | 组件齐全、柔和现代、主题系统 | MIT |
| [Ant Design](https://ant.design) | 企业后台、表格、数据密集业务 | MIT |
| [Chakra UI](https://chakra-ui.com) | 可组合、语义令牌、无障碍 | MIT |
| [MUI](https://mui.com/material-ui/) | Material 交互、成熟生态 | MIT |
| [daisyUI](https://daisyui.com) | Tailwind 主题、品牌感与快速探索 | MIT |
| Dark Console | 基于 shadcn/ui + Tailwind 的 AI/终端深色方向 | MIT |
| [Radix Themes](https://www.radix-ui.com/themes) | 可访问性、色彩阶梯、React 主题组件 | MIT |
| [Flowbite React](https://flowbite-react.com) | Tailwind 后台模板、React 组件 | MIT |
| [Headless UI](https://headlessui.com) | React/Vue 无样式交互与无障碍行为 | MIT |
| [Base UI](https://base-ui.com) | MUI 团队的无样式 React 基础组件 | MIT |
| [Element Plus](https://element-plus.org) | Vue 3 企业后台、表单、表格 | MIT |
| [Vuetify](https://vuetifyjs.com) | Vue 3 Material 组件与数据表 | MIT |
| [PrimeVue](https://primevue.org) | Vue 3 复杂企业应用 | MIT |
| [Nuxt UI](https://ui.nuxt.com) | Nuxt/Vue + Tailwind 应用组件 | MIT |
| [shadcn-vue](https://www.shadcn-vue.com) | Vue 3 可复制组件与 Tailwind 令牌 | MIT |

许可证是接入时的选型信息；真正安装依赖时仍应锁定版本并在发行物中保留对应 LICENSE。

## 数据结构

提案不是截图，也不是只有一句“做成蓝色”。每套方案包含：

- `libraryId` / `packageName` / `license`
- `frameworks` / `components`：该库可用的框架和真实组件清单
- `layout`：workspace / analytics / focus / commerce / auth
- `components`：预计落地的组件序列
- `style`：背景、面板、文字、强调色、边框、圆角、明暗色调
- `projectFit`：项目名、框架、构建工具、样式体系、已安装 UI 库
- `kitId` / `kitName` / `kitMood`：整套方案的来源、气质和适用人群
- `pages`：页面 id、路由、页面类型、用途与组件清单；默认至少 4 页
- `navigation`：从页面蓝图派生的共享导航
- `designImplementationPrompt()`：把方案转成团队可执行的实现说明

新增 AI 生成、团队模板或 Figma 导入时，只要产出这个结构，提案卡和画布不需要再改。

## 整套方案目录

`ui-react/src/lib/uiDesignKits.js` 目前提供 12 套可直接套用的完整方案，包括 Agent 协作控制台、
AI 运维驾驶舱、企业运营后台、SaaS 增长工作台、无障碍数据套件、Flowbite 后台、
Vue 企业应用、Vuetify 管理台、Nuxt 产品工作台、品牌商品陈列、shadcn-vue 产品套件和
PrimeVue 运营套件。每个 Kit 固定 4 个业务页面，并按当前需求改写页面名称与路由。

## Figma 的边界

当前交付的是内置的 Figma-like 画布，不依赖外部账号，也不声称与 Figma 双向同步。

- 可以直接做：多设备画板、图层选择、设计检查器、搭建过程预演、复制结构化规格。
- 后续可加：Figma REST API 读取文件节点、Figma Plugin API 回写节点、或 Penpot 导入。
- 接入 Figma 时不要传截图替代数据；应把节点映射到上面的 `layout/components/style`，否则团队无法稳定落代码。

## 验证

```powershell
cd ui-react
node verify-ui-design.mjs
node verify-css-integrity.mjs
npm run build
```
