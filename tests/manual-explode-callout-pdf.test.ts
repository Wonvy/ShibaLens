import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CalloutController,
  computePartTopLocalAnchor,
  resolvePartDefaultLayerName,
  resolvePartObjectName,
  selectPartsInScreenRect,
  type LineArt,
} from '@shibalens/core';
import { ExplodeController } from '../packages/core/src/explode';
import {
  compileFullBleedJpegPage,
  compileLineArtPdfPage,
  lineArtToPreviewSvg,
  writeMultiPagePdf,
} from '../apps/web/src/export/pdf';
import { lineArtToSvg } from '../apps/web/src/export/svg';

function makeBoxPart(name: string, w: number, h: number, d: number, pos: [number, number, number]): THREE.Mesh {
  const geom = new THREE.BoxGeometry(w, h, d);
  const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = name;
  mesh.position.set(...pos);
  mesh.userData.slPart = true;
  return mesh;
}

describe('Manual Explode, Marquee Selection, 3D Callouts & Multi-Page PDF Booklet', () => {
  it('translates multi-selected parts rigidly in world space regardless of rotated parent transforms and clusters trails', () => {
    const root = new THREE.Group();
    const normalGroup = new THREE.Group();
    const rotatedGroup = new THREE.Group();
    rotatedGroup.rotation.y = Math.PI / 2; // 局部 X/Z 与世界轴互换

    const railA = makeBoxPart('TopRail-A', 100, 20, 20, [-60, 100, 0]);
    const railB = makeBoxPart('TopRail-B', 100, 20, 20, [0, 100, -60]); // 经 rotatedGroup 旋转 90° 后位于世界 (+60, 100, 0)
    const baseRib = makeBoxPart('BaseRib', 20, 80, 20, [0, 40, 0]);

    normalGroup.add(railA, baseRib);
    rotatedGroup.add(railB);
    root.add(normalGroup, rotatedGroup);
    root.updateMatrixWorld(true);

    const beforeA = railA.getWorldPosition(new THREE.Vector3());
    const beforeB = railB.getWorldPosition(new THREE.Vector3());
    const beforeRib = baseRib.getWorldPosition(new THREE.Vector3());
    expect(beforeB.x).toBeCloseTo(-60, 3);

    const ctrl = new ExplodeController();
    ctrl.ensureRestParts(root);
    // 框选顶部两段弧条一起沿世界 +Y 上移 240mm，+Z 前移 50mm
    ctrl.setManualOffsetForParts([railA.id, railB.id], new THREE.Vector3(0, 240, 50));
    ctrl.apply(root, 'manual', 0, new THREE.Quaternion(), 200);

    const afterA = railA.getWorldPosition(new THREE.Vector3());
    const afterB = railB.getWorldPosition(new THREE.Vector3());
    const afterRib = baseRib.getWorldPosition(new THREE.Vector3());

    // 即使父级坐标系旋转了 90°，两个零件在世界坐标下的位移仍然严格一致！
    expect(afterA.x - beforeA.x).toBeCloseTo(0, 4);
    expect(afterA.y - beforeA.y).toBeCloseTo(240, 4);
    expect(afterA.z - beforeA.z).toBeCloseTo(50, 4);

    expect(afterB.x - beforeB.x).toBeCloseTo(0, 4);
    expect(afterB.y - beforeB.y).toBeCloseTo(240, 4);
    expect(afterB.z - beforeB.z).toBeCloseTo(50, 4);

    // 未选中的龙骨肋板纹丝不动
    expect(afterRib.distanceTo(beforeRib)).toBeLessThan(1e-6);

    // 同步移动的 2 段顶条智能聚合成 1 条清爽的中心装配轨迹虚线
    const trails = ctrl.getVisibleTrailSegments();
    expect(trails.length).toBe(1);
    expect(trails[0][1].y - trails[0][0].y).toBeCloseTo(240, 3);

    // 选中单件归位
    ctrl.clearManualOffsets([railA.id]);
    ctrl.apply(root, 'manual', 0, new THREE.Quaternion(), 200);
    expect(railA.getWorldPosition(new THREE.Vector3()).distanceTo(beforeA)).toBeLessThan(1e-5);
    expect(railB.getWorldPosition(new THREE.Vector3()).y - beforeB.y).toBeCloseTo(240, 4);
  });

  it('resolves default layer names (@layer, FBX layer groups, and Rhino layer materials) instead of arbitrary BOM codes', () => {
    const root = new THREE.Group();
    root.name = 'H.fbx';

    // 1. Rhino 3DM 未命名构件：名字为空且带 tree.unnamedPart，但 slProps['@layer'] 记录了真实图层名（支持嵌套图层 "::"）
    const rhinoRibD = makeBoxPart('', 18, 120, 40, [0, 0, 0]);
    rhinoRibD.userData.slNameKey = 'tree.unnamedPart';
    rhinoRibD.userData.slProps = { '@layer': '龙骨结构::D' };
    root.add(rhinoRibD);

    expect(resolvePartDefaultLayerName(rhinoRibD, root)).toBe('D');
    expect(resolvePartObjectName(rhinoRibD, root)).toBe('D');

    // 若构件在图层 D 上同时拥有独立物件名称，则默认图层返回 D，物件名称返回其显式名称
    const namedRib = makeBoxPart('主承重肋板', 18, 120, 40, [20, 0, 0]);
    namedRib.userData.slProps = { '@layer': 'D' };
    root.add(namedRib);
    expect(resolvePartDefaultLayerName(namedRib, root)).toBe('D');
    expect(resolvePartObjectName(namedRib, root)).toBe('主承重肋板');

    // 2. Rhino / CAD 导出的层级 FBX：父级 Group 为图层名 "L"，叶子网格为通用占位名 "Object_1"
    const fbxLayerGroup = new THREE.Group();
    fbxLayerGroup.name = 'L';
    const fbxMesh = makeBoxPart('Object_1', 18, 100, 30, [50, 0, 0]);
    fbxLayerGroup.add(fbxMesh);
    root.add(fbxLayerGroup);
    expect(resolvePartDefaultLayerName(fbxMesh, root)).toBe('L');

    // 3. 扁平 FBX / OBJ：节点名为通用占位 "Mesh_0"，但材质名继承了 Rhino 图层名 "H"
    const flatMesh = makeBoxPart('Mesh_0', 18, 100, 30, [-50, 0, 0]);
    (flatMesh.material as THREE.Material).name = 'H';
    flatMesh.userData.slOrig = flatMesh.material;
    root.add(flatMesh);
    expect(resolvePartDefaultLayerName(flatMesh, root)).toBe('H');
  });

  it('distinguishes CAD Window (left-to-right contain) and Crossing (right-to-left touch) marquee selection', () => {
    const scene = new THREE.Group();
    const topSmall = makeBoxPart('TopSmall', 20, 10, 10, [0, 40, 0]);
    const tallSpan = makeBoxPart('TallSpan', 20, 90, 10, [0, 10, 0]); // 从 y=-35 跨到 y=+55
    const bottomPart = makeBoxPart('Bottom', 30, 10, 10, [0, -45, 0]);
    scene.add(topSmall, tallSpan, bottomPart);
    scene.updateMatrixWorld(true);

    const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 500);
    cam.position.set(0, 0, 200);
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    // 选框覆盖上半区 y ∈ [20, 70] -> 屏幕高度 200px 下对应 py ∈ [30, 80]
    const windowHits = selectPartsInScreenRect({
      parts: [topSmall, tallSpan, bottomPart],
      camera: cam,
      width: 200,
      height: 200,
      x0: 40,
      y0: 25,
      x1: 160,
      y1: 78,
      crossing: false,
    });
    // Window 包含选：只有完全落在选框内的 topSmall 被选中，跨出底边的 tallSpan 不被误选
    expect(windowHits).toEqual([topSmall.id]);

    const crossingHits = selectPartsInScreenRect({
      parts: [topSmall, tallSpan, bottomPart],
      camera: cam,
      width: 200,
      height: 200,
      x0: 160,
      y0: 25,
      x1: 40,
      y1: 78,
      crossing: true,
    });
    // Crossing 碰触选：topSmall 与穿过选框下边界的 tallSpan 均被选中，远处的 bottomPart 不被选中
    expect(crossingHits).toContain(topSmall.id);
    expect(crossingHits).toContain(tallSpan.id);
    expect(crossingHits).not.toContain(bottomPart.id);
  });

  it('tracks 3D callout anchors automatically when parts move, isolates by Scene View, and aligns columns', () => {
    const host = { appendChild: () => {} } as unknown as HTMLElement;
    // 在无 DOM 测试环境中模拟轻量容器或使用最小 stub
    const origDoc = globalThis.document;
    const makeStubEl = (): Record<string, unknown> => ({
      style: {},
      setAttribute: () => {},
      appendChild: () => {},
      replaceChildren: () => {},
      remove: () => {},
    });
    if (!origDoc) {
      (globalThis as unknown as { document: unknown }).document = {
        createElementNS: () => makeStubEl(),
      };
    }

    try {
      const part = makeBoxPart('Rib-D', 18, 120, 40, [30, 0, 0]);
      part.updateMatrixWorld(true);
      const topAnchor = computePartTopLocalAnchor(part);
      expect(topAnchor[1]).toBeCloseTo(60, 2);

      const cam = new THREE.OrthographicCamera(-200, 200, 200, -200, 0.1, 1000);
      cam.position.set(0, 0, 300);
      cam.lookAt(0, 0, 0);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);

      const ctrl = new CalloutController(host);
      ctrl.setActiveViewId('view-explode');
      const [created] = ctrl.addItems([
        {
          kind: 'point',
          partId: part.id,
          partPath: '0',
          localAnchor: topAnchor,
          code: 'D',
          title: '竖向弧肋',
          detail: '18mm 桦木多层板\n预开灯带槽',
          offset2d: [80, -40],
          refSpan: 400,
          showLeader: true,
          visible: true,
          viewId: 'view-explode',
        },
      ]);
      expect(created.code).toBe('D');

      const resolveObj = (it: { partId?: number }) => (it.partId === part.id ? part : null);
      const projBefore = ctrl.projectForCamera({
        resolveObject: resolveObj,
        camera: cam,
        width: 400,
        height: 400,
        colorCtx: { lightBackground: true, paper: true },
      });
      expect(projBefore.length).toBe(1);
      const anchorYBefore = projBefore[0].anchor2d![1];

      // 手动将零件沿 +Y 上移 80 个单位：引线锚点与卡片框自动同步上移（屏幕 Y 减小 80px）！
      part.position.y += 80;
      part.updateMatrixWorld(true);
      const projAfter = ctrl.projectForCamera({
        resolveObject: resolveObj,
        camera: cam,
        width: 400,
        height: 400,
        colorCtx: { lightBackground: true, paper: true },
      });
      expect(projAfter[0].anchor2d![1]).toBeCloseTo(anchorYBefore - 80, 2);
      expect(projAfter[0].detailLines.length).toBe(2);

      // 切换到另一张场景视图页时，爆炸页专属引线自动隐藏不串页
      ctrl.setActiveViewId('view-overview');
      const projOtherView = ctrl.projectForCamera({
        resolveObject: resolveObj,
        camera: cam,
        width: 400,
        height: 400,
        colorCtx: { lightBackground: true, paper: true },
      });
      expect(projOtherView.length).toBe(0);

      // 切回爆炸视图页并执行一键左右列对齐
      ctrl.setActiveViewId('view-explode');
      const aligned = ctrl.alignVisibleToColumns({
        resolveObject: resolveObj,
        camera: cam,
        width: 400,
        height: 400,
        modelBox: new THREE.Box3(new THREE.Vector3(-80, -80, -20), new THREE.Vector3(80, 140, 20)),
      });
      expect(aligned).toBe(1);
    } finally {
      if (!origDoc) {
        delete (globalThis as unknown as { document?: unknown }).document;
      }
    }
  });

  it('compiles multi-page hybrid PDF booklet combining pure vector CJK callout pages, trails, and raster/BOM pages', async () => {
    const artPage1: LineArt = {
      width: 600,
      height: 400,
      views: [
        {
          x: 0,
          y: 0,
          width: 600,
          height: 400,
          paths: [{ kind: 'silhouette', points: [60, 60, 540, 60, 540, 340, 60, 340, 60, 60] }],
          trails: [[300, 220, 300, 90]],
          callouts: [
            {
              id: 'cal-1',
              kind: 'point',
              style: 'leader',
              showLeader: true,
              color: '#dc2626',
              bgFill: '#ffffff',
              borderColor: '#dc2626',
              textColor: '#dc2626',
              subTextColor: '#475569',
              codeBg: '#dc2626',
              codeFg: '#ffffff',
              lineWidth: 1.35,
              fontSize: 12.5,
              detailFontSize: 10.5,
              anchor2d: [300, 90],
              terminator: { x: 300, y: 90, dx: -0.7, dy: 0.7, kind: 'arrow', size: 8 },
              segments: [
                { x1: 300, y1: 90, x2: 360, y2: 50 },
                { x1: 360, y1: 50, x2: 490, y2: 50 },
              ],
              box: { cx: 425, cy: 48, w: 130, h: 38, radius: 4 },
              code: 'D',
              titleLines: ['顶弧收口条'],
              detailLines: ['18mm 桦木多层板'],
            },
          ],
        },
      ],
    };

    // 验证 SVG 导出同时包含爆炸轨迹虚线与三维引线标注图层
    const exportedSvg = lineArtToSvg(artPage1, 1.0, 'Exploded Frame');
    expect(exportedSvg).toContain('data-kind="explode-trail"');
    expect(exportedSvg).toContain('data-layer="callouts"');
    expect(exportedSvg).toContain('顶弧收口条');

    // 验证 PDF 实时预览 SVG 一致性
    const preview = lineArtToPreviewSvg(artPage1, 0.8, { pageText: '1 / 3' });
    expect(preview.svg).toContain('data-layer="explode-trails"');
    expect(preview.svg).toContain('data-layer="callouts"');
    expect(preview.svg).toContain('18mm 桦木多层板');

    // 编译第 1 页（纯矢量中文标注拆解页）、第 2 页（正视图纯矢量页）、第 3 页（模拟 BOM 画布 JPEG 页）
    const p1 = compileLineArtPdfPage(artPage1, 0.8, { pageText: '1 / 3' });
    const p2 = compileLineArtPdfPage(
      { ...artPage1, views: [{ ...artPage1.views[0], callouts: undefined, trails: undefined }] },
      0.8,
      { pageText: '2 / 3' },
    );
    const p3 = compileFullBleedJpegPage({ data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 1240, height: 1754 }, 595.28, 841.89);

    const booklet = writeMultiPagePdf([p1, p2, p3], '弧形吧台完整交付图册');
    expect(booklet.type).toBe('application/pdf');
    const rawPdf = new TextDecoder('latin1').decode(new Uint8Array(await booklet.arrayBuffer()));
    expect(rawPdf.startsWith('%PDF-1.4')).toBe(true);
    expect(rawPdf).toContain('/Count 3');
    expect(rawPdf).toContain('/Encoding /UniGB-UTF16-H');
    expect(rawPdf).toContain('/Subtype /Image');
    expect(rawPdf).toContain('%%EOF');
  });
});
