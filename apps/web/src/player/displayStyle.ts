import * as THREE from 'three';
import { createSharpEdgesGeometry } from '../../../../packages/core/src/edges';
import { OUTLINE_LAYER, OutlinePass, resolveIllustrationPreviewStyle, type OutlineOptions } from '../../../../packages/core/src/outline';
import type { DisplayMode, IllustrationSettings } from '../../../../packages/core/src/types';

const PAPER = '#ffffff';
const INK = '#17191e';
const ACCENT = '#ff8a1f';
const EDGE_THRESHOLD_DEG = 25;

function createMatcap(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size * 0.4, size * 0.34, size * 0.04, size * 0.5, size * 0.5, size * 0.52);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.55, '#f3f4f6');
  g.addColorStop(0.85, '#dcdfe4');
  g.addColorStop(1, '#c9cdd4');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 独立 HTML 播放器里的显示模式控制器（与主程序 6 种显示模式 + 说明书轮廓线一致） */
export class PlayerDisplayController {
  private readonly matcap = createMatcap();
  private readonly edgesCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly illusCache = new WeakMap<THREE.Material, THREE.MeshMatcapMaterial>();
  private readonly xrayCache = new WeakMap<THREE.Material, THREE.MeshStandardMaterial>();
  private outline: OutlinePass | null = null;

  private mode: DisplayMode = 'shaded';
  private illustration: IllustrationSettings = { fill: 'shaded', lineWidth: 1.5, tangentEdges: true, simplify: 'auto' };
  private theme: 'light' | 'dark' = 'light';

  private readonly offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  private readonly illusWhite = new THREE.MeshBasicMaterial({ color: PAPER, side: THREE.DoubleSide, ...this.offset });
  private readonly illusShaded = new THREE.MeshMatcapMaterial({ matcap: this.matcap, side: THREE.DoubleSide, ...this.offset });
  private readonly illusSelected = new THREE.MeshMatcapMaterial({ matcap: this.matcap, color: ACCENT, side: THREE.DoubleSide, ...this.offset });
  private readonly hiddenFill = new THREE.MeshBasicMaterial({ color: '#f4f6f9', side: THREE.DoubleSide, ...this.offset });
  private readonly hiddenFillSelected = new THREE.MeshBasicMaterial({ color: ACCENT, side: THREE.DoubleSide, ...this.offset });
  private readonly wire = new THREE.MeshBasicMaterial({ wireframe: true, color: '#2a3346' });
  private readonly wireSelected = new THREE.MeshBasicMaterial({ wireframe: true, color: ACCENT });
  private readonly selectedStd = new THREE.MeshStandardMaterial({ color: ACCENT, roughness: 0.45, metalness: 0.05, side: THREE.DoubleSide, ...this.offset });
  private readonly selectOverlay = new THREE.MeshBasicMaterial({
    color: ACCENT,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  private readonly edgeSurface = new THREE.LineBasicMaterial({ color: '#1c2230', transparent: true, opacity: 0.55 });
  private readonly edgeLine = new THREE.LineBasicMaterial({ color: '#2a3346' });
  private readonly edgeInk = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 1, depthWrite: false });
  private readonly edgeXray = new THREE.LineBasicMaterial({ color: '#2a3346', transparent: true, opacity: 0.45, depthWrite: false });
  private readonly edgeSelected = new THREE.LineBasicMaterial({ color: ACCENT });

