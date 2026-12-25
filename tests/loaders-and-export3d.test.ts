import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { strToU8, unzipSync, zipSync } from 'fflate';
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
  detectFormat,
  expandInputFiles,
  loadFiles,
  relativePathOf,
} from '@shibalens/loaders';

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
