/**
 * 生成内置示例模型（全部为原创几何体，可随项目分发）。
 * 用法：npm run samples
 * 输出：apps/web/public/samples/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { create } from 'openskp';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/web/public/samples');
fs.mkdirSync(OUT, { recursive: true });

// ───────────────────────── 几何体工具 ─────────────────────────

function box(w, h, d, x = 0, y = 0, z = 0) {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

/** 沿 Z 轴的圆柱 */
function cylinderZ(r, len, x = 0, y = 0, z = 0, seg = 40) {
  return new THREE.CylinderGeometry(r, r, len, seg).rotateX(Math.PI / 2).translate(x, y, z);
}

function cylinderY(r, h, x = 0, y = 0, z = 0, seg = 40) {
  return new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z);
}

/** 简化齿轮：梯形齿 + 中心轴孔，沿 Z 轴拉伸 */
function gear(teeth, radius, toothDepth, thickness, bore) {
  const shape = new THREE.Shape();
  const root = radius - toothDepth;
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const pts = [
      [root, a],
      [radius, a + step * 0.18],
      [radius, a + step * 0.48],
      [root, a + step * 0.66],
    ];
    pts.forEach(([r, ang], k) => {
      const x = r * Math.cos(ang);
      const y = r * Math.sin(ang);
      if (i === 0 && k === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 32 }).translate(0, 0, -thickness / 2);
}

function triangles(geometry) {
  const g = geometry.index ? geometry : geometry;
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const index = g.index ? Array.from(g.index.array) : Array.from({ length: pos.count }, (_, i) => i);
  return { pos, nor, index };
}

// ───────────────────────── OBJ：齿轮箱 ─────────────────────────

function writeGearbox() {
  const mats = {
    housing: [0.45, 0.52, 0.62, 1],
    block: [0.28, 0.3, 0.34, 1],
    steel: [0.74, 0.76, 0.8, 1],
    brass: [0.86, 0.62, 0.24, 1],
    copper: [0.82, 0.45, 0.28, 1],
    cover: [0.55, 0.78, 0.95, 0.35],
    bolt: [0.2, 0.21, 0.24, 1],
  };
  const parts = [
    ['Base plate', 'housing', box(200, 12, 120, 0, 6, 0)],
    ['Bearing block A1', 'block', box(30, 62, 18, -40, 43, -46)],
    ['Bearing block A2', 'block', box(30, 62, 18, -40, 43, 46)],
    ['Bearing block B1', 'block', box(30, 62, 18, 45, 43, -46)],
    ['Bearing block B2', 'block', box(30, 62, 18, 45, 43, 46)],
    ['Input shaft', 'steel', cylinderZ(8, 150, -40, 62, 0)],
    ['Output shaft', 'steel', cylinderZ(8, 150, 45, 62, 0)],
    ['Pinion gear', 'brass', gear(18, 38, 5, 16, 8).translate(-40, 62, 0)],
    ['Driven gear', 'copper', gear(22, 47, 5, 16, 8).translate(45, 62, 0)],
    ['Cover', 'cover', box(200, 6, 120, 0, 122, 0)],
    ['Bolt 1', 'bolt', cylinderY(6, 22, -88, 17, -48, 20)],
    ['Bolt 2', 'bolt', cylinderY(6, 22, 88, 17, -48, 20)],
    ['Bolt 3', 'bolt', cylinderY(6, 22, -88, 17, 48, 20)],
    ['Bolt 4', 'bolt', cylinderY(6, 22, 88, 17, 48, 20)],
  ];
  let obj = '# ShibaLens sample: gearbox (units: mm, Y up)\nmtllib gearbox.mtl\n';
  let base = 1;
  for (const [name, mat, geometry] of parts) {
    const { pos, nor, index } = triangles(geometry);
    obj += `o ${name}\nusemtl ${mat}\n`;
    for (let i = 0; i < pos.count; i++) obj += `v ${pos.getX(i).toFixed(4)} ${pos.getY(i).toFixed(4)} ${pos.getZ(i).toFixed(4)}\n`;
    for (let i = 0; i < nor.count; i++) obj += `vn ${nor.getX(i).toFixed(4)} ${nor.getY(i).toFixed(4)} ${nor.getZ(i).toFixed(4)}\n`;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i] + base, index[i + 1] + base, index[i + 2] + base];
      obj += `f ${a}//${a} ${b}//${b} ${c}//${c}\n`;
    }
    base += pos.count;
  }
  let mtl = '# ShibaLens sample materials\n';
  for (const [name, [r, g, b, a]] of Object.entries(mats)) {
    mtl += `newmtl ${name}\nKd ${r} ${g} ${b}\nKs 0.2 0.2 0.2\nNs 40\nd ${a}\n\n`;
  }
  fs.writeFileSync(path.join(OUT, 'gearbox.obj'), obj);
  fs.writeFileSync(path.join(OUT, 'gearbox.mtl'), mtl);
}

