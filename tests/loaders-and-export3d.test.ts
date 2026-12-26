import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { strToU8, unzipSync, zipSync } from 'fflate';
import rhino3dm from 'rhino3dm';
import {
  build3mfArchive,
  buildObjAndMtl,
  exportObject3D,
  isPointsObject,
  ModelAnimationController,
  normalizeModel,
} from '@shibalens/core';
import {
  acceptExtensions,
  buildObject,
  detectFormat,
  expandInputFiles,
  loadFiles,
  relativePathOf,
} from '@shibalens/loaders';
import { parseRhino3dm, readTransformMatrix } from '../packages/loaders/src/rhinoParser';

function makeBoxScene(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Root';
  const mat = new THREE.MeshStandardMaterial({ name: 'AnodizedRed', color: 0xcc3322, roughness: 0.35, metalness: 0.6 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30), mat);
  mesh.name = 'Bracket';
  group.add(mesh);
  group.updateMatrixWorld(true);
  return group;
}

describe('New 3D formats, archives & point clouds', () => {
  it('recognizes newly added 3D, CAD, BIM, and point cloud extensions', () => {
    expect(detectFormat('model.3dm')?.id).toBe('3dm');
    expect(detectFormat('building.ifc')?.id).toBe('ifc');
    expect(detectFormat('chair.usdz')?.id).toBe('usd');
    expect(detectFormat('scene.usda')?.id).toBe('usd');
    expect(detectFormat('scene.usdc')?.id).toBe('usd');
    expect(detectFormat('scan.pcd')?.id).toBe('pcd');
    expect(detectFormat('cloud.xyz')?.id).toBe('xyz');
    expect(detectFormat('lidar.pts')?.id).toBe('xyz');

    const accepted = acceptExtensions();
    for (const ext of ['.3dm', '.ifc', '.usdz', '.pcd', '.xyz', '.tga', '.tif', '.dds', '.ktx2', '.zip']) {
      expect(accepted).toContain(ext);
    }
  });

  it('expands ZIP archives while preserving relative texture paths and skipping macOS junk', async () => {
    const objText = [
      'o Tri',
      'v 0 0 0',
      'v 1 0 0',
      'v 0 1 0',
      'f 1 2 3',
    ].join('\n');
    const zipped = zipSync({
      'Model/mesh.obj': strToU8(objText),
      'Model/textures/wood.png': new Uint8Array([137, 80, 78, 71]),
      '__MACOSX/Model/._mesh.obj': new Uint8Array([1, 2, 3]),
      'Model/readme.txt': strToU8('ignored'),
    });
    const zipFile = new File([zipped as Uint8Array<ArrayBuffer>], 'bundle.zip', { type: 'application/zip' });

    const expanded = await expandInputFiles([zipFile]);
    expect(expanded.map((f) => relativePathOf(f)).sort()).toEqual(['Model/mesh.obj', 'Model/textures/wood.png']);

    const loaded = await loadFiles([zipFile]);
    expect(loaded.format).toBe('obj');
    expect(loaded.name).toBe('mesh');
    let meshes = 0;
    loaded.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes++;
    });
    expect(meshes).toBe(1);
  });

  it('loads point-only PLY as THREE.Points and face PLY as THREE.Mesh', async () => {
    const pointPly = [
      'ply',
      'format ascii 1.0',
      'element vertex 3',
      'property float x',
      'property float y',
      'property float z',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'end_header',
      '0 0 0 255 0 0',
      '1 0 0 0 255 0',
      '0 1 0 0 0 255',
    ].join('\n');
    const ptRes = await loadFiles([new File([pointPly], 'scan.ply')]);
    expect(ptRes.pointCloud).toBe(true);
    expect(ptRes.solid).toBe(false);
    expect(isPointsObject(ptRes.root)).toBe(true);

    const meshPly = [
      'ply',
      'format ascii 1.0',
      'element vertex 3',
      'property float x',
      'property float y',
      'property float z',
      'element face 1',
      'property list uchar int vertex_indices',
      'end_header',
      '0 0 0',
      '1 0 0',
      '0 1 0',
      '3 0 1 2',
    ].join('\n');
    const meshRes = await loadFiles([new File([meshPly], 'tri.ply')]);
    expect(meshRes.pointCloud).toBeFalsy();
    expect((meshRes.root as THREE.Mesh).isMesh).toBe(true);
  });

  it('loads XYZ point cloud and preserves hierarchy when normalizeModel preserveHierarchy is set', async () => {
    const xyzText = '0 0 0\n1 2 3\n4 5 6\n';
    const res = await loadFiles([new File([xyzText], 'cloud.xyz')]);
    expect(res.pointCloud).toBe(true);
    expect(isPointsObject(res.root)).toBe(true);

    const root = new THREE.Group();
    const inner = new THREE.Group();
    inner.name = 'Armature';
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    m.name = 'BoneMesh';
    inner.add(m);
    root.add(inner);

    const preserved = normalizeModel(root, 'anim', { preserveHierarchy: true });
    expect(preserved).toBe(root);
    expect(preserved.children[0]).toBe(inner);
  });
});

