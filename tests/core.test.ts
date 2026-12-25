import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { extractLineArtBvh, optimizeLineArt, optimizeLineArtPaths } from '../packages/core/src/lineart';
import { lineArtToSvg } from '../apps/web/src/export/svg';
import { effectiveLineWidth, strokeStyle, strokeWidthMap } from '../apps/web/src/export/lineStyle';
import { areaAndVolume } from '../packages/core/src/model';
import { groupCode } from '../packages/core/src/parts';
import { resolveIllustrationPreviewStyle, resolveOutlinePassConfig } from '../packages/core/src/outline';
import { resolveViewportBackground } from '../packages/core/src/Viewer';

describe('areaAndVolume', () => {
  it('computes exact surface area and volume for a box and returns cached results for unchanged transform', () => {
    const geo = new THREE.BoxGeometry(2, 3, 4);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.updateMatrixWorld(true);

    const first = areaAndVolume(mesh);
    expect(first.area).toBeCloseTo(2 * (2 * 3 + 2 * 4 + 3 * 4), 5);
    expect(Math.abs(first.volume)).toBeCloseTo(24, 5);

    const second = areaAndVolume(mesh);
    expect(second).toEqual(first);

    mesh.scale.set(2, 2, 2);
    mesh.updateMatrixWorld(true);
    const scaled = areaAndVolume(mesh);
    expect(scaled.area).toBeCloseTo(first.area * 4, 4);
    expect(Math.abs(scaled.volume)).toBeCloseTo(24 * 8, 4);
  });
});

describe('groupCode', () => {
  it('generates spreadsheet-style alphabetical part codes', () => {
    expect(groupCode(0)).toBe('A');
    expect(groupCode(25)).toBe('Z');
    expect(groupCode(26)).toBe('AA');
    expect(groupCode(27)).toBe('AB');
  });
});