  /** 模型加载后初始化原始材质与轮廓线层 */
  initModel(root: THREE.Object3D): void {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      const l = o as THREE.Line;
      if (m.isMesh) {
        m.userData.slOrig ??= m.material;
        m.layers.enable(OUTLINE_LAYER);
      } else if (l.isLine) {
        l.userData.slOrig ??= l.material;
      }
    });
  }

  getMode(): DisplayMode {
    return this.mode;
  }

  apply(
    root: THREE.Object3D,
    mode: DisplayMode,
    illustration: IllustrationSettings,
    theme: 'light' | 'dark',
    selectedMesh: THREE.Mesh | null,
    renderer: THREE.WebGLRenderer,
  ): void {
    this.mode = mode;
    this.illustration = { ...illustration };
    this.theme = theme;

    const lineHex = theme === 'dark' ? '#d4d9e4' : '#2a3346';
    const hiddenHex = theme === 'dark' ? '#1f232b' : '#f4f6f9';
    const edgeSurfaceHex = theme === 'dark' ? '#12151c' : '#1c2230';

    this.hiddenFill.color.set(hiddenHex);
    this.wire.color.set(lineHex);
    this.edgeLine.color.set(lineHex);
    this.edgeXray.color.set(lineHex);
    this.edgeSurface.color.set(edgeSurfaceHex);

    if (mode === 'illustration') renderer.setClearColor(PAPER, 1);
    else renderer.setClearColor(0x000000, 0);

    root.traverse((o) => {
      if (o.userData.slInternal) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        const selected = selectedMesh === mesh || (selectedMesh !== null && selectedMesh.parent === mesh.parent && mesh.parent?.userData.slPart === true);
        const orig = (mesh.userData.slOrig ?? mesh.material) as THREE.Material | THREE.Material[];
        const pick = (mat: THREE.Material) => this.materialFor(mat, selected);
        mesh.material = Array.isArray(orig) ? orig.map(pick) : pick(orig);

        const shadedMode = mode === 'shaded' || mode === 'shadedEdges';
        const needEdges = mode !== 'wireframe' && (mode !== 'shaded' || selected);
        let edges = mesh.userData.slEdges as THREE.LineSegments | undefined;
        if (needEdges) {
          edges ??= this.createEdges(mesh);
          if (edges) {
            edges.visible = true;
            edges.material = selected
              ? this.edgeSelected
              : mode === 'shadedEdges'
                ? this.edgeSurface
                : mode === 'hiddenLine'
                  ? this.edgeLine
                  : mode === 'illustration'
                    ? this.edgeInk
                    : this.edgeXray;
          }
        } else if (edges) {
          edges.visible = false;
        }

        let overlay = mesh.userData.slSelectOverlay as THREE.Mesh | undefined;
        if (selected && shadedMode) {
          if (!overlay) {
            overlay = new THREE.Mesh(mesh.geometry, this.selectOverlay);
            overlay.userData.slInternal = true;
            overlay.raycast = () => {};
            overlay.renderOrder = 1;
            mesh.add(overlay);
            mesh.userData.slSelectOverlay = overlay;
          }
          overlay.visible = true;
        } else if (overlay) {
          overlay.visible = false;
        }
        return;
      }
      const line = o as THREE.Line;
      if (line.isLine && line.userData.slOrig) {
        line.material = line.userData.slOrig as THREE.Material;
      }
    });
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    const dpr = renderer.getPixelRatio();
    if (this.mode === 'illustration') {
      const s = resolveIllustrationPreviewStyle(this.illustration.lineWidth || 1.5, false, dpr);
      this.edgeInk.opacity = s.edgeOpacity;
    }
    renderer.render(scene, camera);
    const opts = this.outlineOptions(dpr);
    if (opts) (this.outline ??= new OutlinePass()).render(renderer, scene, camera, opts);
  }

  private outlineOptions(dpr: number): OutlineOptions | null {
    switch (this.mode) {
      case 'illustration': {
        const s = resolveIllustrationPreviewStyle(this.illustration.lineWidth || 1.5, false, dpr);
        return { width: s.innerWidth, outerWidth: s.outerWidth, color: INK, creases: s.creases, creaseAngle: 35 };
      }
      case 'hiddenLine':
        return { width: 0.5, outerWidth: 0.75, color: this.theme === 'dark' ? '#d4d9e4' : '#2a3346', creases: false, creaseAngle: 35 };
      case 'shadedEdges':
        return { width: 0.5, outerWidth: 0.75, color: this.theme === 'dark' ? '#12151c' : '#1c2230', creases: false, creaseAngle: 35 };
      default:
        return null;
    }
  }

  private materialFor(m: THREE.Material, selected: boolean): THREE.Material {
    switch (this.mode) {
      case 'shaded':
      case 'shadedEdges':
        return m;
      case 'wireframe':
        return selected ? this.wireSelected : this.wire;
      case 'hiddenLine':
        return selected ? this.hiddenFillSelected : this.hiddenFill;
      case 'xray':
        return selected ? this.selectedStd : this.xrayMaterial(m);
      case 'illustration':
        if (selected) return this.illusSelected;
        if (this.illustration.fill === 'white') return this.illusWhite;
        if (this.illustration.fill === 'shaded') return this.illusShaded;
        return this.illustrationColorMaterial(m);
    }
  }

  private illustrationColorMaterial(m: THREE.Material): THREE.Material {
    let x = this.illusCache.get(m);
    if (!x) {
      const src = m as THREE.MeshStandardMaterial;
      const color = (src.color ?? new THREE.Color('#d0d4da')).clone().lerp(new THREE.Color(1, 1, 1), 0.12);
      x = new THREE.MeshMatcapMaterial({
        matcap: this.matcap,
        color,
        map: src.map ?? null,
        vertexColors: src.vertexColors,
        side: THREE.DoubleSide,
        ...this.offset,
      });
      this.illusCache.set(m, x);
    }
    return x;
  }

  private xrayMaterial(m: THREE.Material): THREE.Material {
    let x = this.xrayCache.get(m);
    if (!x) {
      const color = (m as THREE.MeshStandardMaterial).color ?? new THREE.Color('#b8bec9');
      x = new THREE.MeshStandardMaterial({
        color: color.clone(),
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 0.4,
        metalness: 0,
        vertexColors: (m as THREE.MeshStandardMaterial).vertexColors,
      });
      this.xrayCache.set(m, x);
    }
    return x;
  }

  private createEdges(mesh: THREE.Mesh): THREE.LineSegments | undefined {
    const g = mesh.geometry;
    const tris = g.index ? g.index.count / 3 : (g.getAttribute('position')?.count ?? 0) / 3;
    if (tris > 300_000) return undefined;
    let edgeGeo = this.edgesCache.get(g);
    if (!edgeGeo) {
      edgeGeo = createSharpEdgesGeometry(g, EDGE_THRESHOLD_DEG);
      this.edgesCache.set(g, edgeGeo);
    }
    const lines = new THREE.LineSegments(edgeGeo, this.edgeSurface);
    lines.userData.slInternal = true;
    lines.raycast = () => {};
    mesh.add(lines);
    mesh.userData.slEdges = lines;
    return lines;
  }

  dispose(): void {
    this.matcap.dispose();
    this.outline?.dispose();
    this.illusWhite.dispose();
    this.illusShaded.dispose();
    this.illusSelected.dispose();
    this.hiddenFill.dispose();
    this.hiddenFillSelected.dispose();
    this.wire.dispose();
    this.wireSelected.dispose();
    this.selectedStd.dispose();
    this.selectOverlay.dispose();
    this.edgeSurface.dispose();
    this.edgeLine.dispose();
    this.edgeInk.dispose();
    this.edgeXray.dispose();
    this.edgeSelected.dispose();
  }
}