describe('ModelAnimationController', () => {
  it('plays, loops, clamps non-looping clips, seeks, and resets cleanly', () => {
    const root = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    box.name = 'Mover';
    root.add(box);

    const track = new THREE.VectorKeyframeTrack('Mover.position', [0, 2], [0, 0, 0, 10, 0, 0]);
    const clip = new THREE.AnimationClip('Slide', 2, [track]);

    const ctrl = new ModelAnimationController();
    const init = ctrl.setClips(root, [clip]);
    expect(init.clips).toHaveLength(1);
    expect(init.clipIndex).toBe(0);
    expect(init.duration).toBe(2);

    ctrl.play();
    expect(ctrl.tick(1)).toBe(true);
    expect(box.position.x).toBeCloseTo(5, 3);

    // Loop wraps around
    ctrl.tick(1.5);
    expect(ctrl.getState().time).toBeCloseTo(0.5, 3);
    expect(box.position.x).toBeCloseTo(2.5, 3);

    // Non-loop clamps at end and stops playing
    ctrl.setLoop(false);
    ctrl.setSpeed(2);
    ctrl.tick(2);
    expect(ctrl.getState().playing).toBe(false);
    expect(ctrl.getState().time).toBeCloseTo(2, 3);
    expect(box.position.x).toBeCloseTo(10, 3);

    // Seek & stop
    ctrl.seek(0.25, true);
    expect(box.position.x).toBeCloseTo(2.5, 3);
    ctrl.stop();
    expect(ctrl.getState().time).toBe(0);
    expect(box.position.x).toBeCloseTo(0, 3);
    ctrl.dispose();
  });
});

