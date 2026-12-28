import * as THREE from 'three';

/**
 * 共线退化细片判定阈值：|cross(ab, ac)| / maxEdgeLen² <= SLIVER_RATIO。
 * 3ds Max / SketchUp / CAD 导出器常在 T 型结处插入 3 点几乎共线的桥接三角形以保持流形闭合，
 * 浮点舍入噪声（~1e-5 mm）会令这类近零面积细片产生任意方向的伪法线，导致普通 EdgesGeometry
 * 在完全平坦的面上画出多余的折边线。
 */
export const SLIVER_AREA_RATIO = 1e-5;

/**
 * 构建折边几何体（替代裸 THREE.EdgesGeometry）：
 * - 对正常三角形，行为与 THREE.EdgesGeometry 完全一致（按相邻面夹角阈值与开放边界筛选边）；
 * - 对 3 点几乎共线的 T 型结桥接细片，不信任其浮点噪声法线，而是沿其最长边（次选其余边）
 *   从相邻有效三角形继承真实面法线，避免在共面平面上产生伪折边，同时不破坏流形闭合。
 */
export function createSharpEdgesGeometry(
  geometry: THREE.BufferGeometry,
  thresholdAngle = 1,
): THREE.BufferGeometry {
  const outGeo = new THREE.BufferGeometry();
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count < 3) {
    outGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    return outGeo;
  }

  const precision = 1e4;
  const thresholdDot = Math.cos(THREE.MathUtils.DEG2RAD * thresholdAngle);
  const indexAttr = geometry.getIndex();
  const indexCount = indexAttr ? indexAttr.count : pos.count;
  const triCount = Math.floor(indexCount / 3);
  if (triCount < 1) {
    outGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    return outGeo;
  }

  const vKey = (i: number) =>
    `${Math.round(pos.getX(i) * precision)},${Math.round(pos.getY(i) * precision)},${Math.round(pos.getZ(i) * precision)}`;

  const normals = new Float32Array(triCount * 3);
  /** 0 = 有效面, 1 = 共线细片（需继承邻面法线）, 2 = 顶点重合退化面（跳过） */
  const state = new Uint8Array(triCount);
  const longestEdge = new Uint8Array(triCount);
  const triVerts = new Uint32Array(triCount * 3);
  const triKeys = new Array<string>(triCount * 3);
  let sliverCount = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
    triVerts[t * 3] = i0;
    triVerts[t * 3 + 1] = i1;
    triVerts[t * 3 + 2] = i2;

    const k0 = vKey(i0);
    const k1 = vKey(i1);
    const k2 = vKey(i2);
    triKeys[t * 3] = k0;
    triKeys[t * 3 + 1] = k1;
    triKeys[t * 3 + 2] = k2;

    if (k0 === k1 || k1 === k2 || k2 === k0) {
      state[t] = 2;
      continue;
    }

    const ax = pos.getX(i0);
    const ay = pos.getY(i0);
    const az = pos.getZ(i0);
    const bx = pos.getX(i1);
    const by = pos.getY(i1);
    const bz = pos.getZ(i1);
    const cx = pos.getX(i2);
    const cy = pos.getY(i2);
    const cz = pos.getZ(i2);

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const bcx = cx - bx;
    const bcy = cy - by;
    const bcz = cz - bz;
    const cax = ax - cx;
    const cay = ay - cy;
    const caz = az - cz;

    const e0Sq = abx * abx + aby * aby + abz * abz;
    const e1Sq = bcx * bcx + bcy * bcy + bcz * bcz;
    const e2Sq = cax * cax + cay * cay + caz * caz;
    let maxESq = e0Sq;
    let maxIdx = 0;
    if (e1Sq > maxESq) {
      maxESq = e1Sq;
      maxIdx = 1;
    }
    if (e2Sq > maxESq) {
      maxESq = e2Sq;
      maxIdx = 2;
    }

    const acx = -cax;
    const acy = -cay;
    const acz = -caz;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz);

    if (nLen <= maxESq * SLIVER_AREA_RATIO) {
      state[t] = 1;
      longestEdge[t] = maxIdx;
      sliverCount++;
      if (nLen > 0) {
        normals[t * 3] = nx / nLen;
        normals[t * 3 + 1] = ny / nLen;
        normals[t * 3 + 2] = nz / nLen;
      }
    } else {
      normals[t * 3] = nx / nLen;
      normals[t * 3 + 1] = ny / nLen;
      normals[t * 3 + 2] = nz / nLen;
    }
  }

  // 仅当网格中确实存在共线细片时，才按需索引相关边并继承相邻有效面法线（正常网格零额外开销）
  if (sliverCount > 0) {
    const neededEdges = new Set<string>();
    for (let t = 0; t < triCount; t++) {
      if (state[t] !== 1) continue;
      for (let j = 0; j < 3; j++) {
        const ka = triKeys[t * 3 + j];
        const kb = triKeys[t * 3 + ((j + 1) % 3)];
        neededEdges.add(`${ka}_${kb}`);
        neededEdges.add(`${kb}_${ka}`);
      }
    }

    const validHalfEdge = new Map<string, number>();
    for (let t = 0; t < triCount; t++) {
      if (state[t] !== 0) continue;
      for (let j = 0; j < 3; j++) {
        const key = `${triKeys[t * 3 + j]}_${triKeys[t * 3 + ((j + 1) % 3)]}`;
        if (neededEdges.has(key) && !validHalfEdge.has(key)) {
          validHalfEdge.set(key, t);
        }
      }
    }

    for (let t = 0; t < triCount; t++) {
      if (state[t] !== 1) continue;
      const base = longestEdge[t];
      let resolved = false;
      // 优先沿最长边继承（T 型结桥接细片的最长边正对跨过该 T 结的完整大面）
      for (let step = 0; step < 3; step++) {
        const j = (base + step) % 3;
        const jn = (j + 1) % 3;
        const ka = triKeys[t * 3 + j];
        const kb = triKeys[t * 3 + jn];
        let sib = validHalfEdge.get(`${kb}_${ka}`);
        let sign = 1;
        if (sib === undefined) {
          sib = validHalfEdge.get(`${ka}_${kb}`);
          sign = -1;
        }
        if (sib !== undefined) {
          normals[t * 3] = normals[sib * 3] * sign;
          normals[t * 3 + 1] = normals[sib * 3 + 1] * sign;
          normals[t * 3 + 2] = normals[sib * 3 + 2] * sign;
          resolved = true;
          break;
        }
      }
      // 孤立无有效邻面的退化零面积细片直接跳过，避免绘制随机噪点边
      if (!resolved) state[t] = 2;
    }
  }

  // 与 THREE.EdgesGeometry 一致的半边配对与折角筛选
  const edgeData = new Map<string, { index0: number; index1: number; nx: number; ny: number; nz: number } | null>();
  const vertices: number[] = [];

  for (let t = 0; t < triCount; t++) {
    if (state[t] === 2) continue;
    const nx = normals[t * 3];
    const ny = normals[t * 3 + 1];
    const nz = normals[t * 3 + 2];

    for (let j = 0; j < 3; j++) {
      const jn = (j + 1) % 3;
      const k0 = triKeys[t * 3 + j];
      const k1 = triKeys[t * 3 + jn];
      const hash = `${k0}_${k1}`;
      const reverseHash = `${k1}_${k0}`;
      const sibling = edgeData.get(reverseHash);

      if (sibling) {
        if (nx * sibling.nx + ny * sibling.ny + nz * sibling.nz <= thresholdDot) {
          const i0 = triVerts[t * 3 + j];
          const i1 = triVerts[t * 3 + jn];
          vertices.push(
            pos.getX(i0),
            pos.getY(i0),
            pos.getZ(i0),
            pos.getX(i1),
            pos.getY(i1),
            pos.getZ(i1),
          );
        }
        edgeData.set(reverseHash, null);
      } else if (!edgeData.has(hash)) {
        edgeData.set(hash, {
          index0: triVerts[t * 3 + j],
          index1: triVerts[t * 3 + jn],
          nx,
          ny,
          nz,
        });
      }
    }
  }

  for (const edge of edgeData.values()) {
    if (!edge) continue;
    const { index0, index1 } = edge;
    vertices.push(
      pos.getX(index0),
      pos.getY(index0),
      pos.getZ(index0),
      pos.getX(index1),
      pos.getY(index1),
      pos.getZ(index1),
    );
  }

  outGeo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  return outGeo;
}