describe('optimizeLineArt', () => {
  it('removes tiny stray segments and merges nearly collinear overlapping segments', () => {
    const art = optimizeLineArt(
      {
        width: 200,
        height: 200,
        views: [
          {
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            paths: [
              { kind: 'crease', points: [0, 0, 0.2, 0] },
              { kind: 'crease', points: [10, 10, 50, 10] },
              { kind: 'crease', points: [12, 10.2, 48, 10.2] },
            ],
          },
        ],
      },
      { mergeDistance: 1, minLength: 1 },
    );

    const pts = art.views[0].paths;
    expect(pts.length).toBe(1);
    expect(pts[0].points[0]).toBeCloseTo(10, 1);
  });

  it('preserves closed loops instead of collapsing them in Douglas-Peucker and emits Z in SVG', () => {
    const circle: number[] = [];
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      circle.push(50 + Math.cos(a) * 10, 50 + Math.sin(a) * 10);
    }
    const art = optimizeLineArt(
      {
        width: 100,
        height: 100,
        views: [{ x: 0, y: 0, width: 100, height: 100, paths: [{ kind: 'silhouette', points: circle }] }],
      },
      { mergeDistance: 0.9, minLength: 1 },
    );

    expect(art.views[0].paths.length).toBe(1);
    const out = art.views[0].paths[0].points;
    // Closed circle of radius 10 should keep smooth curve fidelity (>= 12 vertices) and stay closed
    expect(out.length / 2).toBeGreaterThanOrEqual(12);
    expect(Math.hypot(out[0] - out[out.length - 2], out[1] - out[out.length - 1])).toBeLessThan(0.05);

    const svg = lineArtToSvg(art, 1.5);
    expect(svg).toContain('Z');
  });

  it('does not chew gaps at perpendicular corners, T-junctions, or silhouette-to-crease continuations', () => {
    const out = optimizeLineArtPaths(
      [
        // Horizontal silhouette from x=10..50
        { kind: 'silhouette', points: [10, 20, 50, 20] },
        // Perpendicular vertical crease meeting at (50, 20)
        { kind: 'crease', points: [50, 20, 50, 60] },
        // T-junction crease meeting midpoint (30, 20)
        { kind: 'crease', points: [30, 20, 30, 55] },
        // Collinear crease continuing smoothly past silhouette end (50, 20) -> (90, 20)
        { kind: 'crease', points: [50, 20, 90, 20] },
      ],
      { mergeDistance: 2.0, minLength: 1 },
    );

    const creases = out.filter((p) => p.kind === 'crease');
    expect(creases.length).toBe(3);

    const hasEndpointNear = (x: number, y: number) =>
      creases.some((p) => {
        const pts = p.points;
        return (
          Math.hypot(pts[0] - x, pts[1] - y) <= 0.1 ||
          Math.hypot(pts[pts.length - 2] - x, pts[pts.length - 1] - y) <= 0.1
        );
      });

    expect(hasEndpointNear(50, 20)).toBe(true);
    expect(hasEndpointNear(30, 20)).toBe(true);
    // Collinear continuation starts right at (50, 20) and reaches (90, 20) without a merge-sized gap
    const continuation = creases.find(
      (p) => Math.abs(p.points[1] - 20) < 0.1 && Math.abs(p.points[p.points.length - 1] - 20) < 0.1,
    );
    expect(continuation).toBeDefined();
    const minX = Math.min(continuation!.points[0], continuation!.points[continuation!.points.length - 2]);
    const maxX = Math.max(continuation!.points[0], continuation!.points[continuation!.points.length - 2]);
    expect(minX).toBeCloseTo(50, 1);
    expect(maxX).toBeCloseTo(90, 1);
  });

  it('merges a partially-covered closed loop cleanly across its seam without splitting into two arcs', () => {
    // Closed square (10,10)-(50,10)-(50,50)-(10,50)-(10,10); seam is at (10,10)
    // Cover ONLY the bottom edge (50,50)-(10,50) with a silhouette; the remaining 3 edges should stay ONE continuous path
    const out = optimizeLineArtPaths(
      [
        { kind: 'silhouette', points: [10, 50, 50, 50] },
        { kind: 'crease', points: [10, 10, 50, 10, 50, 50, 10, 50, 10, 10] },
      ],
      { mergeDistance: 1.0, minLength: 1 },
    );

    const creases = out.filter((p) => p.kind === 'crease');
    expect(creases.length).toBe(1);
    expect(creases[0].points.length).toBe(8); // 4 vertices: (10,50)->(10,10)->(50,10)->(50,50)
  });

  it('does not wrongly bridge close parallel strokes across small letters', () => {
    const out = optimizeLineArtPaths(
      [
        { kind: 'crease', points: [10, 10, 10, 30] },
        { kind: 'crease', points: [11.1, 10, 11.1, 30] },
      ],
      { mergeDistance: 0, minLength: 1 },
    );
    expect(out.length).toBe(2);
  });

  it('always deduplicates exact coincident and partially-split overlapping lines even when mergeDistance is 0', () => {
    const out = optimizeLineArtPaths(
      [
        { kind: 'silhouette', points: [10, 20, 110, 20] },
        // Reversed identical duplicate from adjacent CAD part
        { kind: 'silhouette', points: [110, 20, 10, 20] },
        // Differently-tessellated crease sitting right underneath silhouette
        { kind: 'crease', points: [10, 20, 60, 20] },
        { kind: 'crease', points: [60, 20, 110, 20] },
        // Self-overlapping backtrack fold A -> B -> A
        { kind: 'crease', points: [10, 50, 80, 50, 10, 50] },
      ],
      { mergeDistance: 0, minLength: 1 },
    );

    const sils = out.filter((p) => p.kind === 'silhouette');
    const creases = out.filter((p) => p.kind === 'crease');
    expect(sils.length).toBe(1);
    expect(sils[0].points).toEqual([10, 20, 110, 20]);
    // Coincident creases at y=20 are dropped; backtrack at y=50 collapses to single pass
    expect(creases.length).toBe(1);
    expect(creases[0].points).toEqual([10, 50, 80, 50]);
  });

  it('merges visually-overlapping strokes using per-kind strokeWidths and scales quad view SVG widths', () => {
    const sw = strokeWidthMap(1.5); // silhouette=1.275, crease=0.75
    // At distance 1.0px: two silhouettes (sum half-widths 1.275) visually overlap -> merge to 1;
    // two creases (sum half-widths 0.75) stay cleanly separated -> keep 2!
    const out = optimizeLineArtPaths(
      [
        { kind: 'silhouette', points: [10, 10, 90, 10] },
        { kind: 'silhouette', points: [10, 11.0, 90, 11.0] },
        { kind: 'crease', points: [10, 40, 90, 40] },
        { kind: 'crease', points: [10, 41.0, 90, 41.0] },
      ],
      { mergeDistance: 0.6, minLength: 1, strokeWidths: sw, strokeMergeFactor: 0.95 },
    );

    expect(out.filter((p) => p.kind === 'silhouette').length).toBe(1);
    expect(out.filter((p) => p.kind === 'crease').length).toBe(2);

    // Single view vs quad view SVG stroke widths
    const singleSvg = lineArtToSvg(
      { width: 200, height: 200, views: [{ x: 0, y: 0, width: 200, height: 200, paths: out }] },
      1.5,
    );
    const quadSvg = lineArtToSvg(
      {
        width: 400,
        height: 400,
        views: [
          { x: 0, y: 0, width: 200, height: 200, paths: out },
          { x: 200, y: 0, width: 200, height: 200, paths: out },
        ],
      },
      1.5,
    );
    const silSingle = Number(singleSvg.match(/data-kind="silhouette"[^>]*stroke-width="([^"]+)"/)?.[1]);
    const silQuad = Number(quadSvg.match(/data-kind="silhouette"[^>]*stroke-width="([^"]+)"/)?.[1]);
    expect(silSingle).toBeCloseTo(strokeStyle('silhouette', effectiveLineWidth(1.5, 1)).width, 2);
    expect(silQuad).toBeCloseTo(strokeStyle('silhouette', effectiveLineWidth(1.5, 2)).width, 2);
    expect(silQuad).toBeLessThan(silSingle);
  });
});

