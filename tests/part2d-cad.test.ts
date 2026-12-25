import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SHIBALENS_CAD_MAGIC,
  extractPartContours2D,
  layoutCadParts2D,
  parseShibaLensCadPayload,
  serializeShibaLensCadPayload,
  type ShibaLensCadPayload,
} from '../packages/core/src/part2d';
import { alignMatrix, analyzeParts } from '../packages/core/src/parts';
import { groupOrientationFixes } from '../packages/core/src/tile';
import { cadPayloadToDxf } from '../apps/web/src/export/dxf';
import { parseDxfText } from '../packages/loaders/src/dxf/dxfParser';

function makeBoardWithHoles(): THREE.Mesh {
  // 400 x 200 x 18 mm 板件，含 1 个 80x40 矩形通孔 + 1 个直径 20mm 圆形通孔
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(400, 0);
  shape.lineTo(400, 200);
  shape.lineTo(0, 200);
  shape.closePath();

  const rectHole = new THREE.Path();
  rectHole.moveTo(40, 60);
  rectHole.lineTo(120, 60);
  rectHole.lineTo(120, 100);
  rectHole.lineTo(40, 100);
  rectHole.closePath();
  shape.holes.push(rectHole);

  const circleHole = new THREE.Path();
  circleHole.absarc(280, 100, 10, 0, Math.PI * 2, false);
  shape.holes.push(circleHole);

  const geo = new THREE.ExtrudeGeometry(shape, { depth: 18, bevelEnabled: false, curveSegments: 32 });
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = '侧板01';
  mesh.userData.slPart = true;
  // 故意旋转到斜角，验证 1:1 摆正提取不受装配方向影响
  mesh.rotation.set(0.4, 0.7, -0.3);
  mesh.updateMatrixWorld(true);
  return mesh;
}

