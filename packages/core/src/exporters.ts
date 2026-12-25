import * as THREE from 'three';
import { strToU8, zipSync } from 'three/examples/jsm/libs/fflate.module.js';
import type { Export3dFormat, Export3dOptions, LengthUnit } from './types';

export interface Export3dResult {
  blob: Blob;
  /** 建议保存的文件扩展名（不含点），例如 'glb' / 'stl' / '3mf' / 'zip' */
  ext: string;
  mime: string;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeMtlName(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\-.]+/g, '_');
  return cleaned || fallback;
}

function colorToHex8(color: THREE.Color, opacity: number): string {
  const c = color.clone();
  const r = Math.round(THREE.MathUtils.clamp(c.r, 0, 1) * 255);
  const g = Math.round(THREE.MathUtils.clamp(c.g, 0, 1) * 255);
  const b = Math.round(THREE.MathUtils.clamp(c.b, 0, 1) * 255);
  const a = Math.round(THREE.MathUtils.clamp(opacity, 0, 1) * 255);
  const hex = (v: number) => v.toString(16).padStart(2, '0').toUpperCase();
  return `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}`;
}

function srgbTuple(mat: THREE.Material | undefined): { r: number; g: number; b: number; opacity: number; roughness: number; metalness: number } {
  const std = mat as THREE.MeshStandardMaterial | undefined;
  const out = { r: 0.78, g: 0.8, b: 0.84 };
  if (std?.color) std.color.getRGB(out, THREE.SRGBColorSpace);
  const opacity = typeof mat?.opacity === 'number' ? THREE.MathUtils.clamp(mat.opacity, 0, 1) : 1;
  const roughness = typeof std?.roughness === 'number' ? THREE.MathUtils.clamp(std.roughness, 0, 1) : 0.55;
  const metalness = typeof std?.metalness === 'number' ? THREE.MathUtils.clamp(std.metalness, 0, 1) : 0.05;
  return { ...out, opacity, roughness, metalness };
}

/**
 * 导出 Wavefront OBJ（可选同时生成 MTL 材质文件并打包为 ZIP）。
 * 支持多材质分组（geometry.groups）、世界矩阵变换与安全材质命名。
 */
export function buildObjAndMtl(root: THREE.Object3D, baseFileName: string, includeMtl: boolean): { obj: string; mtl: string | null } {
  root.updateMatrixWorld(true);
  const objLines: string[] = ['# Exported by ShibaLens'];
  const mtlLines: string[] = ['# Exported by ShibaLens'];
  const mtlFileName = `${baseFileName}.mtl`;
  if (includeMtl) objLines.push(`mtllib ${mtlFileName}`);

  const matNameByMat = new Map<THREE.Material, string>();
  const usedMatNames = new Set<string>();
  const registerMaterial = (mat: THREE.Material | undefined): string => {
    if (!mat) return 'default';
    const existing = matNameByMat.get(mat);
    if (existing) return existing;
    const base = sanitizeMtlName(mat.name || '', `material_${matNameByMat.size + 1}`);
    let name = base;
    let suffix = 2;
    while (usedMatNames.has(name)) name = `${base}_${suffix++}`;
    usedMatNames.add(name);
    matNameByMat.set(mat, name);

    const { r, g, b, opacity, roughness, metalness } = srgbTuple(mat);
    const ns = Math.round(Math.pow(1 - roughness, 2) * 900 + 10);
    const ks = (0.04 + metalness * 0.8).toFixed(4);
    mtlLines.push(
      `newmtl ${name}`,
      `Kd ${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}`,
      `Ks ${ks} ${ks} ${ks}`,
      `Ns ${ns}`,
      `d ${opacity.toFixed(4)}`,
      `Pr ${roughness.toFixed(4)}`,
      `Pm ${metalness.toFixed(4)}`,
      'illum 2',
      '',
    );
    return name;
  };

  let vOffset = 1;
  let vnOffset = 1;
  let vtOffset = 1;
  let meshIndex = 0;

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    if (!pos || pos.count === 0) return;

    meshIndex++;
    const objName = (mesh.name || `part_${meshIndex}`).replace(/\s+/g, '_');
    objLines.push(`o ${objName}`);

    const norm = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const world = mesh.matrixWorld;
    normalMat.getNormalMatrix(world);
    const flipWinding = world.determinant() < 0;

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(world);
      objLines.push(`v ${v.x.toFixed(6)} ${v.y.toFixed(6)} ${v.z.toFixed(6)}`);
    }
    if (uv) {
      for (let i = 0; i < uv.count; i++) {
        objLines.push(`vt ${uv.getX(i).toFixed(6)} ${uv.getY(i).toFixed(6)}`);
      }
    }
    if (norm) {
      for (let i = 0; i < norm.count; i++) {
        n.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
        objLines.push(`vn ${n.x.toFixed(6)} ${n.y.toFixed(6)} ${n.z.toFixed(6)}`);
      }
    }

    const index = geo.getIndex();
    const total = index ? index.count : pos.count;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: total, materialIndex: 0 }];

    const fmtVert = (vi: number) => {
      const pIdx = vOffset + vi;
      const tIdx = uv ? vtOffset + vi : 0;
      const nIdx = norm ? vnOffset + vi : 0;
      if (tIdx && nIdx) return `${pIdx}/${tIdx}/${nIdx}`;
      if (tIdx) return `${pIdx}/${tIdx}`;
      if (nIdx) return `${pIdx}//${nIdx}`;
      return `${pIdx}`;
    };

    for (const g of groups) {
      if (includeMtl) {
        const mName = registerMaterial(mats[g.materialIndex ?? 0] ?? mats[0]);
        objLines.push(`usemtl ${mName}`);
      }
      const end = Math.min(total, g.start + g.count);
      for (let k = g.start; k + 2 < end; k += 3) {
        const a = index ? index.getX(k) : k;
        const b = index ? index.getX(k + 1) : k + 1;
        const c = index ? index.getX(k + 2) : k + 2;
        if (flipWinding) {
          objLines.push(`f ${fmtVert(a)} ${fmtVert(c)} ${fmtVert(b)}`);
        } else {
          objLines.push(`f ${fmtVert(a)} ${fmtVert(b)} ${fmtVert(c)}`);
        }
      }
    }

    vOffset += pos.count;
    if (uv) vtOffset += uv.count;
    if (norm) vnOffset += norm.count;
  });

  if (meshIndex === 0) throw new Error('No mesh geometry to export');
  const hasMtl = includeMtl && matNameByMat.size > 0;
  return { obj: objLines.join('\n') + '\n', mtl: hasMtl ? mtlLines.join('\n') : null };
}