describe('extractLineArtBvh (3D HLR)', () => {
  it('extracts complete continuous outlines for 3D extruded letter B with flipped winding on oblique panel', () => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(24, 0);
    shape.absarc(24, 15, 15, -Math.PI / 2, Math.PI / 2, false);
    shape.absarc(22, 45, 15, -Math.PI / 2, Math.PI / 2, false);
    shape.lineTo(0, 60);
    shape.closePath();
    const h1 = new THREE.Path();
    h1.moveTo(10, 9);
    h1.lineTo(22, 9);
    h1.absarc(22, 15, 6, -Math.PI / 2, Math.PI / 2, false);
    h1.lineTo(10, 21);
    h1.closePath();
    const h2 = new THREE.Path();
    h2.moveTo(10, 39);
    h2.lineTo(21, 39);
    h2.absarc(21, 45, 6, -Math.PI / 2, Math.PI / 2, false);
    h2.lineTo(10, 51);
    h2.closePath();
    shape.holes.push(h1, h2);

    const buildLetterScene = (flipEveryThird: boolean) => {
      const root = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial();
      const panel = new THREE.Mesh(new THREE.BoxGeometry(120, 90, 20), mat);
      root.add(panel);

      const letterGeo = new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false, curveSegments: 10 });
      if (flipEveryThird) {
        const pos = letterGeo.getAttribute('position');
        const arr = pos.array as Float32Array;
        for (let t = 0; t + 8 < arr.length; t += 9) {
          if ((t / 9) % 3 === 0) {
            for (let k = 0; k < 3; k++) {
              const tmp = arr[t + 3 + k];
              arr[t + 3 + k] = arr[t + 6 + k];
              arr[t + 6 + k] = tmp;
            }
          }
        }
        pos.needsUpdate = true;
      }
      const letter = new THREE.Mesh(letterGeo, mat);
      letter.position.set(-20, -30, 10);
      root.add(letter);
      root.updateMatrixWorld(true);
      return root;
    };

    const cam = new THREE.PerspectiveCamera(35, 1, 1, 2000);
    cam.position.set(140, 90, 320);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    const cleanOpt = optimizeLineArtPaths(extractLineArtBvh(buildLetterScene(false), cam, 500, 500), {
      mergeDistance: 0.9,
      minLength: 1.0,
    });
    const flippedOpt = optimizeLineArtPaths(extractLineArtBvh(buildLetterScene(true), cam, 500, 500), {
      mergeDistance: 0.9,
      minLength: 1.0,
    });

    const totalLen = (list: typeof cleanOpt) =>
      list.reduce((sum, p) => {
        for (let i = 2; i < p.points.length; i += 2) {
          sum += Math.hypot(p.points[i] - p.points[i - 2], p.points[i + 1] - p.points[i - 1]);
        }
        return sum;
      }, 0);

    // Flipped-winding triangles must produce identical silhouette/crease coverage as clean winding
    expect(flippedOpt.length).toBe(cleanOpt.length);
    expect(totalLen(flippedOpt)).toBeCloseTo(totalLen(cleanOpt), 0);
    expect(flippedOpt.some((p) => p.kind === 'silhouette')).toBe(true);
    expect(flippedOpt.some((p) => p.kind === 'crease')).toBe(true);
    // Panel outer silhouette stays a single closed loop (never deleted by Douglas-Peucker)
    const closedLoops = flippedOpt.filter((p) => {
      const pts = p.points;
      return pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.1;
    });
    expect(closedLoops.length).toBeGreaterThanOrEqual(1);
    // Crease inner-hole and bevel arcs meet or tangentially merge into silhouettes without overshoot gaps
    const creaseArcs = flippedOpt.filter((p) => p.kind === 'crease' && p.points.length >= 10);
    expect(creaseArcs.length).toBeGreaterThanOrEqual(2);
    const silPaths = flippedOpt.filter((p) => p.kind === 'silhouette');
    const distToSeg = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
      return Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    };
    const minDistToSils = (x: number, y: number) => {
      let m = Infinity;
      for (const p of silPaths) {
        for (let i = 0; i + 3 < p.points.length; i += 2) {
          m = Math.min(m, distToSeg(x, y, p.points[i], p.points[i + 1], p.points[i + 2], p.points[i + 3]));
        }
      }
      return m;
    };
    let exactTouchCount = 0;
    for (const arc of creaseArcs) {
      const d0 = minDistToSils(arc.points[0], arc.points[1]);
      const d1 = minDistToSils(arc.points[arc.points.length - 2], arc.points[arc.points.length - 1]);
      expect(d0).toBeLessThanOrEqual(0.95);
      expect(d1).toBeLessThanOrEqual(0.95);
      if (d0 < 0.05) exactTouchCount++;
      if (d1 < 0.05) exactTouchCount++;
    }
    expect(exactTouchCount).toBeGreaterThanOrEqual(2);
  });

  it('keeps coplanar flush shapes fully visible and supports orthographic cameras and clipping planes', () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    const panel = new THREE.Mesh(new THREE.BoxGeometry(120, 80, 10), mat);
    root.add(panel);

    const rect = new THREE.Shape();
    rect.moveTo(-20, -15);
    rect.lineTo(20, -15);
    rect.lineTo(20, 15);
    rect.lineTo(-20, 15);
    rect.closePath();
    const flush = new THREE.Mesh(new THREE.ShapeGeometry(rect), mat);
    // Exact z = 5 coplanar with panel front face!
    flush.position.set(0, 0, 5);
    root.add(flush);
    root.updateMatrixWorld(true);

    const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
    cam.position.set(80, 50, 150);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    const raw = extractLineArtBvh(root, cam, 400, 400);
    const opt = optimizeLineArtPaths(raw, { mergeDistance: 0.9, minLength: 1.0 });
    // Flush rectangle must remain a complete closed crease loop
    const flushLoop = opt.find(
      (p) =>
        p.kind === 'crease' &&
        p.points.length === 10 &&
        Math.hypot(p.points[0] - p.points[8], p.points[1] - p.points[9]) < 0.1,
    );
    expect(flushLoop).toBeDefined();

    // Clipping plane x <= 0 should slice the model cleanly and reduce total projected length
    const clipped = extractLineArtBvh(root, cam, 400, 400, {}, [new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0)]);
    const totalLen = (list: typeof raw) =>
      list.reduce((sum, p) => {
        for (let i = 2; i < p.points.length; i += 2) {
          sum += Math.hypot(p.points[i] - p.points[i - 2], p.points[i + 1] - p.points[i - 1]);
        }
        return sum;
      }, 0);
    expect(totalLen(clipped)).toBeGreaterThan(0);
    expect(totalLen(clipped)).toBeLessThan(totalLen(raw) * 0.8);
  });

  it('does not chew gaps at acute converging corners (4°–15°) and unifies connected contours when requested', () => {
    // Two separate acute junctions: 8° at (0, 100) and 4° at (100, 100)
    const out = optimizeLineArtPaths(
      [
        { kind: 'silhouette', points: [0, 0, 0, 100] },
        { kind: 'crease', points: [14, 0, 0, 100] },
        { kind: 'silhouette', points: [100, 0, 100, 100] },
        { kind: 'crease', points: [107, 0, 100, 100] },
      ],
      { mergeDistance: 2.0, minLength: 1.0, strokeWidths: { silhouette: 2.0, crease: 1.2 }, strokeMergeFactor: 1.0 },
    );

    const creases = out.filter((p) => p.kind === 'crease');
    expect(creases.length).toBe(2);
    const hasVertex = (vx: number, vy: number) =>
      creases.some((c) => {
        const pts = c.points;
        return (
          Math.hypot(pts[0] - vx, pts[1] - vy) <= 0.05 ||
          Math.hypot(pts[pts.length - 2] - vx, pts[pts.length - 1] - vy) <= 0.05
        );
      });
    // Both 8° and 4° corners must connect right to the exact vertex (<= 0.05px, zero gap!)
    expect(hasVertex(0, 100)).toBe(true);
    expect(hasVertex(100, 100)).toBe(true);

    // unifyOutlines chains connected silhouette + crease into a single unbroken polyline
    const unified = optimizeLineArtPaths(
      [
        { kind: 'silhouette', points: [0, 0, 50, 0] },
        { kind: 'crease', points: [50, 0, 100, 0, 100, 40] },
      ],
      { mergeDistance: 0, minLength: 0.25, unifyOutlines: true },
    );
    expect(unified.length).toBe(1);
    expect(unified[0].kind).toBe('silhouette');
    expect(unified[0].points).toEqual([0, 0, 100, 0, 100, 40]);
  });

  it('preserves edges on grazing walls, STEP sharpEdges, and exact orthographic box silhouettes', () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    const boxGeo = new THREE.BoxGeometry(100, 60, 40);
    // Attach explicit B-rep style sharpEdges covering front face perimeter to verify incident-triangle skipping
    boxGeo.userData.slSharpEdges = new Float32Array([
      -50, -30, 20, 50, -30, 20,
      50, -30, 20, 50, 30, 20,
      50, 30, 20, -50, 30, 20,
      -50, 30, 20, -50, -30, 20,
    ]);
    const box = new THREE.Mesh(boxGeo, mat);
    root.add(box);
    root.updateMatrixWorld(true);

    // Exact front orthographic camera: side faces are strictly edge-on (dot = 0)
    const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 500);
    orthoCam.position.set(0, 0, 200);
    orthoCam.lookAt(0, 0, 0);
    orthoCam.updateMatrixWorld(true);
    orthoCam.updateProjectionMatrix();

    const orthoPaths = optimizeLineArtPaths(extractLineArtBvh(root, orthoCam, 400, 400), {
      mergeDistance: 0,
      minLength: 0.25,
    });
    // Outer perimeter of the box must be classified as silhouette (not downgraded to crease)
    const sils = orthoPaths.filter((p) => p.kind === 'silhouette');
    expect(sils.length).toBeGreaterThanOrEqual(1);
    const silLen = sils.reduce((sum, p) => {
      for (let i = 2; i < p.points.length; i += 2) sum += Math.hypot(p.points[i] - p.points[i - 2], p.points[i + 1] - p.points[i - 1]);
      return sum;
    }, 0);
    // Projected 100x60 box in 200x200 ortho frustum at 400x400 px -> 200x120 px rectangle -> perimeter 640 px
    expect(silLen).toBeCloseTo(640, 0);

    // Nearly edge-on grazing angle (2° off front): grazing wall edges must remain continuous with no breaks
    const grazingCam = new THREE.PerspectiveCamera(35, 1, 1, 2000);
    grazingCam.position.set(8, 5, 320);
    grazingCam.lookAt(0, 0, 0);
    grazingCam.updateMatrixWorld(true);
    grazingCam.updateProjectionMatrix();

    const grazingPaths = optimizeLineArtPaths(extractLineArtBvh(root, grazingCam, 400, 400), {
      mergeDistance: 0,
      minLength: 0.25,
      unifyOutlines: true,
    });
    const totalGrazingLen = grazingPaths.reduce((sum, p) => {
      for (let i = 2; i < p.points.length; i += 2) sum += Math.hypot(p.points[i] - p.points[i - 2], p.points[i + 1] - p.points[i - 1]);
      return sum;
    }, 0);
    // Front rectangle + visible grazing side edges must all survive intact
    expect(totalGrazingLen).toBeGreaterThan(550);
  });
});