describe('Multi-format 3D exporters', () => {
  it('exports GLB, glTF, STL (bin & ascii), OBJ (+MTL zip), PLY, 3MF, and USDZ', async () => {
    // Node 环境缺少浏览器的 FileReader（GLTFExporter 用来读 Blob），仅在测试里提供轻量适配
    if (typeof globalThis.FileReader === 'undefined') {
      class NodeFileReader {
        result: string | ArrayBuffer | null = null;
        onloadend: (() => void) | null = null;
        readAsArrayBuffer(blob: Blob) {
          void blob.arrayBuffer().then((ab) => {
            this.result = ab;
            this.onloadend?.();
          });
        }
        readAsDataURL(blob: Blob) {
          void blob.arrayBuffer().then((ab) => {
            const b64 = Buffer.from(ab).toString('base64');
            this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
            this.onloadend?.();
          });
        }
      }
      (globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;
    }

    const scene = makeBoxScene();

    const glb = await exportObject3D(scene, 'part', 'mm', { format: 'glb', scope: 'all', quality: 'original' });
    expect(glb.ext).toBe('glb');
    const glbBytes = new Uint8Array(await glb.blob.arrayBuffer());
    expect(new TextDecoder().decode(glbBytes.subarray(0, 4))).toBe('glTF');

    const gltf = await exportObject3D(scene, 'part', 'mm', { format: 'gltf', scope: 'all', quality: 'balanced' });
    expect(gltf.ext).toBe('gltf');
    const gltfJson = JSON.parse(await gltf.blob.text()) as { asset: { version: string } };
    expect(gltfJson.asset.version).toBe('2.0');

    const stlBin = await exportObject3D(scene, 'part', 'mm', { format: 'stl', scope: 'all', binary: true });
    expect(stlBin.ext).toBe('stl');
    expect(stlBin.blob.size).toBe(84 + 12 * 50); // 12 triangles in a BoxGeometry

    const stlAscii = await exportObject3D(scene, 'part', 'mm', { format: 'stl', scope: 'all', binary: false });
    expect((await stlAscii.blob.text()).startsWith('solid')).toBe(true);

    const { obj, mtl } = buildObjAndMtl(scene, 'part', true);
    expect(obj).toContain('mtllib part.mtl');
    expect(obj).toContain('usemtl AnodizedRed');
    expect(mtl).toContain('newmtl AnodizedRed');
    expect(mtl).toContain('Kd ');

    const objZip = await exportObject3D(scene, 'part', 'mm', { format: 'obj', scope: 'all', includeMtl: true });
    expect(objZip.ext).toBe('zip');
    const objEntries = unzipSync(new Uint8Array(await objZip.blob.arrayBuffer()));
    expect(Object.keys(objEntries).sort()).toEqual(['part.mtl', 'part.obj']);

    const plyAscii = await exportObject3D(scene, 'part', 'mm', { format: 'ply', scope: 'all', binary: false });
    expect(plyAscii.ext).toBe('ply');
    expect(await plyAscii.blob.text()).toContain('element face 12');

    const threemfBytes = build3mfArchive(scene, 'mm');
    const mfEntries = unzipSync(threemfBytes);
    expect(Object.keys(mfEntries).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const mfXml = new TextDecoder().decode(mfEntries['3D/3dmodel.model']);
    expect(mfXml).toContain('unit="millimeter"');
    expect(mfXml).toContain('name="Bracket"');
    expect(mfXml).toContain('basematerials');

    const usdz = await exportObject3D(scene, 'part', 'mm', { format: 'usdz', scope: 'all' });
    expect(usdz.ext).toBe('usdz');
    const usdzBytes = new Uint8Array(await usdz.blob.arrayBuffer());
    expect(usdzBytes[0]).toBe(0x50); // 'P'
    expect(usdzBytes[1]).toBe(0x4b); // 'K'
  });
});

describe('Rhino 3DM parser (rhino3dm v9)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rhinoPromise: Promise<any> | null = null;
  const getRhino = () => {
    if (!rhinoPromise) {
      const wasmBinary = readFileSync(resolve(process.cwd(), 'node_modules/rhino3dm/rhino3dm.wasm'));
      rhinoPromise = rhino3dm({ wasmBinary });
    }
    return rhinoPromise;
  };

  it('parses Mesh, SubD, Surface, Hatch, Brep & Pipe Extrusion without saved render meshes', async () => {
    const rhino = await getRhino();
    const doc = new rhino.File3dm();

    const layer = new rhino.Layer();
    layer.name = 'Geometry';
    layer.isVisible = true;
    doc.layers.add(layer);

    // 1. Extrusion (pipe with inner hole, no saved render mesh)
    const cyl = new rhino.Cylinder(new rhino.Circle(new rhino.Plane({ X: 0, Y: 0, Z: 0 }, { X: 0, Y: 0, Z: 1 }), 10), 20);
    const pipe = rhino.Extrusion.createPipeExtrusion(cyl, 6, true, true);
    const pipeAttr = new rhino.ObjectAttributes();
    pipeAttr.name = 'HollowPipe';
    doc.objects.addExtrusion(pipe, pipeAttr);

    // 2. SubD
    const subd = rhino.SubD.createFromCylinder(
      cyl,
      8,
      2,
      rhino.SubDEndCapStyle.Quads,
      rhino.SubDEdgeTag.Smooth,
      rhino.SubDComponentLocation.ControlNet,
    );
    const subdAttr = new rhino.ObjectAttributes();
    subdAttr.name = 'SubDCyl';
    doc.objects.addSubD(subd, subdAttr);

    // 3. Brep box without render mesh
    const brep = rhino.Brep.createFromBox(new rhino.BoundingBox({ X: 0, Y: 0, Z: 0 }, { X: 10, Y: 10, Z: 10 }));
    const brepAttr = new rhino.ObjectAttributes();
    brepAttr.name = 'NurbsBox';
    doc.objects.addBrep(brep, brepAttr);

    // 4. Hatch
    const hatch = rhino.Hatch.createFromBrep(brep, 0, 0, 0, 1, { X: 0, Y: 0, Z: 0 });
    const hatchAttr = new rhino.ObjectAttributes();
    hatchAttr.name = 'SectionHatch';
    doc.objects.addHatch(hatch, hatchAttr);

    // 5. Standalone Surface (RevSurface sphere)
    const sphereAttr = new rhino.ObjectAttributes();
    sphereAttr.name = 'RevSphere';
    doc.objects.addSphere(new rhino.Sphere({ X: 30, Y: 0, Z: 0 }, 4), sphereAttr);

    // 6. Polyline curve, circle curve, single point & point cloud
    const pl = new rhino.Polyline();
    pl.add(0, 0, 0);
    pl.add(5, 0, 0);
    pl.add(5, 5, 0);
    doc.objects.addCurve(pl.toPolylineCurve(), null);
    doc.objects.addCircle(new rhino.Circle(new rhino.Plane({ X: 0, Y: 0, Z: 0 }, { X: 0, Y: 0, Z: 1 }), 3), null);
    doc.objects.addPoint({ X: 1, Y: 2, Z: 3 }, null);
    const pc = new rhino.PointCloud();
    pc.add({ X: 0, Y: 0, Z: 0 });
    pc.add({ X: 2, Y: 3, Z: 4 });
    doc.objects.addPointCloud(pc, null);

    const bytes = doc.toByteArray();
    doc.delete();

    const modelDoc = parseRhino3dm(rhino, bytes, 'all-types.3dm');
    // Pipe (4 faces) + SubD (1) + Box (6 faces) + Hatch (1 face) + RevSphere (1) = 13 meshes
    expect(modelDoc.meshes.length).toBeGreaterThanOrEqual(13);
    expect(modelDoc.lines?.length).toBe(2); // polyline + circle (no redundant lines for fully meshed Brep/Extrusion)
    expect(modelDoc.points?.length).toBe(2); // single point + point cloud
    expect(modelDoc.warnings.some((w) => w.key === 'warn.rhinoNoRenderMesh')).toBe(true);

    // Build Three.js scene and confirm every mesh has valid non-empty geometry
    const obj3d = await buildObject(modelDoc);
    let meshCount = 0;
    obj3d.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        meshCount++;
        const pos = (o as THREE.Mesh).geometry.getAttribute('position');
        expect(pos.count).toBeGreaterThanOrEqual(3);
      }
    });
    expect(meshCount).toBeGreaterThanOrEqual(13);
  });

  it('resolves direct and nested block instances (InstanceReference) with v9 Transform matrices', async () => {
    const rhino = await getRhino();

    // Verify row-major {M00..M33} -> column-major conversion
    const xf = rhino.Transform.translation(10, 20, 30);
    const mat = readTransformMatrix(xf);
    expect(mat).toHaveLength(16);
    expect(mat!.slice(12, 15)).toEqual([10, 20, 30]);

    const doc = new rhino.File3dm();
    const qm = new rhino.Mesh();
    qm.vertices.add(0, 0, 0);
    qm.vertices.add(2, 0, 0);
    qm.vertices.add(2, 2, 0);
    qm.vertices.add(0, 2, 0);
    qm.faces.addFace(0, 1, 2, 3);

    const innerAttr = new rhino.ObjectAttributes();
    innerAttr.name = 'Tile';
    const childIdx = doc.instanceDefinitions.add('ChildBlock', '', { X: 0, Y: 0, Z: 0 }, [qm], [innerAttr]);
    doc.objects.addInstanceObject(childIdx, rhino.Transform.translation(50, 0, 0), null);

    const childIdef = doc.instanceDefinitions.get(childIdx);
    const nestedRef = new rhino.InstanceReferenceGeometry(childIdef.id, rhino.Transform.translation(0, 20, 0));
    const parentIdx = doc.instanceDefinitions.add('ParentBlock', '', { X: 0, Y: 0, Z: 0 }, [nestedRef], [new rhino.ObjectAttributes()]);
    doc.objects.addInstanceObject(parentIdx, rhino.Transform.translation(0, 0, 30), null);

    const bytes = doc.toByteArray();
    doc.delete();

    const modelDoc = parseRhino3dm(rhino, bytes, 'blocks.3dm');
    expect(modelDoc.meshes).toHaveLength(1);
    expect(modelDoc.warnings).toHaveLength(0);

    const root = await buildObject(modelDoc);
    root.updateMatrixWorld(true);
    const boxes: THREE.Box3[] = [];
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        boxes.push(new THREE.Box3().setFromObject(o));
      }
    });
    expect(boxes).toHaveLength(2);
    const mins = boxes.map((b) => [Math.round(b.min.x), Math.round(b.min.y), Math.round(b.min.z)]).sort((a, b) => a[0] - b[0]);
    // Nested block: (0, 20, 0) + (0, 0, 30) = (0, 20, 30); direct block: (50, 0, 0)
    expect(mins).toEqual([
      [0, 20, 30],
      [50, 0, 0],
    ]);
  });

  it('reports clear diagnostic errors for empty, unused-block-only, and corrupted 3DM files', async () => {
    const rhino = await getRhino();

    // 1. Empty 3DM (0 objects)
    const emptyDoc = new rhino.File3dm();
    const emptyBytes = emptyDoc.toByteArray();
    emptyDoc.delete();
    expect(() => parseRhino3dm(rhino, emptyBytes, 'empty.3dm')).toThrow(/empty \(0 objects\)/i);

    // 2. Unused block definition only (no placed InstanceReference)
    const unusedDoc = new rhino.File3dm();
    const m = new rhino.Mesh();
    m.vertices.add(0, 0, 0);
    m.vertices.add(1, 0, 0);
    m.vertices.add(0, 1, 0);
    m.faces.addFace(0, 1, 2);
    unusedDoc.instanceDefinitions.add('Unused', '', { X: 0, Y: 0, Z: 0 }, [m], [new rhino.ObjectAttributes()]);
    const unusedBytes = unusedDoc.toByteArray();
    unusedDoc.delete();
    expect(() => parseRhino3dm(rhino, unusedBytes, 'unused.3dm')).toThrow(/unused block definitions/i);

    // 3. Corrupted bytes
    expect(() => parseRhino3dm(rhino, new Uint8Array([1, 2, 3, 4, 5]), 'broken.3dm')).toThrow(/invalid or corrupted/i);
  });
});
