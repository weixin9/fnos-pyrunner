# Python 编辑器 (pyrunner)

[![fnOS](https://img.shields.io/badge/fnOS-App-3776AB?style=flat-square)](https://github.com/weixin9/fnos-pyrunner)
[![Python](https://img.shields.io/badge/Python-3.x%20Stdlib-FFD43B?style=flat-square&logo=python&logoColor=white)](https://github.com/weixin9/fnos-pyrunner)
[![Platform](https://img.shields.io/badge/Platform-x86%20%7C%20ARM%20(all)-22c55e?style=flat-square)](https://github.com/weixin9/fnos-pyrunner)

飞牛 NAS（fnOS）第三方原生应用 —— 轻量级 **Python 脚本编辑器与运行器**。无需 Docker、零外部 Python 依赖，在飞牛文件管理器中即可直接打开、编辑、调试并运行 `.py` 脚本。

- **开源仓库**：[https://github.com/weixin9/fnos-pyrunner](https://github.com/weixin9/fnos-pyrunner)
- **问题反馈**：[GitHub Issues](https://github.com/weixin9/fnos-pyrunner/issues)

---

## 核心特性

- **无缝集成文件管理器**：在飞牛文件管理器中双击或右键 `.py` 文件，选择「Python 编辑器」即可打开编辑。
- **代码编辑体验**：内置 CodeMirror 编辑器，支持 Python 语法高亮、行号显示、4 空格 Tab 缩进、`Ctrl+S` 保存与运行前自动保存。
- **真正的交互式 PTY 终端（xterm.js）**：
  - 支持在终端区域直接键盘输入，原生兼容 `input()`、`getpass()`、中文输入法、`Ctrl+C` / `Ctrl+D`、方向键、进度条与完整 ANSI/VT100 控制序列。
  - 支持 **前台运行（`F5`）**、**后台持久化运行**（无超时限制，关闭页面后重新打开可继续查看日志与交互）以及 **`+ 终端` 一键新建独立 Shell**（自动定位到脚本目录并激活当前虚拟环境）。
  - 优先采用 WebSocket 实时双向流传输，在受限网关环境下自动无缝回退至 HTTP 原始输入与增量轮询；支持拖拽调整终端高度并自动同步 PTY 行列尺寸。
- **深色模式与主题同步**：
  - 自动适配飞牛系统 / 浏览器深浅色主题，消除首屏闪烁。
  - 支持顶栏一键切换深色 / 浅色模式（`Shift+点击` 恢复跟随系统），或在设置页自由选择「跟随系统 / 浅色模式 / 深色模式」，编辑器与终端配色同步切换。
- **Python 虚拟环境与 pip 依赖管理**：
  - 自动发现系统 Python 解释器与项目虚拟环境，支持一键在脚本目录创建 `.venv`，并可选将项目配置保存至 `.pyrunner`。
  - 默认使用 **清华大学 PyPI 镜像源**（可自定义），支持手动输入包名安装或查看已安装包列表。
  - **自动识别 `requirements.txt` 一键安装**：自动检测项目目录中的 `requirements.txt`（及 `requirements*.txt`），展示依赖预览并支持流式日志一键安装。
- **移动端适配**：针对手机/窄屏优化顶栏布局，并在移动端交互终端下提供 `Ctrl+C`、`Ctrl+D`、`Tab`、`↑`、`↓`、`Esc` 触控快捷键条。

---

## 安装方式

### 方式 A：飞牛应用中心安装（推荐）

1. 打开飞牛 NAS「应用中心」，搜索 **Python 编辑器** 直接安装；或
2. 从 [GitHub Releases](https://github.com/weixin9/fnos-pyrunner/releases) 下载最新 `.fpk` 安装包，在应用中心选择 **手动安装** 并上传 `.fpk`。

### 方式 B：命令行安装

```bash
appcenter-cli install-fpk com.hwx.pyrunner_v1.2.1_all.fpk
```

### 方式 C：源码自行打包 / 开发调试

本地或 NAS 端安装官方 `fnpack` 工具后，在项目根目录执行：

```bash
# 打包生成 com.hwx.pyrunner.fpk
fnpack build

# 或在 NAS 上免打包本地调试安装
appcenter-cli install-local
```

---

## 使用说明

### 编辑与运行脚本

1. 安装并启动 **Python 编辑器**。
2. 打开飞牛 **文件管理器**，找到任意 `.py` 文件，**双击** 或 **右键 → 打开方式 → Python 编辑器**。
3. 编辑代码后，按 `Ctrl+S` 保存，点击 **▶ 运行**（或按 `F5`）前台执行，或点击 **⧉ 后台** 启动持久化后台任务。
4. 运行过程中如需输入内容或中断程序，直接点击下方终端区域键入即可；点击 **`+ 终端`** 可随时开启独立交互式 Shell。

### 环境设置与依赖管理

1. 点击顶栏 **⚙ 设置**（或环境徽章）进入设置页：
   - **解释器与外观**：切换外观主题、选择默认 Python 解释器、配置 pip 镜像源，以及是否将配置保存到项目目录的 `.pyrunner` 文件。
   - **虚拟环境**：查看或切换当前项目目录的虚拟环境，支持一键 **创建 `.venv`**。
   - **pip 包**：若当前目录存在 `requirements.txt`，顶部将自动展示依赖卡片，点击 **一键安装** 即可批量安装；也可手动输入包名（空格分隔）安装并查看已安装包列表。

---

## 项目结构

```text
pyrunner/
├── manifest                      # 飞牛应用元数据（应用中心展示信息）
├── ICON.PNG / ICON_256.PNG       # 应用中心 64x64 / 256x256 图标
├── cmd/main                      # 应用启停与状态管理脚本
├── config/
│   ├── privilege                 # 运行权限配置
│   └── resource                  # 资源声明
├── app/
│   ├── server/
│   │   ├── server.py             # 后端 HTTP + WebSocket 服务（Unix Socket）
│   │   ├── terminal_manager.py   # 持久化 PTY 脚本与交互式 Shell 管理
│   │   ├── env_manager.py        # Python 解释器 / venv / pip / requirements 管理
│   │   ├── pty_utils.py          # PTY 控制终端、窗口缩放与进程组管理
│   │   └── ws_utils.py           # 纯标准库 RFC 6455 WebSocket 实现
│   ├── www/                      # 前端静态资源（CodeMirror + xterm.js，全离线打包）
│   └── ui/
│       ├── config                # 桌面入口与 .py 文件关联配置
│       └── images/               # 桌面多尺寸应用图标
└── scripts/
    ├── icon_master.png           # 高清源图标
    └── generate_icons.py         # 图标多尺寸生成脚本
```

---

## 日志与排查

```bash
# 查看应用运行日志
cat /var/apps/com.hwx.pyrunner/var/info.log

# 查看应用服务状态
appcenter-cli status com.hwx.pyrunner
```

---

## 系统要求与注意事项

- **系统依赖**：仅依赖系统自带 `python3`（飞牛 fnOS 默认预装），无需任何第三方 pip 依赖，全平台通用（`platform = all`，兼容 x86 与 ARM）。
- **权限说明**：应用以 `root` 权限运行，用于读写文件管理器中用户打开的 `.py` 文件（与官方文本编辑器等文件类应用一致）。
- **使用限制**：
  - 文件关联仅支持 `.py` 文件，单文件大小上限 10 MB。
  - 前台单次运行超时 300 秒；需要长时间执行的任务请使用 **后台运行** 模式（无超时限制）。

---

## 更新日志

### v1.2.1
- 新增「设置 → pip 包」自动识别目录内 `requirements.txt`（及 `requirements*.txt`）并支持一键安装与实时流式日志输出。
- 完善飞牛应用商店 `manifest` 元数据（支持 `platform = all` 与开发者/发布者 GitHub 链接跳转）。

### v1.2.0
- 终端全面升级为基于 `xterm.js` 的实时交互式 PTY 终端（支持 WebSocket + HTTP 自动回退、窗口尺寸自适应、直接键入与独立 Shell 终端），移除旧版底部输入框。
- 全面支持深色模式：自动同步飞牛系统/浏览器主题，支持顶栏一键切换与设置页偏好配置。
- 全新设计 Python 编辑器应用图标。
