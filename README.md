# ShibaLens

作者：[Wonvy](https://github.com/Wonvy)

多格式 3D 模型预览工具。先做网页版，代码按「核心 / 界面 / 平台」分层，以后可以用 Tauri 打包成跨平台桌面应用。

所有文件都在浏览器本地解析，不上传服务器。

## 功能

- **格式**：STEP / IGES / BREP（OpenCASCADE WASM）、SketchUp SKP（OpenSKP）、DXF（dxf-renew）、DWG（LibreDWG WASM）、glTF / GLB、OBJ + MTL、FBX、Collada、3MF、STL、PLY、3DS、AMF、VRML
- **图纸**：DXF / DWG 按图层分组，支持块引用、标注、圆弧/椭圆/样条、多行文字（含中文）、三维面和多面网格；7 号色跟随主题黑白切换；平面图纸自动正交俯视
- **测量**：距离（含 ΔX/ΔY/ΔZ）、角度、三点定圆（半径/直径）、点坐标；自动吸附端点、中点、边；零件表面积和体积
- **材质**：30 种预设材质（金属、塑料、玻璃、车漆、木纹、碳纤维……），拖到模型上即可应用；材质编辑器实时调整；「我的材质」可保存、导入、导出
- **材质库**：引用本地材质文件夹（KeyShot 资源库、Substance / Poly Haven / ambientCG 贴图包等），不复制文件。能读取 Wavefront `.mtl`（含贴图）、MaterialX `.mtlx`、按命名自动成组的 PBR 贴图（颜色 / 法线 / 粗糙度 / 金属度 / AO……）；KeyShot 的 `.kmp` 材质包只能取出里面的贴图，参数是近似的；KeyShot 原生 `.mtl` 是私有格式，读不了，需要先在 KeyShot 里导出成 OBJ。网页版在 Chrome / Edge 里直接引用文件夹，其他浏览器导入一份副本
- **渲染**：5 种程序生成的 HDR 环境光，也可导入 HDR / EXR；地面阴影、色调映射、曝光；光线追踪（three-gpu-pathtracer）实时预览和高分辨率出图
- **显示模式**：着色、着色 + 边线、线框、消隐线、透视（X 光）
- **爆炸图**：按层级 / 径向 / 沿 X、Y、Z 轴，滑块实时拖动或一键动画
- **模型树**：搜索、显示 / 隐藏、只显示选中、双击聚焦；点模型里的零件会自动定位到树节点
- **视图**：7 个标准视图、透视 / 正交投影、上方向切换（Y / Z 轴朝上）、截图
- **界面**：中文 / 英文，语言包可以导入导出；亮色 / 暗色 / 质感三种主题，也可以跟随系统
- **最近打开**：网页版把文件缓存在浏览器里（带缩略图），桌面版记住文件路径
- **触屏**：手机、平板上按钮和列表自动加大，双击聚焦，手指测量有更大的吸附范围
- **共享**：局域网地址和二维码（欢迎页直接显示，手机扫码打开）；一键开启外网访问（Cloudflare 临时隧道）；可以把当前模型一起分享出去；顶栏显示在线用户的卡通头像（带名字首字母），主机悬停可以看到对方的 IP、设备和正在看的模型，其他人只能看到名字
- **桌面版**：macOS / Windows / Linux 安装包，双击模型文件直接打开，在线更新

## 开发

需要 Node.js ≥ 22.12。

```bash
npm install
npm run dev            # 开发服务器 http://localhost:8080
npm run build          # 类型检查 + 生产构建，输出到 apps/web/dist
npm run preview        # 预览生产构建 http://localhost:8081
npm run samples        # 重新生成内置示例模型
npm run desktop:dev    # 桌面版开发（需要 Rust）
npm run desktop:build  # 本机打包桌面版
```

### 端口和外部访问

开发服务器和预览服务器都监听所有网卡，同一网络里的其他设备可以用 `http://<本机 IP>:8080` 访问。要从外网访问，需要在路由器上做端口映射，或者使用内网穿透。

| 环境变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | 8080 | 开发服务器端口 |
| `PREVIEW_PORT` | 8081 | 预览服务器端口 |
| `SHIBALENS_ALLOWED_HOSTS` | 空 | 通过域名访问时，允许的域名，逗号分隔，例如 `.example.com` |

工具栏的二维码按钮会显示局域网地址和二维码，手机扫码即可打开；勾选「同时分享当前打开的模型」后，对方打开链接就直接看到这个模型。

**一键外网访问**：在运行服务的电脑上点「一键开启外网访问」，会启动 Cloudflare 的免费临时隧道，生成一个 `https://*.trycloudflare.com` 链接，关闭后立即失效。需要先安装 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)（macOS：`brew install cloudflared`，Windows：`winget install Cloudflare.cloudflared`）。只有从主机本身访问的页面才能开关隧道、上传模型，经隧道或局域网访问的页面不行。

通过 IP 访问不需要额外配置。通过域名访问时，必须把域名加进 `SHIBALENS_ALLOWED_HOSTS`，否则会返回 403。这是 Vite 自带的防护（防 DNS 重绑定）。