function map3mfUnit(unit: LengthUnit): string {
  switch (unit) {
    case 'cm':
      return 'centimeter';
    case 'm':
      return 'meter';
    case 'inch':
      return 'inch';
    default:
      return 'millimeter';
  }
}

/**
 * 导出标准 3MF 3D 打印封装包（ZIP 内含 [Content_Types].xml、_rels/.rels、3D/3dmodel.model）。
 * 保留零件对象名称与基础材质色，兼容 Bambu Studio / PrusaSlicer / Cura / Windows 3D Viewer。
 */
export function build3mfArchive(root: THREE.Object3D, unit: LengthUnit): Uint8Array {
  root.updateMatrixWorld(true);
  const baseColors: { name: string; hex: string }[] = [];
  const colorMap = new Map<string, number>();

  const registerColor = (mat: THREE.Material | undefined): number => {
    const std = mat as THREE.MeshStandardMaterial | undefined;
    const c = std?.color ? std.color.clone() : new THREE.Color(0xc7ccd6);
    const srgb = { r: 0, g: 0, b: 0 };
    c.getRGB(srgb, THREE.SRGBColorSpace);
    const hex = colorToHex8(new THREE.Color(srgb.r, srgb.g, srgb.b), mat?.opacity ?? 1);
    let idx = colorMap.get(hex);
    if (idx === undefined) {
      idx = baseColors.length;
      baseColors.push({ name: mat?.name?.trim() || `Color ${idx + 1}`, hex });
      colorMap.set(hex, idx);
    }
    return idx;
  };

  const objectChunks: string[] = [];
  const buildItems: string[] = [];
  let nextObjId = 2; // id="1" 保留给 <basematerials>
  const v = new THREE.Vector3();

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    if (!pos || pos.count < 3) return;
    const index = geo.getIndex();
    const total = index ? index.count : pos.count;
    if (total < 3) return;

    const world = mesh.matrixWorld;
    const flip = world.determinant() < 0;
    const objId = nextObjId++;
    const nameAttr = mesh.name ? ` name="${xmlEscape(mesh.name)}"` : '';
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: total, materialIndex: 0 }];
    const defaultColorIdx = registerColor(mats[0]);

    const vLines: string[] = [];
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(world);
      vLines.push(`        <vertex x="${v.x.toFixed(5)}" y="${v.y.toFixed(5)}" z="${v.z.toFixed(5)}" />`);
    }

    const tLines: string[] = [];
    for (const g of groups) {
      const pIdx = registerColor(mats[g.materialIndex ?? 0] ?? mats[0]);
      const pAttr = pIdx !== defaultColorIdx ? ` pid="1" p1="${pIdx}"` : '';
      const end = Math.min(total, g.start + g.count);
      for (let k = g.start; k + 2 < end; k += 3) {
        const a = index ? index.getX(k) : k;
        const b = index ? index.getX(k + 1) : k + 1;
        const c = index ? index.getX(k + 2) : k + 2;
        if (a === b || b === c || a === c) continue;
        if (flip) tLines.push(`        <triangle v1="${a}" v2="${c}" v3="${b}"${pAttr} />`);
        else tLines.push(`        <triangle v1="${a}" v2="${b}" v3="${c}"${pAttr} />`);
      }
    }
    if (!tLines.length) return;

    objectChunks.push(
      `    <object id="${objId}" type="model"${nameAttr} pid="1" pindex="${defaultColorIdx}">`,
      '      <mesh>',
      '        <vertices>',
      ...vLines,
      '        </vertices>',
      '        <triangles>',
      ...tLines,
      '        </triangles>',
      '      </mesh>',
      '    </object>',
    );
    buildItems.push(`    <item objectid="${objId}" />`);
  });

  if (!objectChunks.length) throw new Error('No mesh geometry to export');

  const matXml = [
    '    <basematerials id="1">',
    ...baseColors.map((b) => `      <base name="${xmlEscape(b.name)}" displaycolor="${b.hex}" />`),
    '    </basematerials>',
  ];

  const modelXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="${map3mfUnit(unit)}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`,
    '  <metadata name="Application">ShibaLens</metadata>',
    '  <resources>',
    ...matXml,
    ...objectChunks,
    '  </resources>',
    '  <build>',
    ...buildItems,
    '  </build>',
    '</model>',
  ].join('\n');

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />',
    '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />',
    '</Types>',
  ].join('\n');

  const relsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />',
    '</Relationships>',
  ].join('\n');

  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypesXml),
      '_rels/.rels': strToU8(relsXml),
      '3D/3dmodel.model': strToU8(modelXml),
    },
    { level: 6 },
  );
}