describe('resolveViewportBackground', () => {
  it('always stays transparent when no model is loaded', () => {
    expect(
      resolveViewportBackground({
        hasModel: false,
        isDrawing: false,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'light',
        renderBg: 'color',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'transparent' });

    expect(
      resolveViewportBackground({
        hasModel: false,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'environment',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'transparent' });
  });

  it('ignores 3D illustration and render background settings for 2D drawings', () => {
    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'color',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'transparent' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'dark',
        renderBg: 'environment',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'clear', color: 0x16181d, hex: '#16181d' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'light',
        renderBg: 'theme',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'clear', color: 0xffffff, hex: '#ffffff' });
  });

  it('preserves 3D illustration, environment, custom color, and theme backgrounds', () => {
    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'dark',
        renderBg: 'color',
        renderBgColor: '#123456',
      }),
    ).toEqual({ kind: 'clear', color: '#ffffff', hex: '#ffffff' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'environment',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'environment' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'color',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'color', hex: '#20232a' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'theme',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'transparent' });
  });
});

describe('illustration preview outline configuration', () => {
  it('enables 2x supersampling on low/medium DPR and preserves distinct thin/medium/bold widths without clamping to 2px+', () => {
    const thin = resolveIllustrationPreviewStyle(1.0, false, 1);
    const medium = resolveIllustrationPreviewStyle(1.5, false, 1);
    const bold = resolveIllustrationPreviewStyle(2.2, false, 1);

    expect(thin.innerWidth).toBeLessThan(medium.innerWidth);
    expect(medium.innerWidth).toBeLessThan(bold.innerWidth);
    expect(thin.outerWidth).toBeLessThan(medium.outerWidth);
    expect(medium.outerWidth).toBeLessThan(bold.outerWidth);
    expect(thin.edgeOpacity).toBeLessThan(medium.edgeOpacity);
    expect(medium.edgeOpacity).toBeLessThan(bold.edgeOpacity);
    expect(thin.creases).toBe(false);
    expect(medium.creases).toBe(false);
    expect(bold.creases).toBe(true);

    const cfgThin = resolveOutlinePassConfig(1280, 800, 1, { width: thin.innerWidth, outerWidth: thin.outerWidth });
    const cfgMed = resolveOutlinePassConfig(1280, 800, 1, { width: medium.innerWidth, outerWidth: medium.outerWidth });
    expect(cfgThin.supersample).toBe(2);
    expect(cfgThin.samples).toBe(0);
    expect(cfgThin.targetWidth).toBe(2560);
    expect(cfgThin.targetHeight).toBe(1600);
    // Thin inner width stays sub-pixel (< 1 CSS px = < 2 target texels at 2x SSAA) and strictly finer than Medium
    expect(cfgThin.innerWidthPx).toBeLessThan(1.0);
    expect(cfgThin.innerWidthPx).toBeLessThan(cfgMed.innerWidthPx);
    expect(cfgThin.outerWidthPx).toBeLessThan(cfgMed.outerWidthPx);
  });

  it('uses 1x + 4x MSAA on 2x HiDPI screens or oversized targets while keeping matching CSS optical widths', () => {
    const med1x = resolveIllustrationPreviewStyle(1.5, false, 1);
    const med2x = resolveIllustrationPreviewStyle(1.5, false, 2);
    const cfg1x = resolveOutlinePassConfig(1280, 800, 1, { width: med1x.innerWidth, outerWidth: med1x.outerWidth });
    const cfg2x = resolveOutlinePassConfig(2560, 1600, 2, { width: med2x.innerWidth, outerWidth: med2x.outerWidth });

    expect(cfg2x.supersample).toBe(1);
    expect(cfg2x.samples).toBe(4);
    expect(cfg2x.targetWidth).toBe(2560);
    expect(cfg2x.innerWidthPx).toBeCloseTo(cfg1x.innerWidthPx, 5);
    expect(cfg2x.outerWidthPx).toBeCloseTo(cfg1x.outerWidthPx, 5);

    // Oversized 1x target gracefully falls back to 1x to stay within texture limits
    const huge = resolveOutlinePassConfig(3000, 2000, 1, { width: med1x.innerWidth, outerWidth: med1x.outerWidth }, 4096);
    expect(huge.supersample).toBe(1);
    expect(huge.samples).toBe(4);
  });

  it('scales down quad-view illustration stroke widths and tangent opacity for dense multi-view layouts', () => {
    const single = resolveIllustrationPreviewStyle(1.5, false, 1);
    const quad = resolveIllustrationPreviewStyle(1.5, true, 1);
    expect(quad.innerWidth).toBeLessThan(single.innerWidth);
    expect(quad.outerWidth).toBeLessThan(single.outerWidth);
    expect(quad.edgeOpacity).toBeLessThan(single.edgeOpacity);
    expect(quad.tangentOpacity).toBeLessThan(single.tangentOpacity);
  });
});
