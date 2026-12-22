# WCS Orca Plugins

[![Project Tasks Version](https://img.shields.io/badge/Project%20Tasks-v0.2.1-2563eb?style=flat-square)](./plugins/project-tasks/CHANGELOG.md)
[![Orca Engine](https://img.shields.io/badge/Orca-%3E%3D1.4.291-0f172a?style=flat-square)](https://onorca.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./plugins/project-tasks/LICENSE)

个人维护的 [Orca](https://onorca.dev) 插件仓库与自建插件目录源（`orca-catalog.json`）。目前收录右侧边栏任务看板插件 **Project Tasks**，已同步接入 Orca 社区插件市场（`stablyai/orca-community-plugins`）。

---

## 插件列表

| 插件 | ID | 当前版本 | 形态 | 简介 |
| --- | --- | --- | --- | --- |
| **Project Tasks（任务看板）** | `bjorne1.project-tasks` | `0.2.1` | 右侧边栏面板 + Worker | 按项目沉淀待办提示词，支持置顶、任务级独立/临时切换 Agent·模型·思考强度一键启动当前工作区 Chat，支持本机与 WSL 工作区 |

---

## Project Tasks 界面预览

> 原生适配 Orca 深色 / 浅色主题，支持输入框高度拖拽记忆、行内修改单任务启动配置与三态折叠看板。

![Project Tasks 深色与浅色主题界面预览](./docs/images/project-tasks-preview.svg)

---

## 核心特性

### 1. 按项目自动归类，随时跨项目切换
- 自动跟随 Orca 当前聚焦工作区所属项目；支持手动切换到其他项目、「未归类」或「全部项目」汇总视图。
- 侧边栏收起时自动保活（`whenHidden: keep`），正在编辑的草稿不丢失。

### 2. 三层启动配置（全局默认 / 临时切换 / 单任务独立）
- **右上角全局默认配置**：设置常用的默认 `Agent / 模型 / 思考强度`（自动读取本机或 WSL 环境中已安装的 Claude、Codex 等 Agent 与模型列表）。
- **输入框临时配置栏**：直接位于「加入待办」上方，临时切一次模型或 Agent 仅作用于当前新建任务，**不修改右上角全局默认**；自动记住上一次临时选择，点击 **「重置」** 即可一键恢复为全局默认。
- **任务级独立配置**：每条待办任务都会保存并展示当前生效的 `Agent · 模型 · 思考强度` 标签；点击标签即可行内修改或恢复默认，双击编辑任务时也可同步调整。跨 Agent / 跨模型切换时自动清理不兼容参数，避免串参。

### 3. 长提示词友好输入
- 提示词输入框默认高度为 4 行，支持拖拽底部手柄或原生右下角自由拉伸高度，并自动持久化记住高度。
- 标题选填（不填自动取首行作为摘要），支持 `Ctrl+Enter` / `Cmd+Enter` 快捷加入待办。

### 4. 三态纵向看板与双向状态流转
- 纵向展示 **待办 → 进行中 → 已完成**，支持顶部状态筛选与分段折叠记忆。
- **待办**：支持置顶（置顶卡片高亮常驻前列）、拖拽排序、一键 **「启动」** 新开 Chat 并自动进入进行中、**「→」** 仅移入进行中、一键 **「复制」** 提示词。
- **进行中**：左侧主题色强调高亮，展示启动所使用的 Agent/模型信息，支持左侧复选框或 **「完成」** 按钮一键归档，也支持 **「←」** 退回待办。
- **已完成**：默认折叠归档，支持通过复选框或 **「退回进行中」** 按钮重新打开，并提供二次确认清空。

### 5. 本机与 WSL 工作区无缝兼容
- 自动识别当前聚焦工作区的运行环境（Windows / macOS 本机及 `Ubuntu (WSL)` 等 `runtime:` 环境），向 `orca agent installed / models / launch` 自动透传 `--environment` 与工作区选择器。
- 跨环境切换工作区时自动刷新对应环境的模型列表；遇到工作区选择器异常时具备自动回退重试机制。

---

## 配置优先级与状态流转图解

![Project Tasks 配置层级与三态流转架构图](./docs/images/project-tasks-workflow.svg)

---

## 安装与更新

### 方式一：通过 Orca 社区插件市场（推荐）
1. 打开 Orca **设置 → 插件（Plugins）**。
2. 搜索 **`Project Tasks`**（发布者 `bjorne1`），点击安装并确认权限即可。
3. 后续新版本会在发布 `vX.Y.Z` Release 后由 `Orca Community Plugins` 自动同步收录，直接点击 **检查更新** 升级。

### 方式二：添加本仓库作为自建插件源（抢先体验最新版）
1. 在 Orca **设置 → 插件 → 目录来源（Marketplaces）** 中点击 **添加源**：
   - **Git URL**：`https://github.com/Bjorne1/wcs-orca-plugin.git`
   - **Git 引用**：`main`
2. 刷新 **WCS Orca Plugins** 目录并安装 **Project Tasks**。

### 方式三：使用 Orca CLI 安装
```bash
# 从社区市场安装
orca plugin install bjorne1.project-tasks

# 或直接从本 GitHub 仓库安装
orca plugin install Bjorne1/wcs-orca-plugin
```
> 首次安装含 Worker 代码的插件时，Orca 会打印安全审批指纹，按提示补充 `--approve <fingerprint>` 再执行一次即可。

---

## 交互与快捷键速查

| 场景 | 操作 | 效果 |
| --- | --- | --- |
| 顶部输入框 | `Ctrl+Enter` / `Cmd+Enter` | 快速加入当前项目待办顶部 |
| 顶部输入框 | 拖拽输入框底部横条 | 自由调整高度并自动记忆 |
| 顶部输入框配置栏 | 点击 `重置` | 恢复为右上角默认 Agent / 模型 / 思考强度 |
| 任务卡片 | 单击正文 | 展开 / 收起完整提示词内容 |
| 任务卡片 | 双击正文 / 点击编辑图标 | 行内编辑标题、提示词与启动配置（`Ctrl+Enter` 保存，`Esc` 取消） |
| 待办卡片 | 点击 `Agent · 模型 · 思考强度` 标签 | 原地展开修改该任务的启动配置或恢复默认 |
| 任务卡片 | 拖拽卡片 | 桶内排序或跨「待办 / 进行中 / 已完成」拖放 |
| 已完成分组 | 点击 `清空` → `确认清空?` | 二次确认清空当前视图下的已完成任务 |

---

## 权限与数据说明

Project Tasks 仅申请以下两项最小权限（见 [`plugins/project-tasks/orca-plugin.json`](./plugins/project-tasks/orca-plugin.json)）：
- `storage:own`：在插件私有存储目录持久化任务列表、启动默认配置与界面偏好（不上传任何外部服务器）。
- `workspace:read`：读取当前项目与工作区上下文并订阅工作区切换事件，用于自动按项目归类及定位目标 Chat 工作区。

---

## 仓库结构与本地开发

```text
wcs-orca-plugin/
├── orca-catalog.json              # 自建 Orca 插件目录清单（Catalog v2）
├── CLAUDE.md                      # 仓库发布与版本校验规范
├── docs/
│   └── images/
│       ├── project-tasks-preview.svg   # 深/浅双主题界面预览
│       └── project-tasks-workflow.svg  # 启动配置与三态流转图解
└── plugins/
    └── project-tasks/             # Project Tasks 插件源码
        ├── orca-plugin.json       # 插件清单
        ├── CHANGELOG.md           # 版本更新日志
        ├── LICENSE                # MIT 协议
        └── src/
            ├── types.ts           # 数据模型定义
            ├── protocol.ts        # Panel ↔ Worker IPC 协议
            ├── store.ts           # 纯函数任务与配置状态管理
            ├── orca-cli.ts        # Orca CLI 封装（本机 & WSL）
            ├── worker.ts          # Worker 入口与宿主机上下文解析
            ├── panel.html/css/ts  # 侧边栏 UI 面板
            └── *.test.ts          # 单元测试
```

### 本地验证与调试

```bash
cd plugins/project-tasks

# 运行单元测试（Store + Worker 集成测试）
orca plugin test

# TypeScript 类型检查
npx tsc --noEmit

# 校验插件清单与 Catalog 清单
orca plugin validate .
orca plugin validate ../../orca-catalog.json

# 以开发模式加载到本地 Orca 实时预览
orca plugin dev load .
```

---

## 更新日志与协议

- 完整更新记录见 [plugins/project-tasks/CHANGELOG.md](./plugins/project-tasks/CHANGELOG.md)
- 本项目采用 [MIT License](./plugins/project-tasks/LICENSE) 开源。