describe('part2d & ShibaCAD bridge', () => {
  it('aligns identical asymmetric parts to the same orientation when tiling/stacking', async () => {
    const lShape = new THREE.Shape();
    lShape.moveTo(0, 0);
    lShape.lineTo(300, 0);
    lShape.lineTo(300, 60);
    lShape.lineTo(80, 60);
    lShape.lineTo(80, 140);
    lShape.lineTo(0, 140);
    lShape.closePath();
    const geo = new THREE.ExtrudeGeometry(lShape, { depth: 15, bevelEnabled: false });
    const mk = (ry: number, x: number) => {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
      m.userData.slPart = true;
      m.rotation.set(-Math.PI / 2, 0, ry);
      m.position.set(x, 0, 0);
      return m;
    };
    const root = new THREE.Group();
    const a = mk(0, 0);
    const b = mk(Math.PI, 800);
    root.add(a, b);
    root.updateMatrixWorld(true);

    const { report, frames } = await analyzeParts(root, { mmPerUnit: 1 });
    expect(report.groups.length).toBe(1);
    // 模拟真实模型里的情况：第二件的外接盒方向取反（长、宽轴都反向 = 摆正后转了 180°）
    const fb = frames.get(b.id)!;
    const flipped = { ...fb, axes: [fb.axes[0].clone().negate(), fb.axes[1].clone().negate(), fb.axes[2].clone()] as typeof fb.axes };
    const items = [
      { obj: a, group: 0, frame: frames.get(a.id)! },
      { obj: b, group: 0, frame: flipped },
    ];
    const fixes = groupOrientationFixes(items);
    expect(fixes.size).toBe(1);

    // 摆正 + 修正后，两件的顶点集合应完全重合
    const pts = (it: (typeof items)[number]) => {
      const m = new THREE.Matrix4();
      const fix = fixes.get(it);
      if (fix) m.copy(fix);
      m.multiply(alignMatrix(it.obj, it.frame)).multiply(it.obj.matrixWorld);
      const pos = geo.getAttribute('position');
      const v = new THREE.Vector3();
      const out: string[] = [];
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        out.push(`${Math.round(v.x * 10)},${Math.round(v.y * 10)},${Math.round(v.z * 10)}`);
      }
      return new Set(out);
    };
    const pa = pts(items[0]);
    const pb = pts(items[1]);
    expect([...pb].every((p) => pa.has(p))).toBe(true);

    // 用同一个朝向修正提取 2D CAD 轮廓，两件输出的轮廓顶点集合也完全一致
    const c0 = extractPartContours2D(items[0].obj, items[0].frame, 1, fixes.get(items[0]));
    const c1 = extractPartContours2D(items[1].obj, items[1].frame, 1, fixes.get(items[1]));
    const norm = (pts2: [number, number][]) =>
      new Set(pts2.map(([x, y]) => `${Math.round(x * 10)},${Math.round(y * 10)}`));
    expect(norm(c1.contours[0].points)).toEqual(norm(c0.contours[0].points));
  });

  it('merges identical parts regardless of rotation and 3ds Max auto wire_ colors', async () => {
    const root = new THREE.Group();
    const a = makeBoardWithHoles();
    (a.material as THREE.Material).name = 'wire_085028177';
    const b = makeBoardWithHoles();
    b.material = new THREE.MeshStandardMaterial({ name: 'wire_028028177' });
    b.rotation.set(0, 0, Math.PI / 2);
    b.position.set(900, 0, 0);
    b.updateMatrixWorld(true);
    root.add(a, b);

    const { report } = await analyzeParts(root, { mmPerUnit: 1 });
    expect(report.groups.length).toBe(1);
    expect(report.groups[0].ids.length).toBe(2);
    expect(report.groups[0].materials).toEqual([]);
  });

  it('extracts exact 1:1 outer contour, rectangular through-hole, and circular hole from a rotated 3D board', async () => {
    const root = new THREE.Group();
    const board = makeBoardWithHoles();
    root.add(board);

    const analysis = await analyzeParts(root, { mmPerUnit: 1 });
    expect(analysis.report.parts.length).toBe(1);

    const frame = analysis.frames.get(board.id)!;
    const res = extractPartContours2D(board, frame, 1);

    expect(res.length).toBeCloseTo(400, 0);
    expect(res.width).toBeCloseTo(200, 0);
    expect(res.thickness).toBeCloseTo(18, 0);

    const outers = res.contours.filter((c) => c.kind === 'outer');
    const holes = res.contours.filter((c) => c.kind === 'throughHole');
    expect(outers.length).toBe(1);
    expect(outers[0].points.length).toBe(4); // 共线三角边合并后仅剩 4 个角点
    expect(holes.length).toBe(2);

    const circleHole = holes.find((h) => h.circle !== undefined);
    expect(circleHole).toBeDefined();
    expect(circleHole!.circle!.r).toBeCloseTo(10, 1);

    const rectHole = holes.find((h) => h.circle === undefined);
    expect(rectHole).toBeDefined();
    expect(rectHole!.points.length, JSON.stringify(rectHole!.points)).toBe(4);
  });

  it('serializes/parses SHIBALENS_CAD_V1 protocol and writes valid AC1015 DXF', async () => {
    const root = new THREE.Group();
    const board = makeBoardWithHoles();
    root.add(board);

    const analysis = await analyzeParts(root, { mmPerUnit: 1 });
    const frame = analysis.frames.get(board.id)!;
    const geo = extractPartContours2D(board, frame, 1);

    const parts = layoutCadParts2D([
      {
        code: 'A',
        name: '侧板01',
        length: geo.length,
        width: geo.width,
        thickness: geo.thickness,
        qty: 2,
        x: 0,
        y: 0,
        contours: geo.contours,
      },
    ]);

    const payload: ShibaLensCadPayload = {
      protocol: 'shibalens-cad',
      version: 1,
      source: 'ShibaLens',
      unit: 'mm',
      modelName: '测试柜体',
      mode: 'parts',
      stacked: true,
      parts,
    };

    const text = serializeShibaLensCadPayload(payload);
    expect(text.startsWith(SHIBALENS_CAD_MAGIC)).toBe(true);

    const parsed = parseShibaLensCadPayload(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.parts[0].name).toBe('侧板01');
    expect(parsed!.parts[0].qty).toBe(2);

    const dxf = cadPayloadToDxf(payload);
    const dxfDoc = parseDxfText(dxf);
    expect(dxfDoc.layers.has('外形')).toBe(true);
    expect(dxfDoc.layers.has('零件标注')).toBe(true);
    expect(dxfDoc.entities.some((e) => e.type === 'CIRCLE')).toBe(true);
    expect(dxfDoc.entities.some((e) => e.type === 'LWPOLYLINE' && e.closed)).toBe(true);
    expect(dxfDoc.entities.some((e) => e.type === 'TEXT')).toBe(true);
  });
});