// ───────────────────────── GLB：机械臂（多层级） ─────────────────────────

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

function writeGlb(fileName, rootNode, materials) {
  const json = {
    asset: { version: '2.0', generator: 'ShibaLens samples' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [],
    meshes: [],
    materials: materials.map(([name, rgb, metal = 0.1, rough = 0.5]) => ({
      name,
      pbrMetallicRoughness: { baseColorFactor: [...rgb.map(srgbToLinear), 1], metallicFactor: metal, roughnessFactor: rough },
    })),
    accessors: [],
    bufferViews: [],
    buffers: [],
  };
  const chunks = [];
  let offset = 0;
  const addView = (typed, target) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    chunks.push(bytes, Buffer.alloc(pad));
    offset += bytes.length + pad;
    return json.bufferViews.length - 1;
  };
  const addMesh = (name, geometry, material) => {
    const g = geometry.index ? geometry : geometry;
    g.computeVertexNormals();
    g.computeBoundingBox();
    const pos = new Float32Array(g.getAttribute('position').array);
    const nor = new Float32Array(g.getAttribute('normal').array);
    const idx = new Uint32Array(g.index ? g.index.array : Array.from({ length: pos.length / 3 }, (_, i) => i));
    const bb = g.boundingBox;
    json.accessors.push({ bufferView: addView(pos, 34962), componentType: 5126, count: pos.length / 3, type: 'VEC3', min: bb.min.toArray(), max: bb.max.toArray() });
    json.accessors.push({ bufferView: addView(nor, 34962), componentType: 5126, count: nor.length / 3, type: 'VEC3' });
    json.accessors.push({ bufferView: addView(idx, 34963), componentType: 5125, count: idx.length, type: 'SCALAR' });
    const a = json.accessors.length;
    json.meshes.push({ name, primitives: [{ attributes: { POSITION: a - 3, NORMAL: a - 2 }, indices: a - 1, material }] });
    return json.meshes.length - 1;
  };
  const addNode = (n) => {
    const index = json.nodes.length;
    const node = { name: n.name };
    json.nodes.push(node);
    if (n.t) node.translation = n.t;
    if (n.rz) node.rotation = [0, 0, Math.sin(n.rz / 2), Math.cos(n.rz / 2)];
    if (n.geometry) node.mesh = addMesh(n.name, n.geometry, n.material);
    if (n.children?.length) node.children = n.children.map(addNode);
    return index;
  };
  addNode(rootNode);
  const bin = Buffer.concat(chunks);
  json.buffers.push({ byteLength: bin.length });
  let jsonBuf = Buffer.from(JSON.stringify(json));
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + bin.length, 8);
  const chunkHeader = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  fs.writeFileSync(
    path.join(OUT, fileName),
    Buffer.concat([header, chunkHeader(jsonBuf.length, 0x4e4f534a), jsonBuf, chunkHeader(bin.length, 0x004e4942), bin]),
  );
}

