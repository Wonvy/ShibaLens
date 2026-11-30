<div align="center">

<img src="docs/logo.png" width="120" alt="ShibaLens logo" />

# ShibaLens

**Open STEP, SketchUp, DWG, OBJ, glTF and other 3D / CAD files in seconds — in the browser or as a desktop app.**

**English** · [简体中文](README.zh-CN.md)

[![Latest release](https://img.shields.io/github/v/release/Wonvy/ShibaLens?label=latest&color=ff7a2c)](https://github.com/Wonvy/ShibaLens/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Wonvy/ShibaLens/total?color=2f6bff)](https://github.com/Wonvy/ShibaLens/releases)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20·%20macOS%20·%20Linux%20·%20Web-555)](#download)
[![License](https://img.shields.io/badge/license-GPL--3.0-1d2433)](#license)

<br />

<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64-setup.exe"><img src="https://img.shields.io/badge/Windows-Download%20installer-0078D6?style=for-the-badge" alt="Download for Windows" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_aarch64.dmg"><img src="https://img.shields.io/badge/macOS-Apple%20silicon-1d2433?style=for-the-badge" alt="Download for macOS (Apple silicon)" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_x64.dmg"><img src="https://img.shields.io/badge/macOS-Intel-5b6068?style=for-the-badge" alt="Download for macOS (Intel)" /></a>
<a href="https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.AppImage"><img src="https://img.shields.io/badge/Linux-AppImage-e95420?style=for-the-badge" alt="Download for Linux" /></a>

</div>

<br />

![ShibaLens: model tree, exploded view and part properties](docs/screenshots/overview-en.jpg)

## Why ShibaLens

- **Opens what you actually get sent.** STEP and IGES from CAD, SketchUp models, AutoCAD drawings, and the usual mesh formats, all in one window.
- **Nothing is uploaded.** Files are parsed on your own computer, in the browser or the desktop app.
- **Made for explaining products.** Exploded views, measurements, instruction-manual line art and four-view drawings, exported as PNG, SVG or PDF.
- **Fits your habits.** Mouse controls from Blender, Rhino, SolidWorks, Fusion 360, SketchUp, Maya, 3ds Max, KeyShot or Onshape; English or Chinese UI; light, dark or "glass" theme.

## Download

| System | Download | Notes |
|---|---|---|
| **Windows 10 / 11** | [**Installer (.exe)**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64-setup.exe) · [.msi](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_windows_x64.msi) | The installer follows your system language (English / 简体中文) |
| **macOS · Apple silicon** (M1 – M4) | [**ShibaLens_darwin_aarch64.dmg**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_aarch64.dmg) | macOS 11 or later |
| **macOS · Intel** | [**ShibaLens_darwin_x64.dmg**](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_darwin_x64.dmg) | macOS 11 or later |
| **Linux** | [AppImage](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.AppImage) · [.deb](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_amd64.deb) · [.rpm](https://github.com/Wonvy/ShibaLens/releases/latest/download/ShibaLens_linux_x86_64.rpm) | x86-64 |

The links always point to the newest version. Older versions are on the [Releases](https://github.com/Wonvy/ShibaLens/releases) page.

<details>
<summary><b>Which Mac do I have?</b></summary>

Click the Apple menu → **About This Mac**. If it says **Chip: Apple M…**, download *Apple silicon*. If it says **Processor: Intel**, download *Intel*.

</details>

<details>
<summary><b>"Cannot be opened" / SmartScreen warning</b></summary>

The installers are not code-signed yet.

- **macOS:** drag ShibaLens into Applications, then **right-click it → Open** the first time.
- **Windows:** if SmartScreen appears, click **More info → Run anyway**.

</details>

**Automatic updates:** the desktop app checks for new versions in the background, downloads them, and asks you to restart when they're ready. You can turn this off in **Settings → About**.

## Features

### Formats

| Type | Formats |
|---|---|
| CAD | STEP / STP, IGES / IGS, BREP (OpenCASCADE) |
| SketchUp | SKP |
| Drawings | DWG (LibreDWG), DXF — layers, blocks, dimensions, Chinese text |
| Meshes | glTF / GLB, OBJ + MTL, FBX, Collada, 3MF, STL, PLY, 3DS, AMF, VRML |

### Illustration view and four views

Clean black-and-white line art for instruction manuals: outlines on curved surfaces, CAD tangent edges, optional soft shading. Switch to four views (front / left / top + 3D, same scale and aligned), then copy the drawing as **SVG** straight into Figma, Illustrator or PowerPoint, or export a vector **PDF**.

![Illustration view with four views](docs/screenshots/illustration-en.png)

### Materials and rendering

30 preset materials (metals, plastics, glass, car paint, wood, carbon fibre…) and a live editor. Link your own material folders: Wavefront `.mtl`, MaterialX, PBR texture sets, and KeyShot `.kmp` packages (textures only). Ray-traced rendering with HDR environments, high-resolution image export.

![Materials panel in the dark theme](docs/screenshots/materials-en.jpg)

### Everything else

- **Explode** by assembly level, radially or along an axis, with a slider or one-click animation
- **Measure** distances (with ΔX / ΔY / ΔZ), angles, radii and coordinates, snapping to corners, midpoints and edges; part area and volume
- **View cube**, standard views, perspective / orthographic, Y-up or Z-up
- **Display modes:** shaded, shaded + edges, wireframe, hidden line, X-ray, illustration
- **Export:** transparent PNG to the clipboard, SVG line art, PDF, high-resolution renders
- **Share:** open on your phone by scanning a QR code on the same Wi-Fi, or start a temporary public link in one click; see who's viewing with cartoon avatars
- **Recent files** with thumbnails; touch-friendly on phones and tablets
- **Desktop app:** double-click model files to open them; automatic updates

## Navigation

Pick the controls you're used to in **Settings → Navigation**. The scroll wheel always zooms.

| Scheme | Rotate | Pan | Zoom (drag) |
|---|---|---|---|
| **Default** | Left or middle drag | Right drag, Shift + drag | Ctrl + middle drag |
| Blender | Middle | Shift + middle | Ctrl + middle |
| Rhino | Right | Shift + right, middle | Ctrl + right |
| SolidWorks | Middle | Ctrl + middle | Shift + middle |
| Fusion 360 | Shift + middle | Middle | — |
| SketchUp | Middle | Shift + middle | — |
| Maya | Alt + left | Alt + middle | Alt + right |
| 3ds Max | Alt + middle | Middle | Ctrl + middle |
| KeyShot | Left | Middle, right | — |
| Onshape | Right | Middle, Ctrl + right | — |

Each scheme also brings its keyboard shortcuts (for example Blender's numpad views or SolidWorks' Ctrl + 1 – 7). The full list is shown in Settings.

| Key | Action | Key | Action |
|---|---|---|---|
| `Ctrl/⌘ + O` | Open file | `F` | Fit to window |
| `1` – `6` | Display mode | `Q` | Four views |
| `E` | Explode panel | `M` | Measure |
| `P` | Perspective / orthographic | `H` / `I` / `U` | Hide / isolate / show all |

## Run it yourself (web version)

You need Node.js 22.12 or later.

```bash
npm install
npm run dev            # http://localhost:8080 — also reachable from other devices on your network
npm run build          # type-check and build into apps/web/dist
npm run preview        # serve the build at http://localhost:8081
npm run desktop:dev    # desktop app in development (needs Rust)
npm run desktop:build  # build installers for this computer
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 8080 | Dev server port |
| `PREVIEW_PORT` | 8081 | Preview server port |
| `SHIBALENS_ALLOWED_HOSTS` | — | Extra host names allowed when serving through a domain, comma-separated (e.g. `.example.com`) |

<details>
<summary><b>Sharing on your network and the internet</b></summary>

The toolbar's QR button shows your local address; phones on the same Wi-Fi can scan it. Tick "share the current model" to send the open model along.

**One-click public link:** on the computer running the server, click "Start public access". This starts a free temporary [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (`https://*.trycloudflare.com`) that stops when you turn it off. Install `cloudflared` first (`brew install cloudflared` or `winget install Cloudflare.cloudflared`). Only the host computer can start the tunnel or upload models, and only the host sees visitors' IP addresses.

For long-term public use, prefer `npm run build && npm run preview`: the dev server blocks `.env`, `.git`, `.claude` and `.test-models` but still serves source files.

</details>

<details>
<summary><b>Releasing a new version</b></summary>

Bump `version` in the root `package.json`, commit, then push a tag. GitHub Actions builds every platform and publishes the release:

```bash
git tag v0.1.3
git push origin v0.1.3
```

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Push to `main`, pull requests | Type-check and build the web app |
| `release.yml` | `v*` tags | Build installers for macOS (Apple silicon / Intel), Windows and Linux and publish them |
| `pages.yml` | Manual | Deploy the web version to GitHub Pages (enable *Settings → Pages → GitHub Actions* first) |

Update packages must be signed. Add these repository secrets once (**Settings → Secrets and variables → Actions**):

| Name | Content |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Contents of `~/.tauri/shibalens.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Contents of `~/.tauri/shibalens.key.password` |

The public key lives in `apps/desktop/src-tauri/tauri.conf.json`. Keep the private key backed up: without it, installed copies can't receive updates.

Installer artwork and icons come from `apps/desktop/branding/*.svg`; regenerate them with `node apps/desktop/branding/build.mjs` (macOS). README screenshots: `node scripts/readme-screenshots.mjs` while `npm run dev` is running.

</details>

<details>
<summary><b>Project structure</b></summary>

```
packages/
  core/        3D core: scene, camera, display modes, explode, picking, line art (three.js only, no UI framework)
  loaders/     Format parsers; CAD and SketchUp parse in Web Workers
  loader-dwg/  DWG support (GPL-3.0, kept in its own package)
  platform/    File, storage and library access (browser implementation; Tauri replaces it on desktop)
apps/
  web/         React UI (share-plugin.ts: LAN / public sharing server plugin)
  desktop/     Tauri 2 shell (src-tauri: Rust entry, permissions, icons, installer config)
scripts/       Sample models and README screenshots
```

Every parser outputs a three.js object tree tagged with `userData`: `slPart` marks a part (the unit for exploding and selection), `slInternal` marks helper objects, `slNameKey` is a translatable placeholder name, and `slProps` holds extra properties.

</details>

<details>
<summary><b>Language packs</b></summary>

A language pack is a JSON file; the built-in English and Chinese use the same format (`apps/web/src/i18n/locales/`):

```json
{
  "format": "shibalens-language-pack",
  "formatVersion": 1,
  "code": "ja-JP",
  "name": "日本語",
  "messages": { "toolbar.open": "開く" }
}
```

Export the current language or a template in **Settings → Language**, translate it, and import it back. Missing entries fall back to English; a pack with the same code as a built-in language overrides it.

</details>

## License

ShibaLens is released under **GPL-3.0-or-later** ([full text](LICENSE)) because DWG support uses LibreDWG (GPL-3.0). If you need a build without GPL code, remove the `registerDwg()` call in `apps/web/src/main.tsx` and the `@shibalens/loader-dwg` dependency in `apps/web/package.json`; nothing else depends on it.

| Library | License | Used for |
|---|---|---|
| three.js | MIT | Rendering |
| camera-controls | MIT | Camera navigation |
| three-mesh-bvh | MIT | Fast picking |
| occt-import-js / OpenCASCADE | LGPL-2.1 | STEP / IGES / BREP (loaded as a separate .wasm) |
| openskp | MIT | SketchUp (independent implementation, not affiliated with Trimble) |
| @linkiez/dxf-renew | MIT | DXF |
| @mlightcad/libredwg-web / LibreDWG | GPL-3.0 | DWG (`packages/loader-dwg`) |
| three-gpu-pathtracer | MIT | Ray-traced rendering |
| React, Zustand, lucide-react | MIT / ISC | User interface |

Made by [Wonvy](https://github.com/Wonvy).
