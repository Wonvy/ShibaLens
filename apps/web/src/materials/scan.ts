/**
 * 扫描材质文件夹，把里面能识别的材质转成 MaterialDef（贴图只记引用，不读进来）。
 *
 * 支持：
 * - Wavefront .mtl（KeyShot / 3ds Max / C4D / Blender 导出 OBJ 时附带）：颜色、粗糙度、透明度、PBR 扩展字段和贴图
 * - MaterialX .mtlx（Substance、Maya、Houdini、Unreal 等）：standard_surface / open_pbr_surface / gltf_pbr / UsdPreviewSurface
 * - PBR 贴图组（Poly Haven、ambientCG、Quixel、Substance 导出）：按文件名里的 albedo / normal / roughness… 归组
 * - KeyShot 材质包 .kmp（zip）：取出里面的贴图做近似材质，参数无法读取
 *
 * KeyShot 资源库里的原生 .mtl 是未公开的二进制格式，只统计数量，不导入。
 */
import type { MaterialCategory, MaterialDef, MaterialTextureRef, MaterialTextureSlot } from '@shibalens/core';
import type { LibraryFile } from '@shibalens/platform';
import { unzipSync } from 'fflate';

export interface ScanStats {
  files: number;
  mtl: number;
  mtlx: number;
  pbr: number;
  kmp: number;
  /** SketchUp 材质（.skm） */
  skm: number;
  /** KeyShot 原生 .mtl（私有格式，没法读） */
  unsupported: number;
}

export interface ScanResult {
  materials: MaterialDef[];
  stats: ScanStats;
  scannedAt: number;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif|avif)$/i;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_MATERIALS = 3000;

