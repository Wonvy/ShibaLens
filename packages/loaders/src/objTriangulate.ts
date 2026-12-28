import * as THREE from 'three';

/**
 * 预处理 OBJ 文本中的四边形与多边形面（f v0 v1 v2 v3 ...），按几何形状拆分为正确的三角形：
 *
 * Three.js 内置 OBJLoader 对 4 顶点及以上的面一律按顶点 0 做简单扇形剖分
 * （(0,1,2), (0,2,3), ...）。对于 3ds Max / SketchUp / Rhino / Blender 导出的
 * 凹四边形、含共线顶点的 T 型结四边形或凹多边形，盲目沿 0-2 对角线剖分会产生：
 * - 跨越凹口的重叠/反向法线三角形（导致着色异常、破面、预览出现斜穿平面的假边线）；
 * - 3 点共线的零面积退化细片（浮点舍入误差产生随机法线，触发折边线）。
 *
 * 仅当文本确实存在 4+ 顶点的 f 行时才执行扫描与重写；纯三角网格 OBJ 零开销直接原样返回。
 */

const MULTI_VERTEX_FACE_RE = /^[ \t]*f[ \t]+\S+[ \t]+\S+[ \t]+\S+[ \t]+\S+/m;

/**
 * 为四边形 (p0, p1, p2, p3) 选择正确的剖分对角线：
 * - 返回 false：沿 0-2 剖分为 (0,1,2) + (0,2,3)
 * - 返回 true ：沿 1-3 剖分为 (0,1,3) + (1,2,3)
 */
function shouldSplitQuad13(
  verts: number[],
  i0: number,
  i1: number,
  i2: number,
  i3: number,
): boolean {
  const x0 = verts[i0 * 3];
  const y0 = verts[i0 * 3 + 1];
  const z0 = verts[i0 * 3 + 2];
  const x1 = verts[i1 * 3];
  const y1 = verts[i1 * 3 + 1];
  const z1 = verts[i1 * 3 + 2];
  const x2 = verts[i2 * 3];
  const y2 = verts[i2 * 3 + 1];
  const z2 = verts[i2 * 3 + 2];
  const x3 = verts[i3 * 3];
  const y3 = verts[i3 * 3 + 1];
  const z3 = verts[i3 * 3 + 2];

  // 向量 (p1 - p0), (p2 - p0), (p3 - p0)
  const e10x = x1 - x0;
  const e10y = y1 - y0;
  const e10z = z1 - z0;
  const e20x = x2 - x0;
  const e20y = y2 - y0;
  const e20z = z2 - z0;
  const e30x = x3 - x0;
  const e30y = y3 - y0;
  const e30z = z3 - z0;

  // 剖分 A (0-2): T_A1 = (0,1,2), T_A2 = (0,2,3)
  const nA1x = e10y * e20z - e10z * e20y;
  const nA1y = e10z * e20x - e10x * e20z;
  const nA1z = e10x * e20y - e10y * e20x;

  const nA2x = e20y * e30z - e20z * e30y;
  const nA2y = e20z * e30x - e20x * e30z;
  const nA2z = e20x * e30y - e20y * e30x;

  // 剖分 B (1-3): T_B1 = (0,1,3), T_B2 = (1,2,3)
  const nB1x = e10y * e30z - e10z * e30y;
  const nB1y = e10z * e30x - e10x * e30z;
  const nB1z = e10x * e30y - e10y * e30x;

  const e21x = x2 - x1;
  const e21y = y2 - y1;
  const e21z = z2 - z1;
  const e31x = x3 - x1;
  const e31y = y3 - y1;
  const e31z = z3 - z1;

  const nB2x = e21y * e31z - e21z * e31y;
  const nB2y = e21z * e31x - e21x * e31z;
  const nB2z = e21x * e31y - e21y * e31x;

  const lA1 = Math.hypot(nA1x, nA1y, nA1z);
  const lA2 = Math.hypot(nA2x, nA2y, nA2z);
  const lB1 = Math.hypot(nB1x, nB1y, nB1z);
  const lB2 = Math.hypot(nB2x, nB2y, nB2z);

  const areaScale = Math.max(lA1, lA2, lB1, lB2);
  if (!(areaScale > 0)) return false;

  // 相对面积阈值：识别因 3 点共线 + 浮点误差产生的近零面积细片
  const degEps = areaScale * 1e-5;
  const validA1 = lA1 > degEps;
  const validA2 = lA2 > degEps;
  const validB1 = lB1 > degEps;
  const validB2 = lB2 > degEps;

  const dotA = validA1 && validA2 ? (nA1x * nA2x + nA1y * nA2y + nA1z * nA2z) / (lA1 * lA2) : 1;
  const dotB = validB1 && validB2 ? (nB1x * nB2x + nB1y * nB2y + nB1z * nB2z) / (lB1 * lB2) : 1;

  // ① 优先避免凹四边形折叠（两三角形法线反向，dot < 0）
  const foldA = validA1 && validA2 && dotA < 0;
  const foldB = validB1 && validB2 && dotB < 0;
  if (foldA && !foldB) return true;
  if (!foldA && foldB) return false;
  if (foldA && foldB) return dotB > dotA;

  // ② 两者均不折叠时，若一种剖分含退化共线细片而另一种两面均有效，选无退化细片的剖分
  const bothValidA = validA1 && validA2;
  const bothValidB = validB1 && validB2;
  if (!bothValidA && bothValidB) return true;
  if (bothValidA && !bothValidB) return false;

  // ③ 非共面扭曲四边形优先沿更平坦（二面角更小）的对角线剖分
  if (bothValidA && bothValidB && dotB > dotA + 1e-3) return true;

  return false;
}