> 开放到外网时建议用 `npm run build && npm run preview`。
>
> - 预览服务器只提供构建产物。
> - 开发服务器能访问到项目源码。它已经屏蔽了 `.env`、`.git`、`.claude`、`.test-models` 这些路径，但仍然不适合长期暴露在公网上。

开发模式下，浏览器控制台里可以用 `__shibalens` 调试，例如 `__shibalens.openUrl('/samples/cabin.skp')`。

也可以用 `?model=<url>` 直接打开一个模型。

## 发布

推送 `v*` 标签就会触发 GitHub Actions，自动构建各平台安装包并发布到 [Releases](https://github.com/Wonvy/ShibaLens/releases)：

```bash
# 先把根目录 package.json 的 version 改成新版本号，提交后：
git tag v0.1.1
git push origin v0.1.1
```

| 工作流 | 触发 | 作用 |
|---|---|---|
| `ci.yml` | 推送到 main、PR | 类型检查 + 网页构建 |
| `release.yml` | 推送 `v*` 标签 | 构建 macOS（Apple 芯片 / Intel）、Windows、Linux 安装包并发布 |
| `pages.yml` | 手动 | 把网页版部署到 GitHub Pages（需要先在仓库 Settings → Pages 里选择「GitHub Actions」） |

### 在线更新

桌面版启动后会检查 `releases/latest/download/latest.json`，发现新版本时提示更新，下载完成后自动重启。更新包需要签名，第一次发布前要在仓库 **Settings → Secrets and variables → Actions** 里添加两个 secret：

| 名称 | 内容 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 私钥文件 `~/.tauri/shibalens.key` 的内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 密码文件 `~/.tauri/shibalens.key.password` 的内容 |

对应的公钥已经写在 `apps/desktop/src-tauri/tauri.conf.json` 里。私钥丢了就没法给已安装的版本推送更新，请备份好。

## 目录结构

```
packages/
  core/       3D 核心：场景、相机、显示模式、爆炸图、拾取（只依赖 three.js，不依赖 UI 框架）
  loaders/    格式解析：CAD 和 SKP 在 Web Worker 里解析，网格格式用 three.js 加载器
  loader-dwg/ DWG 支持（GPL-3.0，单独成包，见下方「许可」）
  platform/   平台接口：打开 / 保存文件、本地存储（网页实现；桌面端换成 Tauri 实现）
apps/
  web/        React 界面（share-plugin.ts：局域网 / 外网共享的服务端插件）
  desktop/    Tauri 2 桌面外壳（src-tauri：Rust 入口、权限、图标、打包配置）
scripts/
  gen-samples.mjs   生成示例模型
```

### 模型约定

不管哪种格式，解析器最终都输出一棵 three.js 对象树，用 `userData` 标记：

| 字段 | 含义 |
|---|---|
| `slPart` | 零件，是爆炸和选中的最小单位。零件下面不会再有零件 |
| `slInternal` | 内部辅助对象（例如边线），不进模型树，也不参与拾取 |
| `slNameKey` | 名字为空时，界面显示的占位名称（i18n key） |
| `slProps` | 属性面板里显示的附加属性 |

## 语言包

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

在 **设置 → 语言** 里可以导出当前语言或翻译模板，翻译后再导入。

- 没翻译的条目会显示英文。
- 导入和内置语言相同 code 的语言包，可以覆盖内置文案。

## 主题

界面和 3D 视口的颜色都在 `apps/web/src/styles.css` 里，用 CSS 变量定义，三套主题分别对应 `:root[data-theme='light' | 'dark' | 'texture']`。视口相关的变量以 `--vp-` 开头。

## 测试模型

`.test-models/` 用来放本地测试用的真实模型，已在 `.gitignore` 中排除。

## 后续计划

- 桌面版代码签名和 Apple 公证（目前首次打开需要右键 →「打开」）
- 剖切面
- 曲面轮廓线（消隐线模式下圆柱等曲面的外轮廓）
- DXF：填充（HATCH）、线型、线宽
- 不常用的加载器按需加载，减小首屏体积
- 超大模型：实例化渲染、IndexedDB 缓存解析结果

## 第三方库许可

| 库 | 许可 | 用途 |
|---|---|---|
| three.js | MIT | 渲染 |
| camera-controls | MIT | 相机控制 |
| three-mesh-bvh | MIT | 快速拾取 |
| occt-import-js / OpenCASCADE | LGPL-2.1 | STEP / IGES / BREP 解析，作为独立 .wasm 文件动态加载 |
| openskp | MIT | SKP 解析（逆向工程实现，与 Trimble 无关） |
| @linkiez/dxf-renew | MIT | DXF 解析 |
| @mlightcad/libredwg-web / LibreDWG | GPL-3.0 | DWG 解析（packages/loader-dwg） |
| three-gpu-pathtracer | MIT | 光线追踪渲染 |
| React、Zustand、lucide-react | MIT / ISC | 界面 |

### 关于 GPL

DWG 支持依赖 LibreDWG（GPL-3.0）。只要分发的版本里包含 `packages/loader-dwg`，整个应用就需要按 GPL-3.0 发布源码。

需要不含 GPL 代码的版本时：

1. 删掉 `apps/web/src/main.tsx` 里的 `registerDwg()` 调用和对应 import；
2. 从 `apps/web/package.json` 去掉 `@shibalens/loader-dwg` 依赖。

其余代码不依赖它。
