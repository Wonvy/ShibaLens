import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { triangulateObjPolygons } from '../packages/loaders/src/objTriangulate';
import { createSharpEdgesGeometry } from '../packages/core/src/edges';

function countEdgeSegments(geom: THREE.BufferGeometry, threshold = 25): number {
  const edges = createSharpEdgesGeometry(geom, threshold);
  const count = (edges.getAttribute('position')?.count ?? 0) / 2;
  edges.dispose();
  return count;
}

function collectFaceNormals(geom: THREE.BufferGeometry): THREE.Vector3[] {
  const pos = geom.getAttribute('position');
  const tri = new THREE.Triangle();
  const out: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    tri.a.fromBufferAttribute(pos, i);
    tri.b.fromBufferAttribute(pos, i + 1);
    tri.c.fromBufferAttribute(pos, i + 2);
    const n = new THREE.Vector3();
    tri.getNormal(n);
    out.push(n);
  }
  return out;
}

describe('triangulateObjPolygons', () => {
  it('returns triangle-only OBJ verbatim without rewriting', () => {
    const src = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    expect(triangulateObjPolygons(src)).toBe(src);
  });

  it('splits concave quad along diagonal 1-3 to avoid inverted overlapping triangles', () => {
    // 凹四边形（类似 3ds Max 导出的带凹口侧板）：v3=(0.5,0.4,0) 向内凹，沿 0-2 剖分会产生反向重叠三角形
    const src = [
      'v 0 0 0',
      'v 1 0 0',
      'v 1 1 0',
      'v 0.6 0.4 0',
      'vt 0 0',
      'vt 1 0',
      'vt 1 1',
      'vt 0.6 0.4',
      'f 1/1 2/2 3/3 4/4',
    ].join('\n');

    const fixed = triangulateObjPolygons(src);
    expect(fixed).toContain('f 1/1 2/2 4/4');
    expect(fixed).toContain('f 2/2 3/3 4/4');

    const group = new OBJLoader().parse(fixed);
    const mesh = group.children[0] as THREE.Mesh;
    const normals = collectFaceNormals(mesh.geometry);
    expect(normals).toHaveLength(2);
    // 两个三角形法线同向（均为 +Z），不会出现 180° 反向折边
    expect(normals[0].dot(normals[1])).toBeCloseTo(1, 5);
    // 凹四边形仅有 4 条外轮廓边，无内部对角线折边
    expect(countEdgeSegments(mesh.geometry, 25)).toBe(4);
  });

  it('prefers non-degenerate diagonal when 3 vertices of a quad are nearly collinear', () => {
    // 复现 3ds Max 单精度浮点导出误差：p0, p2, p3 几乎共线（Z 轴存在 6e-5 抖动）
    const src = [
      'v 0 15 0.000061',
      'v 240 83 0',
      'v 290 15 0',
      'v 240 15 0',
      'f 1 2 3 4',
    ].join('\n');

    const fixed = triangulateObjPolygons(src);
    const group = new OBJLoader().parse(fixed);
    const mesh = group.children[0] as THREE.Mesh;
    const normals = collectFaceNormals(mesh.geometry);
    expect(normals).toHaveLength(2);
    expect(normals[0].dot(normals[1])).toBeGreaterThan(0.999);
    // 仅 4 条外边，不应沿对角线或共线细片产生假边
    expect(countEdgeSegments(mesh.geometry, 25)).toBe(4);
  });

  it('triangulates concave 3D n-gons with negative indices and line continuations', () => {
    // 倾斜平面上的 U 型凹 8 边形，使用负索引与行续接符
    const src = [
      'v 0 0 0',
      'v 4 0 0',
      'v 4 3 3',
      'v 3 3 3',
      'v 3 1 1',
      'v 1 1 1',
      'v 1 3 3',
      'v 0 3 3',
      'f -8 -7 -6 -5 \\',
      '  -4 -3 -2 -1',
    ].join('\n');

    const fixed = triangulateObjPolygons(src);
    const group = new OBJLoader().parse(fixed);
    const mesh = group.children[0] as THREE.Mesh;
    const normals = collectFaceNormals(mesh.geometry);
    expect(normals).toHaveLength(6);
    for (let i = 1; i < normals.length; i++) {
      expect(normals[0].dot(normals[i])).toBeCloseTo(1, 5);
    }
    // 8 边形无内部假折边，只剩 8 条外轮廓边
    expect(countEdgeSegments(mesh.geometry, 25)).toBe(8);
  });
});

describe('createSharpEdgesGeometry', () => {
  it('matches THREE.EdgesGeometry on a standard box (12 edges)', () => {
    const box = new THREE.BoxGeometry(10, 20, 30);
    expect(countEdgeSegments(box, 25)).toBe(12);
    box.dispose();
  });

  it('suppresses spurious crease edges caused by float-noise collinear T-junction slivers', () => {
    // 构造精确复现 3ds Max 导出 T 型结的局部网格（与 Rectangle084 fi 93 拓扑一致）：
    // - 面 A（平墙，x = 0）：(0, 83, 0) - (0, 0, 0) - (0, 0, -50)  法线 +X
    // - 面 B（同平墙，x = 0）：(0, 83, 240) - (0, 83, 0) - (0, 15, 0)  法线 +X
    // - 细片 S（共线 T 型结桥接，p2/p3 存在 6e-5 浮点抖动导致法线偏斜 45°）：
    //     (0, 83, 0) - (0.000061, 0, 0.000061) - (0.000061, 15, 0.000061)
    // - 面 C（垂直凹口侧壁，z = 0，与平墙呈 90°）：
    //     (0.000061, 15, 0.000061) - (0.000061, 0, 0.000061) - (9, 0, 0.000061)  法线 +Z
    const p1 = [0, 83, 0];
    const p2 = [0.000061, 0, 0.000061];
    const p3 = [0.000061, 15, 0.000061];
    const pLeft = [0, 0, -50];
    const pRight = [0, 83, 240];
    const pNotch = [9, 0, 0.000061];

    const positions = new Float32Array([
      // 面 A（长边 p2 -> p1 与细片 S 的 p1 -> p2 反向共享）
      ...p2, ...p1, ...pLeft,
      // 面 B（短边 p1 -> p3 与细片 S 的 p3 -> p1 反向共享）
      ...pRight, ...p1, ...p3,
      // 共线桥接细片 S（3 点共线，含浮点抖动）
      ...p1, ...p2, ...p3,
      // 垂直凹口壁面 C（短边 p3 -> p2 与细片 S 的 p2 -> p3 反向共享）
      ...p3, ...p2, ...pNotch,
    ]);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // 原生 THREE.EdgesGeometry 会把细片 S 的三条边都判成 45° 折边（其中两条是平面上的伪垂线）
    const rawEdges = new THREE.EdgesGeometry(geom, 25);
    const rawCount = rawEdges.getAttribute('position').count / 2;
    rawEdges.dispose();

    // createSharpEdgesGeometry 继承平墙法线，去掉两条平面伪折边，只保留真实 90° 凹口折边及外边界
    const cleanEdges = createSharpEdgesGeometry(geom, 25);
    const cleanCount = cleanEdges.getAttribute('position').count / 2;
    cleanEdges.dispose();
    geom.dispose();

    expect(cleanCount).toBe(rawCount - 2);
  });

  it('drops isolated zero-area degenerate slivers without emitting noise edges', () => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 100, 0, 0, 50, 1e-6, 0], 3),
    );
    expect(countEdgeSegments(geom, 25)).toBe(0);
    geom.dispose();
  });
});