const SLOT_PATTERNS: [MaterialTextureSlot, RegExp][] = [
  ['normal', /^(normal|normalgl|normaldx|nor|norgl|nordx|nrm|norm|nrml)$/],
  ['roughness', /^(roughness|rough|rgh)$/],
  ['metalness', /^(metallic|metalness|metal|met)$/],
  ['ao', /^(ao|ambientocclusion|occlusion|occ)$/],
  ['opacity', /^(opacity|alpha|transparency|mask)$/],
  ['emissive', /^(emissive|emission|emit|glow)$/],
  ['color', /^(basecolor|albedo|diffuse|diff|color|colour|col|base)$/],
];
const IGNORE_TOKENS = /^(displacement|disp|height|bump|specular|spec|gloss|glossiness|cavity|translucency|preview|thumb|thumbnail|sphere|cube|render)$/;
const RESOLUTION = /^\d+k$/;
const FORMAT_TOKENS = /^(jpg|jpeg|png|webp|opengl|directx|gl|dx)$/;

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i) : '';
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function stem(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

function joinPath(dir: string, rel: string): string {
  const parts = (dir ? dir.split('/') : []).concat(rel.replace(/\\/g, '/').split('/'));
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

/** 由路径里的关键词推测类别和默认参数 */
function guess(path: string): { category: MaterialCategory; metalness: number; roughness: number; transmission?: number } {
  const p = path.toLowerCase();
  if (/metal|steel|alumin|chrome|brass|copper|gold|silver|iron|titan|zinc|bronze|金属|钢|铝|铜|铁/.test(p)) return { category: 'metal', metalness: 1, roughness: 0.35 };
  if (/glass|acrylic|crystal|liquid|water|transparent|玻璃|亚克力|透明/.test(p)) return { category: 'glass', metalness: 0, roughness: 0.05, transmission: 1 };
  // 「car」要整词匹配，不然 carbon、cardboard 都会被当成车漆
  if (/paint|(^|[^a-z])car([^a-z]|$)|漆/.test(p)) return { category: 'paint', metalness: 0.3, roughness: 0.4 };
  if (/plastic|rubber|silicon|carbon|塑料|橡胶|碳纤/.test(p)) return { category: 'plastic', metalness: 0, roughness: 0.45 };
  if (/wood|oak|walnut|maple|cherry|pine|teak|mahogany|ebony|birch|ash|plywood|timber|bamboo|lumber|veneer|木|胡桃|橡|樱桃|枫|白蜡|松|柚|红木|花梨|乌木|檀|桦|胶合板|竹/.test(p))
    return { category: 'wood', metalness: 0, roughness: 0.55 };
  return { category: 'other', metalness: 0, roughness: 0.6 };
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** 文件名 → [贴图类型, 去掉类型和分辨率后的组名] */
export function classifyTexture(name: string): [MaterialTextureSlot, string] | null {
  const tokens = stem(name).toLowerCase().split(/[_\-. ]+/).filter(Boolean);
  let slot: MaterialTextureSlot | null = null;
  const hitIndices = new Set<number>();
  // 先查双词组合（如 Base Color、Ambient Occlusion、Normal OpenGL）
  for (let i = tokens.length - 2; i >= 0 && slot === null; i--) {
    const pair = `${tokens[i]}_${tokens[i + 1]}`;
    if (pair === 'base_color' || pair === 'diffuse_color') {
      slot = 'color';
      hitIndices.add(i);
      hitIndices.add(i + 1);
    } else if (pair === 'ambient_occlusion') {
      slot = 'ao';
      hitIndices.add(i);
      hitIndices.add(i + 1);
    } else if (pair === 'normal_opengl' || pair === 'normal_directx') {
      slot = 'normal';
      hitIndices.add(i);
      hitIndices.add(i + 1);
    }
  }
  // 从后往前找：类型关键词通常在文件名末尾（Wood066_2K_Color）
  for (let i = tokens.length - 1; i >= 0 && slot === null; i--) {
    if (IGNORE_TOKENS.test(tokens[i])) return null;
    for (const [s, re] of SLOT_PATTERNS) {
      if (re.test(tokens[i])) {
        slot = s;
        hitIndices.add(i);
        break;
      }
    }
  }
  if (!slot) return null;
  if (tokens.some((tok, idx) => !hitIndices.has(idx) && IGNORE_TOKENS.test(tok))) return null;
  const group = tokens.filter((t, i) => !hitIndices.has(i) && !RESOLUTION.test(t) && !FORMAT_TOKENS.test(t)).join('_');
  return [slot, group];
}

function prettyName(group: string, fallback: string): string {
  const name = group || fallback;
  return name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim() || fallback;
}

// ───────────────────────── Wavefront MTL ─────────────────────────

function mtlMapPath(args: string): string {
  // 去掉 -s 1 1 1、-bm 0.5 这类选项，剩下的是文件名（可能带空格和引号）
  const tokens = args.trim().split(/\s+/);
  let i = 0;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    i++;
    while (i < tokens.length - 1 && /^-?\d*\.?\d+$/.test(tokens[i])) i++;
  }
  return tokens.slice(i).join(' ').replace(/^["']|["']$/g, '');
}

function parseWavefront(text: string, mtlPath: string, lib: string, findFile: (p: string) => string | null): MaterialDef[] {
  const out: MaterialDef[] = [];
  let cur: (MaterialDef & { _ns?: number; _d?: number; _illum?: number }) | null = null;
  const dir = dirOf(mtlPath);
  const ref = (raw: string): MaterialTextureRef | undefined => {
    const path = findFile(joinPath(dir, mtlMapPath(raw)));
    return path ? { library: lib, path } : undefined;
  };
  const finish = () => {
    if (!cur) return;
    const ns = cur._ns;
    if (ns !== undefined && cur.roughness === -1) cur.roughness = Math.min(1, Math.sqrt(2 / (ns + 2)) * 1.4);
    if (cur.roughness === -1) cur.roughness = 0.5;
    const d = cur._d ?? 1;
    if (d < 0.999) {
      if ((cur._illum ?? 0) >= 4 && d < 0.6) {
        cur.transmission = 1 - d;
        cur.roughness = Math.min(cur.roughness, 0.1);
      } else {
        cur.opacity = d;
      }
    }
    delete cur._ns;
    delete cur._d;
    delete cur._illum;
    out.push(cur);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(\S+)(?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const rest = (m[2] ?? '').trim();
    const nums = rest.split(/\s+/).map(Number);
    if (key === 'newmtl') {
      finish();
      const g = guess(`${mtlPath}/${rest}`);
      cur = {
        id: `${lib}:${mtlPath}#${rest}`,
        name: rest || stem(fileName(mtlPath)),
        category: g.category,
        color: '#cccccc',
        metalness: 0,
        roughness: -1,
        source: { library: lib, path: mtlPath, format: 'mtl' },
        textures: {},
      };
      continue;
    }
    if (!cur) continue;
    switch (key) {
      case 'kd':
        if (nums.length >= 3 && nums.every((n) => !Number.isNaN(n))) cur.color = toHex(nums[0], nums[1], nums[2]);
        break;
      case 'ns':
        cur._ns = nums[0];
        break;
      case 'd':
        cur._d = nums[0];
        break;
      case 'tr':
        cur._d = 1 - nums[0];
        break;
      case 'ni':
        cur.ior = nums[0];
        break;
      case 'illum':
        cur._illum = nums[0];
        break;
      case 'pr':
        cur.roughness = nums[0];
        break;
      case 'pm':
        cur.metalness = nums[0];
        break;
      case 'pc':
        cur.clearcoat = nums[0];
        break;
      case 'ke':
        if (nums.some((n) => n > 0)) {
          cur.emissive = toHex(nums[0], nums[1], nums[2]);
          cur.emissiveIntensity = 1;
        }
        break;
      case 'map_kd':
        cur.textures!.color = ref(rest);
        break;
      case 'map_pr':
        cur.textures!.roughness = ref(rest);
        break;
      case 'map_pm':
        cur.textures!.metalness = ref(rest);
        break;
      case 'map_d':
        cur.textures!.opacity = ref(rest);
        break;
      case 'map_ke':
        cur.textures!.emissive = ref(rest);
        break;
      case 'norm':
      case 'map_bump':
      case 'bump':
        // bump 多数是高度图；只有文件名像法线贴图时才当法线用
        if (key === 'norm' || /norm|nrm|nor_/i.test(rest)) cur.textures!.normal = ref(rest);
        break;
    }
  }
  finish();
  return out;
}

// ───────────────────────── MaterialX ─────────────────────────

const MTLX_PARAMS: Record<string, Partial<Record<'color' | 'metal' | 'rough' | 'coat' | 'trans' | 'ior' | 'opacity' | 'emission' | 'emissionColor' | 'normal', string>>> = {
  standard_surface: { color: 'base_color', metal: 'metalness', rough: 'specular_roughness', coat: 'coat', trans: 'transmission', ior: 'specular_IOR', opacity: 'opacity', emission: 'emission', emissionColor: 'emission_color', normal: 'normal' },
  open_pbr_surface: { color: 'base_color', metal: 'base_metalness', rough: 'specular_roughness', coat: 'coat_weight', trans: 'transmission_weight', ior: 'specular_ior', opacity: 'geometry_opacity', emission: 'emission_luminance', emissionColor: 'emission_color', normal: 'geometry_normal' },
  gltf_pbr: { color: 'base_color', metal: 'metallic', rough: 'roughness', coat: 'clearcoat', trans: 'transmission', ior: 'ior', opacity: 'alpha', emissionColor: 'emissive', normal: 'normal' },
  UsdPreviewSurface: { color: 'diffuseColor', metal: 'metallic', rough: 'roughness', coat: 'clearcoat', ior: 'ior', opacity: 'opacity', emissionColor: 'emissiveColor', normal: 'normal' },
};

function parseMaterialX(text: string, path: string, lib: string, findFile: (p: string) => string | null): MaterialDef[] {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const byName = new Map<string, Element>();
  doc.querySelectorAll('[name]').forEach((el) => byName.set(el.getAttribute('name')!, el));
  const dir = dirOf(path);

  /** 顺着 nodename 找到 image 节点（中间可能隔着 normalmap 之类的节点） */
  const imageFile = (node: Element | undefined, depth = 0): string | null => {
    if (!node || depth > 4) return null;
    if (/image$/i.test(node.tagName)) {
      const file = node.querySelector('input[name="file"]')?.getAttribute('value');
      if (!file) return null;
      const prefix = node.closest('[fileprefix]')?.getAttribute('fileprefix') ?? '';
      return findFile(joinPath(dir, prefix + file));
    }
    for (const input of Array.from(node.querySelectorAll(':scope > input[nodename]'))) {
      const found = imageFile(byName.get(input.getAttribute('nodename')!), depth + 1);
      if (found) return found;
    }
    return null;
  };

  const out: MaterialDef[] = [];
  for (const [tag, map] of Object.entries(MTLX_PARAMS)) {
    doc.querySelectorAll(tag).forEach((node) => {
      if (out.length >= MAX_MATERIALS) return;
      const input = (key?: string) => (key ? node.querySelector(`:scope > input[name="${key}"]`) : null);
      const num = (key?: string) => {
        const v = input(key)?.getAttribute('value');
        return v !== null && v !== undefined ? Number(v.split(',')[0]) : undefined;
      };
      const color = (key?: string) => {
        const v = input(key)?.getAttribute('value');
        if (!v) return undefined;
        const c = v.split(',').map(Number);
        return c.length >= 3 ? toHex(c[0], c[1], c[2]) : undefined;
      };
      const tex = (key?: string): MaterialTextureRef | undefined => {
        const nodename = input(key)?.getAttribute('nodename');
        const file = nodename ? imageFile(byName.get(nodename)) : null;
        return file ? { library: lib, path: file } : undefined;
      };
      const nodeName = node.getAttribute('name') ?? '';
      // 优先用引用这个着色器的 surfacematerial 的名字
      const owner = Array.from(doc.querySelectorAll('surfacematerial')).find((m) => m.querySelector(`input[nodename="${nodeName}"]`));
      const name = owner?.getAttribute('name') ?? nodeName ?? stem(fileName(path));
      const g = guess(`${path}/${name}`);
      const def: MaterialDef = {
        id: `${lib}:${path}#${name}`,
        name,
        category: g.category,
        color: color(map.color) ?? '#cccccc',
        metalness: num(map.metal) ?? g.metalness,
        roughness: num(map.rough) ?? g.roughness,
        source: { library: lib, path, format: 'mtlx' },
        textures: {
          color: tex(map.color),
          metalness: tex(map.metal),
          roughness: tex(map.rough),
          normal: tex(map.normal),
          opacity: tex(map.opacity),
          emissive: tex(map.emissionColor),
        },
      };
      const coat = num(map.coat);
      if (coat) def.clearcoat = coat;
      const trans = num(map.trans);
      if (trans) def.transmission = trans;
      const ior = num(map.ior);
      if (ior) def.ior = ior;
      const opacity = num(map.opacity);
      if (opacity !== undefined && opacity < 1) def.opacity = opacity;
      const emission = color(map.emissionColor);
      if (emission && emission !== '#000000' && (num(map.emission) ?? 1) > 0) {
        def.emissive = emission;
        def.emissiveIntensity = num(map.emission) ?? 1;
      }
      out.push(def);
    });
  }
  return out;
}

// ───────────────────────── SketchUp 材质（.skm） ─────────────────────────

/**
 * .skm 是 zip：document.xml 里的 mat:material 元素带 colorRed / colorGreen / colorBlue / alpha 等属性，
 * 贴图放在 ref/ 下面，doc_thumbnail.png 是缩略图（不用）。格式没有公开文档，按社区整理的结构尽量读。
 */
async function readSkm(blob: Blob, lib: string, path: string): Promise<MaterialDef | null> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;
  const entries = unzipSync(bytes, { filter: (e) => /^(.*\/)?document\.xml$/i.test(e.name) || (IMAGE_EXT.test(e.name) && !/doc_thumbnail/i.test(e.name)) });
  const docKey = Object.keys(entries).find((k) => /^(.*\/)?document\.xml$/i.test(k));
  const xml = docKey ? new TextDecoder().decode(entries[docKey]) : '';
  const tag = /<mat:material\b[^>]*>/i.exec(xml)?.[0] ?? '';
  const attr = (name: string) => {
    const m = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag);
    return m ? m[1] : null;
  };
  const num = (name: string) => {
    const v = attr(name);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const r = num('colorRed');
  const g = num('colorGreen');
  const b = num('colorBlue');
  const color = r !== null && g !== null && b !== null ? toHex(r / 255, g / 255, b / 255) : '#ffffff';
  const alpha = num('alpha');
  const image = Object.keys(entries).find((k) => k !== docKey);
  const name = attr('name') || stem(fileName(path));
  const info = guess(`${path}/${name}`);
  if (!image && r === null) return null;
  return {
    id: `${lib}:${path}`,
    name,
    category: info.category,
    // 有贴图时颜色交给贴图（SketchUp 的颜色是贴图的平均色）
    color: image ? '#ffffff' : color,
    metalness: info.metalness,
    roughness: info.roughness,
    transmission: info.transmission,
    opacity: alpha !== null && alpha < 1 && !info.transmission ? Math.max(0.05, alpha) : undefined,
    textures: image ? { color: { library: lib, path: `${path}!/${image}` } } : undefined,
    source: { library: lib, path, format: 'skm', approximate: true },
  };
}

// ───────────────────────── 扫描入口 ─────────────────────────

export async function scanLibrary(
  lib: string,
  files: LibraryFile[],
  read: (path: string) => Promise<Blob | null>,
  onProgress?: (ratio: number) => void,
): Promise<ScanResult> {
  const stats: ScanStats = { files: files.length, mtl: 0, mtlx: 0, pbr: 0, kmp: 0, skm: 0, unsupported: 0 };
  const materials: MaterialDef[] = [];
  const pathSet = new Set(files.map((f) => f.path));
  const byLowerPath = new Map<string, string>();
  // 按文件名索引：材质文件里常写绝对路径（C:\Users\…\wood.jpg），按文件名找回库里的贴图
  const byBase = new Map<string, string>();
  for (const f of files) {
    byLowerPath.set(f.path.toLowerCase(), f.path);
    const base = fileName(f.path).toLowerCase();
    if (!byBase.has(base)) byBase.set(base, f.path);
  }
  const safeDecode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const findFile = (p: string): string | null => {
    const norm = p.replace(/\\/g, '/');
    if (pathSet.has(norm)) return norm;
    const lower = byLowerPath.get(norm.toLowerCase());
    if (lower) return lower;
    if (norm.includes('%')) {
      const dec = safeDecode(norm);
      const decHit = byLowerPath.get(dec.toLowerCase());
      if (decHit) return decHit;
    }
    const base = fileName(norm).toLowerCase();
    return byBase.get(base) ?? (base.includes('%') ? byBase.get(safeDecode(base)) ?? null : null);
  };
  const used = new Set<string>();
  const defs = files.filter((f) => /\.(mtl|mtlx|kmp|skm)$/i.test(f.path));

  for (let i = 0; i < defs.length && materials.length < MAX_MATERIALS; i++) {
    const f = defs[i];
    onProgress?.(i / Math.max(defs.length, 1));
    const ext = f.path.split('.').pop()!.toLowerCase();
    try {
      const blob = await read(f.path);
      if (!blob) continue;
      if (ext === 'skm') {
        const def = await readSkm(blob, lib, f.path);
        if (def) {
          materials.push(def);
          stats.skm++;
        } else {
          stats.unsupported++;
        }
        continue;
      }
      if (ext === 'kmp') {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
          stats.unsupported++;
          continue;
        }
        const entries = unzipSync(bytes, { filter: (e) => IMAGE_EXT.test(e.name) });
        const textures: MaterialDef['textures'] = {};
        let firstImage: string | null = null;
        for (const inner of Object.keys(entries)) {
          firstImage ??= inner;
          const c = classifyTexture(fileName(inner));
          if (c && !textures[c[0]]) textures[c[0]] = { library: lib, path: `${f.path}!/${inner}` };
        }
        // 没有带类型关键词的贴图时，把第一张图当颜色贴图
        if (!Object.keys(textures).length && firstImage) textures.color = { library: lib, path: `${f.path}!/${firstImage}` };
        if (!Object.keys(textures).length) {
          stats.unsupported++;
          continue;
        }
        const g = guess(f.path);
        materials.push({
          id: `${lib}:${f.path}`,
          name: stem(fileName(f.path)),
          category: g.category,
          color: '#ffffff',
          metalness: g.metalness,
          roughness: g.roughness,
          transmission: g.transmission,
          textures,
          source: { library: lib, path: f.path, format: 'kmp', approximate: true },
        });
        stats.kmp++;
        continue;
      }
      if (blob.size > MAX_TEXT_BYTES) continue;
      const text = await blob.text();
      if (ext === 'mtl') {
        if (!/^\s*newmtl\s/m.test(text)) {
          stats.unsupported++; // KeyShot 资源库的原生 .mtl
          continue;
        }
        const list = parseWavefront(text, f.path, lib, findFile);
        list.forEach((m) => Object.values(m.textures ?? {}).forEach((r) => r && used.add(r.path)));
        materials.push(...list);
        stats.mtl += list.length;
      } else {
        const list = parseMaterialX(text, f.path, lib, findFile);
        list.forEach((m) => Object.values(m.textures ?? {}).forEach((r) => r && used.add(r.path)));
        materials.push(...list);
        stats.mtlx += list.length;
      }
    } catch {
      /* 单个文件坏了不影响其他 */
    }
  }

  // PBR 贴图组：同一文件夹里，去掉类型关键词后名字相同的贴图算一组
  const groups = new Map<string, { dir: string; group: string; maps: Partial<Record<MaterialTextureSlot, string>> }>();
  for (const f of files) {
    if (!IMAGE_EXT.test(f.path) || used.has(f.path)) continue;
    const c = classifyTexture(fileName(f.path));
    if (!c) continue;
    const dir = dirOf(f.path);
    const key = `${dir}|${c[1]}`;
    let g = groups.get(key);
    if (!g) {
      g = { dir, group: c[1], maps: {} };
      groups.set(key, g);
    }
    // 法线贴图优先用 OpenGL 版本（three.js 的约定）
    if (!g.maps[c[0]] || (c[0] === 'normal' && /gl/i.test(fileName(f.path)))) g.maps[c[0]] = f.path;
  }
  for (const g of groups.values()) {
    if (materials.length >= MAX_MATERIALS) break;
    const count = Object.keys(g.maps).length;
    if (!g.maps.color && count < 2) continue;
    const name = prettyName(g.group, fileName(g.dir) || 'Material');
    const guessInfo = guess(`${g.dir}/${g.group}`);
    const textures: MaterialDef['textures'] = {};
    for (const [slot, path] of Object.entries(g.maps) as [MaterialTextureSlot, string][]) {
      textures[slot] = { library: lib, path };
      used.add(path);
    }
    materials.push({
      id: `${lib}:${g.dir}#${g.group}`,
      name,
      category: guessInfo.category,
      color: '#ffffff',
      metalness: g.maps.metalness ? 1 : guessInfo.metalness,
      roughness: g.maps.roughness ? 1 : guessInfo.roughness,
      transmission: guessInfo.transmission,
      textures,
      source: { library: lib, path: g.dir, format: 'pbr' },
    });
    stats.pbr++;
  }

  // 散落的独立贴图（例如没有按 _Color/_Albedo 命名的木纹、石材图片）：每张图做成一个材质
  for (const f of files) {
    if (materials.length >= MAX_MATERIALS) break;
    if (!IMAGE_EXT.test(f.path) || used.has(f.path)) continue;
    const tokens = stem(fileName(f.path)).toLowerCase().split(/[_\-. ]+/).filter(Boolean);
    if (tokens.some((tok) => IGNORE_TOKENS.test(tok))) continue;
    const dir = dirOf(f.path);
    const guessInfo = guess(f.path);
    materials.push({
      id: `${lib}:${f.path}`,
      name: prettyName(stem(fileName(f.path)), fileName(dir) || 'Material'),
      category: guessInfo.category,
      color: '#ffffff',
      metalness: guessInfo.metalness,
      roughness: guessInfo.roughness,
      transmission: guessInfo.transmission,
      textures: { color: { library: lib, path: f.path } },
      source: { library: lib, path: f.path, format: 'pbr' },
    });
    stats.pbr++;
  }

  // 找不到的贴图会留下空槽位，存档前清掉
  for (const m of materials) {
    if (!m.textures) continue;
    for (const k of Object.keys(m.textures) as MaterialTextureSlot[]) if (!m.textures[k]) delete m.textures[k];
    if (!Object.keys(m.textures).length) delete m.textures;
  }

  onProgress?.(1);
  materials.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  return { materials, stats, scannedAt: Date.now() };
}

// ───────────────────────── 读取贴图（含压缩包内文件） ─────────────────────────

const archiveCache = new Map<string, Promise<Record<string, Uint8Array> | null>>();

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif', avif: 'image/avif' };

export function clearArchiveCache(libraryId?: string): void {
  if (!libraryId) {
    archiveCache.clear();
    return;
  }
  const prefix = `${libraryId}|`;
  for (const key of Array.from(archiveCache.keys())) {
    if (key.startsWith(prefix)) archiveCache.delete(key);
  }
}

export async function readLibraryTexture(ref: MaterialTextureRef, read: (lib: string, path: string) => Promise<Blob | null>): Promise<Blob | null> {
  const bang = ref.path.indexOf('!/');
  if (bang < 0) return read(ref.library, ref.path);
  const archive = ref.path.slice(0, bang);
  const inner = ref.path.slice(bang + 2);
  const key = `${ref.library}|${archive}`;
  let p = archiveCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const blob = await read(ref.library, archive);
        if (!blob) return null;
        return unzipSync(new Uint8Array(await blob.arrayBuffer()), { filter: (e) => IMAGE_EXT.test(e.name) });
      } catch {
        return null;
      }
    })();
    archiveCache.set(key, p);
  }
  const entries = await p;
  if (!entries) {
    archiveCache.delete(key);
    return null;
  }
  const data = entries[inner];
  if (!data) return null;
  return new Blob([data as Uint8Array<ArrayBuffer>], { type: MIME[inner.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream' });
}