/**
 * 对 5+ 顶点三维多边形做 Newell 法线拟合 + 局部正交投影 + Earcut 三角剖分。
 * 返回三角形顶点下标三元组（指向 indices/tokens 的 0..n-1）；失败时返回 null 由调用方回退扇形剖分。
 */
function triangulateNgon3D(verts: number[], vIndices: number[]): [number, number, number][] | null {
  // 去掉连续重复点（及与首点重合的尾点），保留原始局部下标映射
  const mapIdx: number[] = [];
  const ox = verts[vIndices[0] * 3];
  const oy = verts[vIndices[0] * 3 + 1];
  const oz = verts[vIndices[0] * 3 + 2];

  for (let i = 0; i < vIndices.length; i++) {
    const vi = vIndices[i];
    if (mapIdx.length > 0) {
      const prev = vIndices[mapIdx[mapIdx.length - 1]];
      if (
        prev === vi ||
        (verts[prev * 3] === verts[vi * 3] &&
          verts[prev * 3 + 1] === verts[vi * 3 + 1] &&
          verts[prev * 3 + 2] === verts[vi * 3 + 2])
      ) {
        continue;
      }
    }
    mapIdx.push(i);
  }
  while (mapIdx.length > 1) {
    const first = vIndices[mapIdx[0]];
    const last = vIndices[mapIdx[mapIdx.length - 1]];
    if (
      first === last ||
      (verts[first * 3] === verts[last * 3] &&
        verts[first * 3 + 1] === verts[last * 3 + 1] &&
        verts[first * 3 + 2] === verts[last * 3 + 2])
    ) {
      mapIdx.pop();
    } else {
      break;
    }
  }

  const m = mapIdx.length;
  if (m < 3) return null;
  if (m === 3) return [[mapIdx[0], mapIdx[1], mapIdx[2]]];
  if (m === 4) {
    const use13 = shouldSplitQuad13(
      verts,
      vIndices[mapIdx[0]],
      vIndices[mapIdx[1]],
      vIndices[mapIdx[2]],
      vIndices[mapIdx[3]],
    );
    return use13
      ? [
          [mapIdx[0], mapIdx[1], mapIdx[3]],
          [mapIdx[1], mapIdx[2], mapIdx[3]],
        ]
      : [
          [mapIdx[0], mapIdx[1], mapIdx[2]],
          [mapIdx[0], mapIdx[2], mapIdx[3]],
        ];
  }

  // Newell 法线（先平移至首点避免大坐标精度损失）
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < m; i++) {
    const a = vIndices[mapIdx[i]];
    const b = vIndices[mapIdx[(i + 1) % m]];
    const ax = verts[a * 3] - ox;
    const ay = verts[a * 3 + 1] - oy;
    const az = verts[a * 3 + 2] - oz;
    const bx = verts[b * 3] - ox;
    const by = verts[b * 3 + 1] - oy;
    const bz = verts[b * 3 + 2] - oz;
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (!(nLen > 1e-18)) return null;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  // 构造右手正交基 (U, V, N)，使 U × V = N，确保 2D 投影保持与原多边形一致的 CCW 绕序
  let hx = 1;
  let hy = 0;
  let hz = 0;
  if (Math.abs(nx) >= 0.9) {
    hx = 0;
    hy = 1;
  }
  // U = normalize(H × N)
  let ux = hy * nz - hz * ny;
  let uy = hz * nx - hx * nz;
  let uz = hx * ny - hy * nx;
  const uLen = Math.hypot(ux, uy, uz);
  if (!(uLen > 1e-12)) return null;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  // V = N × U
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const contour: THREE.Vector2[] = new Array(m);
  for (let i = 0; i < m; i++) {
    const vi = vIndices[mapIdx[i]];
    const dx = verts[vi * 3] - ox;
    const dy = verts[vi * 3 + 1] - oy;
    const dz = verts[vi * 3 + 2] - oz;
    contour[i] = new THREE.Vector2(dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz);
  }

  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  if (!tris.length) return null;

  const out: [number, number, number][] = new Array(tris.length);
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    out[i] = [mapIdx[a], mapIdx[b], mapIdx[c]];
  }
  return out;
}