/** 按指定格式导出 Three.js 对象树 */
export async function exportObject3D(
  root: THREE.Object3D,
  baseName: string,
  unit: LengthUnit,
  options: Export3dOptions,
): Promise<Export3dResult> {
  const format: Export3dFormat = options.format;
  const binary = options.binary !== false;

  switch (format) {
    case 'glb':
    case 'gltf': {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const q = options.quality ?? 'original';
      const maxTextureSize = q === 'compact' ? 512 : q === 'balanced' ? 1024 : q === 'high' ? 2048 : Infinity;
      const out = await new GLTFExporter().parseAsync(root, {
        binary: format === 'glb',
        onlyVisible: true,
        maxTextureSize,
      });
      if (format === 'glb') {
        if (!(out instanceof ArrayBuffer)) throw new Error('GLB export failed');
        return { blob: new Blob([out], { type: 'model/gltf-binary' }), ext: 'glb', mime: 'model/gltf-binary' };
      }
      const json = JSON.stringify(out, null, 2);
      return { blob: new Blob([json], { type: 'model/gltf+json' }), ext: 'gltf', mime: 'model/gltf+json' };
    }

    case 'stl': {
      const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
      const data = new STLExporter().parse(root, { binary });
      if (binary) {
        const bytes = data instanceof DataView ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as unknown as ArrayBuffer);
        return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/stl' }), ext: 'stl', mime: 'model/stl' };
      }
      return { blob: new Blob([String(data)], { type: 'model/stl' }), ext: 'stl', mime: 'model/stl' };
    }

    case 'obj': {
      const includeMtl = options.includeMtl !== false;
      const { obj, mtl } = buildObjAndMtl(root, baseName, includeMtl);
      if (includeMtl && mtl) {
        const zipped = zipSync(
          {
            [`${baseName}.obj`]: strToU8(obj),
            [`${baseName}.mtl`]: strToU8(mtl),
          },
          { level: 6 },
        );
        return { blob: new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), ext: 'zip', mime: 'application/zip' };
      }
      return { blob: new Blob([obj], { type: 'text/plain;charset=utf-8' }), ext: 'obj', mime: 'text/plain;charset=utf-8' };
    }

    case 'ply': {
      const { PLYExporter } = await import('three/examples/jsm/exporters/PLYExporter.js');
      const data = new PLYExporter().parse(root, undefined as unknown as (res: string | ArrayBuffer) => void, {
        binary,
        littleEndian: true,
      });
      if (binary && data instanceof ArrayBuffer) {
        return { blob: new Blob([data], { type: 'application/octet-stream' }), ext: 'ply', mime: 'application/octet-stream' };
      }
      return { blob: new Blob([String(data ?? '')], { type: 'text/plain;charset=utf-8' }), ext: 'ply', mime: 'text/plain;charset=utf-8' };
    }

    case '3mf': {
      const bytes = build3mfArchive(root, unit);
      return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/3mf' }), ext: '3mf', mime: 'model/3mf' };
    }

    case 'usdz': {
      const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
      const bytes = await new USDZExporter().parseAsync(root);
      return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/vnd.usdz+zip' }), ext: 'usdz', mime: 'model/vnd.usdz+zip' };
    }
  }
}