function writeRobotArm() {
  const M = { dark: 0, orange: 1, white: 2, joint: 3 };
  const materials = [
    ['Graphite', [0.22, 0.24, 0.28], 0.2, 0.6],
    ['Safety orange', [1.0, 0.45, 0.1], 0.05, 0.45],
    ['Painted white', [0.93, 0.94, 0.95], 0.05, 0.4],
    ['Joint', [0.35, 0.37, 0.42], 0.6, 0.35],
  ];
  const root = {
    name: 'Robot arm',
    children: [
      {
        name: 'Base',
        geometry: cylinderY(0.2, 0.08),
        material: M.dark,
        t: [0, 0.04, 0],
        children: [
          {
            name: 'Turntable',
            geometry: cylinderY(0.15, 0.07),
            material: M.orange,
            t: [0, 0.075, 0],
            children: [
              {
                name: 'Shoulder',
                geometry: box(0.14, 0.16, 0.14),
                material: M.joint,
                t: [0, 0.115, 0],
                children: [
                  {
                    name: 'Upper arm',
                    geometry: box(0.09, 0.46, 0.09),
                    material: M.white,
                    t: [0, 0.31, 0],
                    rz: -0.35,
                    children: [
                      {
                        name: 'Elbow',
                        geometry: cylinderZ(0.07, 0.12),
                        material: M.joint,
                        t: [0, 0.26, 0],
                        children: [
                          {
                            name: 'Forearm',
                            geometry: box(0.075, 0.38, 0.075),
                            material: M.white,
                            t: [0, 0.21, 0],
                            rz: 1.15,
                            children: [
                              {
                                name: 'Wrist',
                                geometry: cylinderY(0.05, 0.07),
                                material: M.joint,
                                t: [0, 0.225, 0],
                                children: [
                                  {
                                    name: 'Gripper',
                                    geometry: box(0.16, 0.035, 0.07),
                                    material: M.orange,
                                    t: [0, 0.052, 0],
                                    children: [
                                      { name: 'Finger left', geometry: box(0.022, 0.09, 0.045), material: M.dark, t: [-0.055, 0.062, 0] },
                                      { name: 'Finger right', geometry: box(0.022, 0.09, 0.045), material: M.dark, t: [0.055, 0.062, 0] },
                                    ],
                                  },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  writeGlb('robot-arm.glb', root, materials);
}

// ───────────────────────── STL：支架 ─────────────────────────

function writeBracket() {
  // 底板：80 × 50，两个安装孔，厚 8（Z 轴朝上，单位 mm）
  const plate = new THREE.Shape();
  plate.moveTo(0, 0).lineTo(80, 0).lineTo(80, 50).lineTo(0, 50).closePath();
  for (const x of [18, 62]) {
    const h = new THREE.Path();
    h.absarc(x, 25, 5.5, 0, Math.PI * 2, true);
    plate.holes.push(h);
  }
  const base = new THREE.ExtrudeGeometry(plate, { depth: 8, bevelEnabled: false, curveSegments: 32 });

  // 立板：80 × 60，一个长圆孔，立在底板后边缘
  const wall = new THREE.Shape();
  wall.moveTo(0, 0).lineTo(80, 0).lineTo(80, 60).lineTo(0, 60).closePath();
  const slot = new THREE.Path();
  slot.moveTo(28, 32).lineTo(52, 32).absarc(52, 40, 8, -Math.PI / 2, Math.PI / 2, false).lineTo(28, 48).absarc(28, 40, 8, Math.PI / 2, (Math.PI * 3) / 2, false);
  wall.holes.push(slot);
  const upright = new THREE.ExtrudeGeometry(wall, { depth: 8, bevelEnabled: false, curveSegments: 32 }).rotateX(Math.PI / 2).translate(0, 50, 8);

  // 加强筋：三角形
  const ribShape = new THREE.Shape();
  ribShape.moveTo(0, 0).lineTo(32, 0).lineTo(0, 40).closePath();
  const ribL = new THREE.ExtrudeGeometry(ribShape, { depth: 6, bevelEnabled: false }).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2).translate(6, 42, 8);

  const geometries = [base, upright, ribL, ribL.clone().translate(68, 0, 0)];
  const tris = [];
  for (const g of geometries) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(p, i);
      const b = new THREE.Vector3().fromBufferAttribute(p, i + 1);
      const c = new THREE.Vector3().fromBufferAttribute(p, i + 2);
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      tris.push([n, a, b, c]);
    }
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('ShibaLens sample: bracket (mm, Z up)', 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let o = 84;
  for (const t of tris) {
    for (const v of t) {
      buf.writeFloatLE(v.x, o);
      buf.writeFloatLE(v.y, o + 4);
      buf.writeFloatLE(v.z, o + 8);
      o += 12;
    }
    o += 2;
  }
  fs.writeFileSync(path.join(OUT, 'bracket.stl'), buf);
}

// ───────────────────────── SKP：小木屋（组件嵌套 + 实例复用） ─────────────────────────

function writeCabin() {
  const skp = create();
  const wood = skp.addMaterial('Pine', [196, 150, 102]);
  const darkWood = skp.addMaterial('Walnut', [110, 72, 44]);
  const roof = skp.addMaterial('Roof tile', [158, 64, 52]);
  const glass = skp.addMaterial('Glass', [150, 200, 230], 0.45);
  const stone = skp.addMaterial('Stone', [150, 150, 145]);
  const floor = skp.addMaterial('Floor', [176, 160, 132]);

  /** 长方体的 6 个面（单位：英寸，Z 轴朝上） */
  const addBox = (def, [x0, y0, z0], [x1, y1, z1], material) => {
    const f = (pts) => def.addFace(pts, { material });
    f([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]]);
    f([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
    f([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]);
    f([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]]);
    f([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]);
    f([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]);
  };

  // 先定义所有组件（OpenSKP 要求定义在放置之前）
  const floorDef = skp.addComponentDefinition('Floor', (d) => addBox(d, [0, 0, 0], [168, 126, 6], floor));
  const longWall = skp.addComponentDefinition('Wall long', (d) => addBox(d, [0, 0, 0], [168, 6, 96], wood));
  const shortWall = skp.addComponentDefinition('Wall short', (d) => addBox(d, [0, 0, 0], [6, 114, 96], wood));
  const door = skp.addComponentDefinition('Door', (d) => {
    addBox(d, [0, 0, 0], [38, 3, 80], darkWood);
    addBox(d, [30, -2, 38], [34, 0, 42], stone);
  });
  const windowDef = skp.addComponentDefinition('Window', (d) => {
    addBox(d, [0, 0, 0], [34, 3, 3], darkWood);
    addBox(d, [0, 0, 31], [34, 3, 34], darkWood);
    addBox(d, [0, 0, 3], [3, 3, 31], darkWood);
    addBox(d, [31, 0, 3], [34, 3, 31], darkWood);
    addBox(d, [3, 1, 3], [31, 2, 31], glass);
  });
  const roofPanel = skp.addComponentDefinition('Roof panel', (d) => addBox(d, [0, 0, 0], [184, 80, 5], roof));
  const chimney = skp.addComponentDefinition('Chimney', (d) => addBox(d, [0, 0, 0], [18, 18, 60], stone));
  const leg = skp.addComponentDefinition('Table leg', (d) => addBox(d, [0, 0, 0], [3, 3, 28], darkWood));
  const tableTop = skp.addComponentDefinition('Table top', (d) => addBox(d, [0, 0, 0], [48, 30, 2], wood));
  const table = skp.addComponentDefinition('Table', (d) => {
    d.addInstance(tableTop, { name: 'Top', translation: [0, 0, 28] });
    for (const [x, y] of [[2, 2], [43, 2], [2, 25], [43, 25]]) d.addInstance(leg, { name: 'Leg', translation: [x, y, 0] });
  });
  const walls = skp.addComponentDefinition('Walls', (d) => {
    d.addInstance(longWall, { name: 'Front wall', translation: [0, 0, 0] });
    d.addInstance(longWall, { name: 'Back wall', translation: [0, 120, 0] });
    d.addInstance(shortWall, { name: 'Left wall', translation: [0, 6, 0] });
    d.addInstance(shortWall, { name: 'Right wall', translation: [162, 6, 0] });
    d.addInstance(door, { name: 'Door', translation: [24, -3, 0] });
    d.addInstance(windowDef, { name: 'Window front', translation: [100, -3, 40] });
    d.addInstance(windowDef, { name: 'Window back', translation: [66, 126, 40] });
    d.addInstance(windowDef, { name: 'Window side', translation: [168, 46, 40], rotation: { axis: [0, 0, 1], angleRadians: Math.PI / 2 } });
  });
  const pitch = Math.atan2(36, 66);
  const roofDef = skp.addComponentDefinition('Roof', (d) => {
    d.addInstance(roofPanel, { name: 'Roof front', translation: [-8, -8, 96], rotation: { axis: [1, 0, 0], angleRadians: pitch } });
    d.addInstance(roofPanel, { name: 'Roof back', translation: [-8, 134, 96], rotation: { axis: [1, 0, 0], angleRadians: Math.PI - pitch } });
    d.addInstance(chimney, { name: 'Chimney', translation: [128, 82, 110] });
  });

  // 放置
  skp.addInstance(floorDef, { name: 'Floor', translation: [0, 0, -6] });
  skp.addInstance(walls, { name: 'Walls' });
  skp.addInstance(roofDef, { name: 'Roof' });
  skp.addInstance(table, { name: 'Table', translation: [96, 60, 0] });
  fs.writeFileSync(path.join(OUT, 'cabin.skp'), skp.toBytes());
}

// ───────────────────────── SKP：边柜（板式家具：槽、盲孔、镜像件，用来测试零件清单） ─────────────────────────

function writeCabinet() {
  const skp = create();
  const birch = skp.addMaterial('Birch plywood', [222, 196, 160]);
  const hardboard = skp.addMaterial('Hardboard', [176, 146, 112]);
  const walnut = skp.addMaterial('Walnut', [112, 74, 46]);
  const steel = skp.addMaterial('Black steel', [46, 48, 52]);
  const brass = skp.addMaterial('Brass', [200, 160, 82]);

  // 尺寸都按毫米写，写入时换成英寸（SketchUp 内部单位）
  const IN = 1 / 25.4;
  const p3 = (x, y, z) => [x * IN, y * IN, z * IN];
  const circle = (cx, cy, r, n = 24) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * Math.PI * 2), cy + r * Math.sin((i / n) * Math.PI * 2)]);
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

  /**
   * 板件：L × W × T（X、Y、厚度沿 Z），可以有通孔、正面（+Z）的槽 / 盲孔、背面（-Z）的槽 / 盲孔。
   * 轮廓都按逆时针给；面的绕向保证法线朝外。
   */
  const addBoard = (def, L, W, T, material, { through = [], top = [], bottom = [] } = {}) => {
    const face = (pts, holes) => def.addFace(pts.map((p) => p3(...p)), { material, holes: holes?.map((h) => h.map((p) => p3(...p))) });
    const at = (poly, z) => poly.map(([x, y]) => [x, y, z]);
    const rev = (poly) => [...poly].reverse();
    const outline = rect(0, 0, L, W);
    // 墙：逆时针轮廓的边朝外；孔的边朝孔里
    const walls = (poly, z0, z1, inward) => {
      poly.forEach((a, i) => {
        const b = poly[(i + 1) % poly.length];
        face(inward ? [[b[0], b[1], z0], [a[0], a[1], z0], [a[0], a[1], z1], [b[0], b[1], z1]] : [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]]);
      });
    };
    face(at(outline, T), [...through, ...top.map((f) => f.poly)].map((h) => at(rev(h), T)));
    face(at(rev(outline), 0), [...through, ...bottom.map((f) => f.poly)].map((h) => at(h, 0)));
    walls(outline, 0, T, false);
    for (const h of through) walls(h, 0, T, true);
    for (const { poly, depth } of top) {
      walls(poly, T - depth, T, true);
      face(at(poly, T - depth));
    }
    for (const { poly, depth } of bottom) {
      walls(poly, 0, depth, true);
      face(at(rev(poly), depth));
    }
  };

  /** 圆柱（沿 Z）：腿 */
  const addCylinder = (def, r, h, material) => {
    const c = circle(0, 0, r, 32);
    def.addFace(c.map(([x, y]) => p3(x, y, h)), { material });
    def.addFace([...c].reverse().map(([x, y]) => p3(x, y, 0)), { material });
    c.forEach((a, i) => {
      const b = c[(i + 1) % c.length];
      def.addFace([p3(a[0], a[1], 0), p3(b[0], b[1], 0), p3(b[0], b[1], h), p3(a[0], a[1], h)], { material, softEdges: true, smoothEdges: true });
    });
  };

  // 侧板：内侧有放背板的止槽、层板托的盲孔
  const pins = [];
  for (const x of [250, 330, 410, 490]) for (const y of [40, 360]) pins.push({ poly: circle(x, y, 2.5, 12), depth: 10 });
  const side = skp.addComponentDefinition('Side panel', (d) =>
    addBoard(d, 720, 400, 18, birch, { top: [{ poly: rect(20, 10, 700, 19), depth: 8 }, ...pins] }),
  );
  // 底板：腿的螺母孔在底面（装配时朝下，平铺时应该翻过来朝上）
  const bottomPanel = skp.addComponentDefinition('Bottom panel', (d) =>
    addBoard(d, 764, 381, 18, birch, { bottom: [[22, 22], [742, 22], [22, 359], [742, 359]].map(([x, y]) => ({ poly: circle(x, y, 5, 16), depth: 12 })) }),
  );
  const topPanel = skp.addComponentDefinition('Top panel', (d) => addBoard(d, 764, 381, 18, birch));
  const shelf = skp.addComponentDefinition('Shelf', (d) => addBoard(d, 762, 360, 18, birch));
  // 背板：9 mm，下方有走线孔
  const back = skp.addComponentDefinition('Back panel', (d) => addBoard(d, 779, 684, 9, hardboard, { through: [circle(389.5, 80, 30, 32)] }));
  // 门板：内侧两个铰链杯孔（35 mm，深 12），拉手的两个螺丝孔
  const doorPanel = skp.addComponentDefinition('Door panel', (d) =>
    addBoard(d, 396, 716, 18, walnut, {
      through: [circle(40, 294, 2.5, 12), circle(40, 422, 2.5, 12)],
      top: [{ poly: circle(373.5, 100, 17.5, 32), depth: 12 }, { poly: circle(373.5, 616, 17.5, 32), depth: 12 }],
    }),
  );
  const handle = skp.addComponentDefinition('Handle', (d) => addBoard(d, 140, 16, 16, brass));
  const leg = skp.addComponentDefinition('Leg', (d) => addCylinder(d, 20, 120, steel));

  /** 由三个轴的去向（列向量）拼成行优先的 3×3 矩阵 */
  const cols = (a, b, c) => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
  const door = skp.addComponentDefinition('Door', (d) => {
    d.addInstance(doorPanel, { name: 'Door panel' });
    d.addInstance(handle, { name: 'Handle', translation: p3(48, 288, -16), matrix3x3: cols([0, 1, 0], [-1, 0, 0], [0, 0, 1]) });
  });

  skp.addInstance(side, { name: 'Left side', translation: p3(0, 400, 120), matrix3x3: cols([0, 0, 1], [0, -1, 0], [1, 0, 0]) });
  // 右侧板是左侧板的镜像（同一个组件）
  skp.addInstance(side, { name: 'Right side', translation: p3(800, 400, 120), matrix3x3: cols([0, 0, 1], [0, -1, 0], [-1, 0, 0]) });
  skp.addInstance(bottomPanel, { name: 'Bottom panel', translation: p3(18, 0, 120) });
  skp.addInstance(topPanel, { name: 'Top panel', translation: p3(18, 0, 822) });
  skp.addInstance(shelf, { name: 'Shelf lower', translation: p3(19, 10, 380) });
  skp.addInstance(shelf, { name: 'Shelf upper', translation: p3(19, 10, 600) });
  skp.addInstance(back, { name: 'Back panel', translation: p3(10.5, 390, 138), matrix3x3: cols([1, 0, 0], [0, 0, 1], [0, -1, 0]) });
  skp.addInstance(door, { name: 'Left door', translation: p3(398, -18, 122), matrix3x3: cols([-1, 0, 0], [0, 0, 1], [0, 1, 0]) });
  // 右门：镜像左门，再绕铰链（右边缘）向外打开 25°
  const a = (25 * Math.PI) / 180;
  const [c, sn] = [Math.cos(a), Math.sin(a)];
  const rz = (v) => [v[0] * c - v[1] * sn, v[0] * sn + v[1] * c, v[2]];
  const pivot = [798, 0, 0];
  const t = [402 - pivot[0], -18 - pivot[1], 122];
  const tr = rz(t);
  skp.addInstance(door, {
    name: 'Right door',
    translation: p3(tr[0] + pivot[0], tr[1] + pivot[1], tr[2]),
    matrix3x3: cols(rz([1, 0, 0]), rz([0, 0, 1]), rz([0, 1, 0])),
  });
  for (const [i, [x, y]] of [[40, 40], [760, 40], [40, 360], [760, 360]].entries()) skp.addInstance(leg, { name: `Leg ${i + 1}`, translation: p3(x, y, 0) });
  fs.writeFileSync(path.join(OUT, 'cabinet.skp'), skp.toBytes());
}

// ───────────────────────── DXF：安装板图纸（图层、块、曲线、文字、三维面） ─────────────────────────

function writePlateDxf() {
  const out = [];
  const g = (...pairs) => {
    for (let i = 0; i < pairs.length; i += 2) out.push(String(pairs[i]), String(pairs[i + 1]));
  };
  const layers = [
    ['Outline', 7],
    ['Center', 1],
    ['Holes', 5],
    ['Text', 3],
    ['3D', 30],
  ];
  g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC');
  g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, layers.length);
  for (const [name, color] of layers) g(0, 'LAYER', 2, name, 70, 0, 62, color, 6, 'CONTINUOUS');
  g(0, 'ENDTAB', 0, 'ENDSEC');

  // 块：螺栓孔（圆 + 十字中心线）
  g(0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 8, '0', 2, 'BOLT_HOLE', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'BOLT_HOLE');
  g(0, 'CIRCLE', 8, 'Holes', 10, 0, 20, 0, 30, 0, 40, 6);
  g(0, 'LINE', 8, 'Center', 10, -9, 20, 0, 30, 0, 11, 9, 21, 0, 31, 0);
  g(0, 'LINE', 8, 'Center', 10, 0, 20, -9, 30, 0, 11, 0, 21, 9, 31, 0);
  g(0, 'ENDBLK', 8, '0', 0, 'ENDSEC');

  g(0, 'SECTION', 2, 'ENTITIES');
  // 外轮廓：带一个圆角（bulge）的闭合多段线
  const tan = Math.tan(Math.PI / 8);
  g(0, 'LWPOLYLINE', 8, 'Outline', 90, 5, 70, 1);
  g(10, 0, 20, 0, 10, 200, 20, 0, 10, 200, 20, 100, 42, tan, 10, 180, 20, 120, 10, 0, 20, 120);
  // 中间的长圆孔和圆孔
  g(0, 'CIRCLE', 8, 'Holes', 10, 100, 20, 60, 30, 0, 40, 18);
  g(0, 'ARC', 8, 'Outline', 10, 100, 20, 60, 30, 0, 40, 32, 50, 200, 51, 340);
  g(0, 'ELLIPSE', 8, 'Holes', 10, 150, 20, 60, 30, 0, 11, 16, 21, 0, 31, 0, 40, 0.5, 41, 0, 42, Math.PI * 2);
  g(0, 'LINE', 8, 'Center', 10, -10, 20, 60, 30, 0, 11, 210, 21, 60, 31, 0);
  g(0, 'LINE', 8, 'Center', 10, 100, 20, -10, 30, 0, 11, 100, 21, 130, 31, 0);
  // 样条曲线
  g(0, 'SPLINE', 8, 'Outline', 70, 8, 71, 3, 72, 8, 73, 4);
  for (const k of [0, 0, 0, 0, 1, 1, 1, 1]) g(40, k);
  for (const [x, y] of [[20, 70], [35, 100], [55, 40], [70, 75]]) g(10, x, 20, y, 30, 0);
  // 螺栓孔：块引用（其中一个缩放 + 旋转）
  for (const [x, y, s, r] of [[20, 20, 1, 0], [180, 20, 1, 0], [20, 100, 1, 0], [160, 100, 1.4, 30]]) {
    g(0, 'INSERT', 8, 'Holes', 2, 'BOLT_HOLE', 10, x, 20, y, 30, 0, 41, s, 42, s, 50, r);
  }
  // 文字
  g(0, 'TEXT', 8, 'Text', 10, 0, 20, 128, 30, 0, 40, 7, 1, 'Mounting plate A-01 安装板');
  g(0, 'MTEXT', 8, 'Text', 10, 120, 20, -8, 30, 0, 40, 4, 41, 80, 71, 1, 1, 'Material: 6061 Al\\PThickness: 5 mm  %%c36');
  g(0, 'POINT', 8, 'Center', 10, 100, 20, 60, 30, 0);
  // 三维：一个立方体（3DFACE）和一条三维折线
  const [x0, y0, z0, x1, y1, z1] = [230, 40, 0, 270, 80, 30];
  const faces = [
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
  ];
  for (const f of faces) {
    g(0, '3DFACE', 8, '3D');
    f.forEach(([x, y, z], i) => g(10 + i, x, 20 + i, y, 30 + i, z));
  }
  g(0, 'POLYLINE', 8, '3D', 66, 1, 70, 8, 10, 0, 20, 0, 30, 0);
  for (const [x, y, z] of [[230, 0, 0], [250, 0, 20], [270, 0, 0], [290, 0, 20]]) g(0, 'VERTEX', 8, '3D', 10, x, 20, y, 30, z, 70, 32);
  g(0, 'SEQEND', 8, '3D');
  g(0, 'ENDSEC', 0, 'EOF');
  fs.writeFileSync(path.join(OUT, 'plate.dxf'), out.join('\n') + '\n');
}

writeGearbox();
writeRobotArm();
writeBracket();
writeCabin();
writeCabinet();
writePlateDxf();
for (const f of fs.readdirSync(OUT)) console.log(`${f.padEnd(16)} ${fs.statSync(path.join(OUT, f)).size} bytes`);