function parseVertexIndex(token: string, vertCount: number): number {
  const slash = token.indexOf('/');
  const raw = parseInt(slash >= 0 ? token.slice(0, slash) : token, 10);
  if (!Number.isFinite(raw) || raw === 0) return -1;
  const idx = raw > 0 ? raw - 1 : vertCount + raw;
  return idx >= 0 && idx < vertCount ? idx : -1;
}

/**
 * 将 OBJ 文本中的四边形及多边形面（f 行 >= 4 个顶点）预剖分为几何正确的三角形面。
 * 保留所有顶点、法线、UV、材质、分组、平滑组与注释行原样不变。
 */
export function triangulateObjPolygons(rawText: string): string {
  const text = rawText.indexOf('\\') !== -1 ? rawText.replace(/\\\r?\n/g, '') : rawText;
  if (!MULTI_VERTEX_FACE_RE.test(text)) return rawText;

  const lines = text.split('\n');
  const verts: number[] = [];
  let vertCount = 0;
  let modified = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const trimmed = line.trim();
    if (trimmed.length < 2) continue;

    const c0 = trimmed.charCodeAt(0);
    const c1 = trimmed.charCodeAt(1);

    // 顶点坐标行：v x y z [r g b]
    if (c0 === 118 /* 'v' */ && (c1 === 32 || c1 === 9)) {
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 4) {
        verts.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
        vertCount++;
      }
      continue;
    }

    // 面行：f v0 v1 v2 ...
    if (c0 === 102 /* 'f' */ && (c1 === 32 || c1 === 9)) {
      const tokens = trimmed.split(/\s+/);
      const count = tokens.length - 1;
      if (count < 4) continue;

      const vIndices = new Array<number>(count);
      let ok = true;
      for (let k = 0; k < count; k++) {
        const vi = parseVertexIndex(tokens[k + 1], vertCount);
        if (vi < 0) {
          ok = false;
          break;
        }
        vIndices[k] = vi;
      }
      if (!ok) continue;

      if (count === 4) {
        if (shouldSplitQuad13(verts, vIndices[0], vIndices[1], vIndices[2], vIndices[3])) {
          const t0 = tokens[1];
          const t1 = tokens[2];
          const t2 = tokens[3];
          const t3 = tokens[4];
          lines[li] = `f ${t0} ${t1} ${t3}\nf ${t1} ${t2} ${t3}`;
          modified = true;
        }
        // 若 0-2 已是最优对角线，无需改写，OBJLoader 默认即按 0-2 剖分
      } else {
        const tris = triangulateNgon3D(verts, vIndices);
        if (tris && tris.length > 0) {
          const rebuilt = new Array<string>(tris.length);
          for (let k = 0; k < tris.length; k++) {
            const [a, b, c] = tris[k];
            rebuilt[k] = `f ${tokens[a + 1]} ${tokens[b + 1]} ${tokens[c + 1]}`;
          }
          lines[li] = rebuilt.join('\n');
          modified = true;
        }
      }
    }
  }

  return modified ? lines.join('\n') : rawText;
}
