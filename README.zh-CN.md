<div align="center">

<img src="docs/logo.png" width="120" alt="ShibaLens 标志" />

# ShibaLens

**几秒钟打开 STEP、SketchUp、DWG、OBJ、glTF 等 3D / CAD 文件，网页版和桌面版都能用。**

[English](README.md) · **简体中文**

[![最新版本](https://img.shields.io/github/v/release/Wonvy/ShibaLens?label=最新版本&color=ff7a2c)](https://github.com/Wonvy/ShibaLens/releases/latest)
[![下载量](https://img.shields.io/github/downloads/Wonvy/ShibaLens/total?label=下载量&color=2f6bff)](https://github.com/Wonvy/ShibaLens/releases)
[![平台](https://img.shields.io/badge/平台-Windows%20·%20macOS%20·%20Linux%20·%20网页-555)](#下载)
[![许可](https://img.shields.io/badge/许可-GPL--3.0-1d2433)](#许可)

<br />

<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64-setup.exe"><img src="https://img.shields.io/badge/Windows-下载安装包-0078D6?style=for-the-badge" alt="下载 Windows 版" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_aarch64.dmg"><img src="https://img.shields.io/badge/macOS-Apple%20芯片-1d2433?style=for-the-badge" alt="下载 macOS 版（Apple 芯片）" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_x64.dmg"><img src="https://img.shields.io/badge/macOS-Intel-5b6068?style=for-the-badge" alt="下载 macOS 版（Intel）" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.AppImage"><img src="https://img.shields.io/badge/Linux-AppImage-e95420?style=for-the-badge" alt="下载 Linux 版" /></a>

</div>

<br />

![ShibaLens：模型树、爆炸图和零件属性](docs/screenshots/overview-zh.jpg)

## 为什么用 ShibaLens

- **别人发来的文件都能打开。** CAD 导出的 STEP / IGES、SketchUp 模型、AutoCAD 图纸，还有常见的网格格式，一个窗口全搞定。
- **文件不上传。** 不管网页版还是桌面版，文件都在你自己的电脑上解析。
- **为讲清楚产品而做。** 爆炸图、测量、说明书线稿、四视图，可以导出 PNG、SVG、PDF。
- **顺手。** 鼠标操作可以照搬 Blender、Rhino、SolidWorks、Fusion 360、SketchUp、Maya、3ds Max、KeyShot、Onshape；界面有中文和英文，亮色、暗色、质感三种主题。

## 下载

| 系统 | 下载 | 说明 |
|---|---|---|
| **Windows 10 / 11** | [**安装包（.exe）**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64-setup.exe) · [.msi](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64.msi) | 安装界面自动跟随系统语言（简体中文 / English） |
| **macOS · Apple 芯片**（M1 – M4） | [**ShibaLens_darwin_aarch64.dmg**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_aarch64.dmg) | macOS 11 及以上 |
| **macOS · Intel 芯片** | [**ShibaLens_darwin_x64.dmg**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_x64.dmg) | macOS 11 及以上 |
| **Linux** | [AppImage](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.AppImage) · [.deb](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.deb) · [.rpm](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_x86_64.rpm) | x86-64 |

上面的链接始终指向最新版本，点一下就开始下载。历史版本在 [Releases](https://github.com/Wonvy/ShibaLens/releases) 页面。

<details>
<summary><b>我的 Mac 是哪种芯片？</b></summary>

点屏幕左上角的苹果菜单 →「关于本机」。写着「芯片 Apple M…」就下载 *Apple 芯片* 版；写着「处理器 Intel」就下载 *Intel* 版。

</details>

<details>
<summary><b>提示「无法打开」或出现 SmartScreen 警告</b></summary>

安装包暂时还没有做代码签名：

- **macOS**：把 ShibaLens 拖进「应用程序」后，第一次打开时在它上面 **右键 →「打开」**。
- **Windows**：出现 SmartScreen 提示时，点 **「更多信息」→「仍要运行」**。

</details>

**自动更新**：桌面版会在后台检查新版本，下载好后提示重启即可完成更新。不想自动下载的话，可以在 **设置 → 关于** 里关掉。

## 功能

### 支持的格式

| 类型 | 格式 |
|---|---|
| CAD | STEP / STP、IGES / IGS、BREP（OpenCASCADE） |
| SketchUp | SKP |
| 图纸 | DWG（LibreDWG）、DXF：图层、块、标注、中文文字 |
| 网格 | glTF / GLB、OBJ + MTL、FBX、Collada、3MF、STL、PLY、3DS、AMF、VRML |

### 说明书视图和四视图

白纸黑线的说明书线稿：曲面有轮廓线，CAD 模型画出相切边，也可以加一点浅灰明暗。切换到四视图（主视图 / 左视图 / 俯视图 + 三维，同一比例、互相对齐），再把线稿复制成 **SVG** 直接粘贴到 Figma、Illustrator、PPT，或者导出矢量 **PDF**。

![说明书视图和四视图](docs/screenshots/illustration-zh.png)

### 材质和渲染

30 种预设材质（金属、塑料、玻璃、车漆、木纹、碳纤维……），可以实时调整。可以引用自己的材质文件夹：Wavefront `.mtl`、MaterialX、PBR 贴图组、KeyShot `.kmp` 材质包（只取贴图）。支持 HDR 环境光的光线追踪渲染和高分辨率出图。

![暗色主题下的材质面板](docs/screenshots/materials-zh.jpg)

### 其他功能

- **爆炸图**：按装配层级、径向或沿某个轴展开，滑块拖动或一键动画
- **测量**：距离（含 ΔX / ΔY / ΔZ）、角度、半径、坐标，自动吸附端点、中点和边；零件表面积和体积
- **视图立方体**、标准视图、透视 / 正交、Y 轴或 Z 轴朝上
- **显示模式**：着色、着色 + 边线、线框、消隐线、透视、说明书
- **导出**：透明背景 PNG 复制到剪贴板、SVG 线稿、PDF、高分辨率渲染图
- **共享**：同一 Wi-Fi 下手机扫码打开，或一键生成临时外网链接；顶栏用卡通头像显示谁在看
- **最近打开**（带缩略图）；手机、平板上也好用
- **桌面版**：双击模型文件直接打开，自动更新

## 视图操作

在 **设置 → 视图操作** 里选你习惯的方式。滚轮始终是缩放。

| 方式 | 旋转 | 平移 | 缩放（拖动） |
|---|---|---|---|
| **默认** | 左键 / 中键拖动 | 右键拖动、Shift + 拖动 | Ctrl + 中键 |
| Blender | 中键 | Shift + 中键 | Ctrl + 中键 |
| Rhino | 右键 | Shift + 右键、中键 | Ctrl + 右键 |
| SolidWorks | 中键 | Ctrl + 中键 | Shift + 中键 |
| Fusion 360 | Shift + 中键 | 中键 | — |
| SketchUp | 中键 | Shift + 中键 | — |
| Maya | Alt + 左键 | Alt + 中键 | Alt + 右键 |
| 3ds Max | Alt + 中键 | 中键 | Ctrl + 中键 |
| KeyShot | 左键 | 中键、右键 | — |
| Onshape | 右键 | 中键、Ctrl + 右键 | — |

每种方式还带有对应软件的快捷键（例如 Blender 的小键盘视图、SolidWorks 的 Ctrl + 1 – 7），完整列表在设置里。

| 按键 | 作用 | 按键 | 作用 |
|---|---|---|---|
| `Ctrl/⌘ + O` | 打开文件 | `F` | 适应窗口 |
| `1` – `6` | 切换显示模式 | `Q` | 四视图 |
| `E` | 爆炸图面板 | `M` | 测量 |
| `P` | 透视 / 正交 | `H` / `I` / `U` | 隐藏 / 只显示选中 / 全部显示 |

## 自己运行（网页版）

需要 Node.js 22.12 及以上。

```bash
npm install
npm run dev            # http://localhost:8080，同一网络里的其他设备也能访问
npm run build          # 类型检查 + 构建到 apps/web/dist
npm run preview        # 预览构建结果 http://localhost:8081
npm run desktop:dev    # 桌面版开发（需要 Rust）
npm run desktop:build  # 在本机打包安装包
```

| 环境变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | 8080 | 开发服务器端口 |
| `PREVIEW_PORT` | 8081 | 预览服务器端口 |
| `SHIBALENS_ALLOWED_HOSTS` | 空 | 通过域名访问时额外允许的域名，逗号分隔，例如 `.example.com` |

<details>
<summary><b>局域网和外网访问</b></summary>

工具栏的二维码按钮会显示局域网地址，同一 Wi-Fi 下的手机扫码即可打开；勾选「同时分享当前打开的模型」后，对方打开就直接看到这个模型。

**一键外网访问**：在运行服务的电脑上点「一键开启外网访问」，会启动免费的 [Cloudflare 临时隧道](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)（`https://*.trycloudflare.com`），关闭后立即失效。需要先安装 `cloudflared`（`brew install cloudflared` 或 `winget install Cloudflare.cloudflared`）。只有主机本身能开关隧道、上传模型，也只有主机能看到访客的 IP。

长期对外开放时建议用 `npm run build && npm run preview`：开发服务器虽然屏蔽了 `.env`、`.git`、`.claude`、`.test-models`，但还是能访问到源码。

</details>

<details>
<summary><b>发布新版本</b></summary>

把根目录 `package.json` 的 `version` 改成新版本号并提交，然后推送标签，GitHub Actions 会构建所有平台并发布：

```bash
git tag v0.1.3
git push origin v0.1.3
```

| 工作流 | 触发 | 作用 |
|---|---|---|
| `ci.yml` | 推送到 `main`、PR | 类型检查 + 网页构建 |
| `release.yml` | 推送 `v*` 标签 | 构建 macOS（Apple 芯片 / Intel）、Windows、Linux 安装包并发布 |
| `pages.yml` | 手动 | 把网页版部署到 GitHub Pages（先在 *Settings → Pages* 里选择 GitHub Actions） |

更新包需要签名，第一次发布前在仓库 **Settings → Secrets and variables → Actions** 里添加：

| 名称 | 内容 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | `~/.tauri/shibalens.key` 的内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `~/.tauri/shibalens.key.password` 的内容 |

公钥写在 `apps/desktop/src-tauri/tauri.conf.json` 里。私钥一定要备份：丢了以后，已安装的版本就收不到更新了。

安装包的图片和应用图标来自 `apps/desktop/branding/*.svg`，在 macOS 上运行 `node apps/desktop/branding/build.mjs` 重新生成。README 截图：在 `npm run dev` 运行时执行 `node scripts/readme-screenshots.mjs`。

</details>

<details>
<summary><b>目录结构</b></summary>

```
packages/
  core/        3D 核心：场景、相机、显示模式、爆炸图、拾取、线稿（只依赖 three.js，不依赖 UI 框架）
  loaders/     格式解析：CAD 和 SketchUp 在 Web Worker 里解析
  loader-dwg/  DWG 支持（GPL-3.0，单独成包）
  platform/    文件、存储、材质库接口（网页实现；桌面端换成 Tauri 实现）
apps/
  web/         React 界面（share-plugin.ts：局域网 / 外网共享的服务端插件）
  desktop/     Tauri 2 桌面外壳（src-tauri：Rust 入口、权限、图标、安装包配置）
scripts/       示例模型和 README 截图
```

所有解析器最终都输出一棵 three.js 对象树，用 `userData` 标记：`slPart` 是零件（爆炸和选中的最小单位），`slInternal` 是辅助对象，`slNameKey` 是可翻译的占位名称，`slProps` 是附加属性。

</details>

<details>
<summary><b>语言包</b></summary>

语言包就是一个 JSON 文件，内置的中文、英文也是这个格式（`apps/web/src/i18n/locales/`）：

```json
{
  "format": "shibalens-language-pack",
  "formatVersion": 1,
  "code": "ja-JP",
  "name": "日本語",
  "messages": { "toolbar.open": "開く" }
}
```

在 **设置 → 语言** 里导出当前语言或翻译模板，翻译好再导入。没翻译的条目显示英文；和内置语言 code 相同的语言包会覆盖内置文案。

</details>

## 许可

DWG 支持用到了 LibreDWG（GPL-3.0），所以 ShibaLens 按 **GPL-3.0-or-later** 发布（[许可证全文](LICENSE)）。需要不含 GPL 代码的版本时，删掉 `apps/web/src/main.tsx` 里的 `registerDwg()` 调用和 `apps/web/package.json` 里的 `@shibalens/loader-dwg` 依赖即可，其他代码不依赖它。

| 库 | 许可 | 用途 |
|---|---|---|
| three.js | MIT | 渲染 |
| camera-controls | MIT | 相机控制 |
| three-mesh-bvh | MIT | 快速拾取 |
| occt-import-js / OpenCASCADE | LGPL-2.1 | STEP / IGES / BREP（作为独立 .wasm 加载） |
| openskp | MIT | SketchUp（独立实现，与 Trimble 无关） |
| @linkiez/dxf-renew | MIT | DXF |
| @mlightcad/libredwg-web / LibreDWG | GPL-3.0 | DWG（`packages/loader-dwg`） |
| three-gpu-pathtracer | MIT | 光线追踪渲染 |
| React、Zustand、lucide-react | MIT / ISC | 界面 |

作者：[Wonvy](https://github.com/Wonvy)
