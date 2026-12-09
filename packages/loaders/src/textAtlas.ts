/**
 * 图纸文字图集批处理器（Glyph Atlas + 合批 Mesh）。
 * 把同一图层、同一图集页的成千上万个文字合并成一个 DrawCall，支持任意缩放锐利且轻松容纳数万字。
 */
import * as THREE from 'three';

export interface AtlasTextItem {
  text: string;
  position: [number, number, number];
  height: number;
  rotation: number;
  anchor: [number, number];
  color: [number, number, number];
  auto?: boolean;
}

const ATLAS_SIZE = 2048;
const TEXT_PX = 64;
const PAD = 6;
const TEXT_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", Arial, sans-serif';

interface GlyphInfo {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  wPx: number;
  hPx: number;
  advancePx: number;
}

interface AtlasPage {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  cursorX: number;
  cursorY: number;
  rowHeight: number;
  glyphs: Map<string, GlyphInfo>;
}

export class TextAtlasBuilder {
  private pages: AtlasPage[] = [];
  private glyphPage = new Map<string, { pageIdx: number; glyph: GlyphInfo }>();
  private readonly lineHeightPx = Math.ceil(TEXT_PX * 1.25);

  private createPage(): AtlasPage | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_SIZE;
    canvas.height = ATLAS_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = `${TEXT_PX}px ${TEXT_FONT}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    const page: AtlasPage = {
      canvas,
      ctx,
      texture,
      cursorX: PAD,
      cursorY: PAD,
      rowHeight: this.lineHeightPx + PAD * 2,
      glyphs: new Map(),
    };
    this.pages.push(page);
    return page;
  }

  private ensureGlyph(ch: string): { pageIdx: number; glyph: GlyphInfo } | null {
    const existing = this.glyphPage.get(ch);
    if (existing) return existing;

    let pageIdx = this.pages.length - 1;
    let page = pageIdx >= 0 ? this.pages[pageIdx] : this.createPage();
    if (!page) return null;
    pageIdx = this.pages.length - 1;

    page.ctx.font = `${TEXT_PX}px ${TEXT_FONT}`;
    const adv = Math.max(1, page.ctx.measureText(ch).width);
    const drawW = Math.min(ATLAS_SIZE - PAD * 2, Math.ceil(adv) + 4);
    const drawH = this.lineHeightPx;

    if (page.cursorX + drawW + PAD > ATLAS_SIZE) {
      page.cursorX = PAD;
      page.cursorY += page.rowHeight;
    }
    if (page.cursorY + drawH + PAD > ATLAS_SIZE) {
      page = this.createPage();
      if (!page) return null;
      pageIdx = this.pages.length - 1;
      page.ctx.font = `${TEXT_PX}px ${TEXT_FONT}`;
    }

    const x = page.cursorX;
    const y = page.cursorY;
    page.ctx.fillStyle = '#ffffff';
    page.ctx.textBaseline = 'alphabetic';
    page.ctx.fillText(ch, x + 2, y + TEXT_PX * 0.92);
    page.texture.needsUpdate = true;

    const glyph: GlyphInfo = {
      u0: x / ATLAS_SIZE,
      v1: 1 - y / ATLAS_SIZE,
      u1: (x + drawW) / ATLAS_SIZE,
      v0: 1 - (y + drawH) / ATLAS_SIZE,
      wPx: drawW,
      hPx: drawH,
      advancePx: adv,
    };
    page.cursorX += drawW + PAD;
    page.glyphs.set(ch, glyph);
    const entry = { pageIdx, glyph };
    this.glyphPage.set(ch, entry);
    return entry;
  }

  /** 把一组同图层的文字合批成若干 Mesh（按图集页与 auto 颜色分组） */
  buildLayerMeshes(items: AtlasTextItem[]): THREE.Mesh[] {
    if (!items.length || typeof document === 'undefined') return [];

    interface Bucket {
      pageIdx: number;
      auto: boolean;
      positions: number[];
      uvs: number[];
      linearColors: number[];
      srgbColors: number[];
    }

    const buckets = new Map<string, Bucket>();
    const getBucket = (pageIdx: number, auto: boolean): Bucket => {
      const key = `${pageIdx}:${auto ? 1 : 0}`;
      let b = buckets.get(key);
      if (!b) {
        b = { pageIdx, auto, positions: [], uvs: [], linearColors: [], srgbColors: [] };
        buckets.set(key, b);
      }
      return b;
    };

    const tmpColor = new THREE.Color();

    for (const item of items) {
      if (!item.text || !(item.height > 0)) continue;
      const lines = item.text.split('\n');
      const worldPerPx = item.height / (TEXT_PX * 0.72);
      const lineMetrics: { chars: { ch: string; entry: { pageIdx: number; glyph: GlyphInfo } | null }[]; widthPx: number }[] = [];
      let maxWidthPx = 1;

      for (const line of lines) {
        const chars: { ch: string; entry: { pageIdx: number; glyph: GlyphInfo } | null }[] = [];
        let lineW = 0;
        for (const ch of line) {
          if (ch === ' ' || ch === '\t') {
            const spacePx = TEXT_PX * (ch === '\t' ? 1.0 : 0.32);
            chars.push({ ch, entry: null });
            lineW += spacePx;
          } else {
            const entry = this.ensureGlyph(ch);
            if (!entry) continue;
            chars.push({ ch, entry });
            lineW += entry.glyph.advancePx;
          }
        }
        if (lineW > maxWidthPx) maxWidthPx = lineW;
        lineMetrics.push({ chars, widthPx: lineW });
      }

      const totalW = maxWidthPx * worldPerPx;
      const totalH = lines.length * this.lineHeightPx * worldPerPx;
      const ox = -item.anchor[0] * totalW;
      const oy = -item.anchor[1] * totalH;

      const cosR = Math.cos(item.rotation);
      const sinR = Math.sin(item.rotation);
      const px = item.position[0];
      const py = item.position[1];
      const pz = item.position[2];

      const [sr, sg, sb] = item.color;
      tmpColor.setRGB(sr, sg, sb, THREE.SRGBColorSpace);
      const lr = tmpColor.r;
      const lg = tmpColor.g;
      const lb = tmpColor.b;
      const isAuto = !!item.auto;

      const emitVertex = (b: Bucket, lx: number, ly: number, u: number, v: number) => {
        b.positions.push(px + lx * cosR - ly * sinR, py + lx * sinR + ly * cosR, pz);
        b.uvs.push(u, v);
        if (!isAuto) {
          b.linearColors.push(lr, lg, lb);
          b.srgbColors.push(sr, sg, sb);
        }
      };

      for (let li = 0; li < lineMetrics.length; li++) {
        const lm = lineMetrics[li];
        const lineTopY = oy + totalH - li * this.lineHeightPx * worldPerPx;
        const lineBottomY = lineTopY - this.lineHeightPx * worldPerPx;
        // 水平对齐跟随 anchor[0]
        let curX = ox + item.anchor[0] * (totalW - lm.widthPx * worldPerPx);

        for (const { ch, entry } of lm.chars) {
          if (!entry) {
            curX += TEXT_PX * (ch === '\t' ? 1.0 : 0.32) * worldPerPx;
            continue;
          }
          const g = entry.glyph;
          const x0 = curX - 2 * worldPerPx;
          const x1 = x0 + g.wPx * worldPerPx;
          const b = getBucket(entry.pageIdx, isAuto);

          // 两个三角形
          emitVertex(b, x0, lineBottomY, g.u0, g.v0);
          emitVertex(b, x1, lineBottomY, g.u1, g.v0);
          emitVertex(b, x1, lineTopY, g.u1, g.v1);

          emitVertex(b, x0, lineBottomY, g.u0, g.v0);
          emitVertex(b, x1, lineTopY, g.u1, g.v1);
          emitVertex(b, x0, lineTopY, g.u0, g.v1);

          curX += g.advancePx * worldPerPx;
        }
      }
    }

    const meshes: THREE.Mesh[] = [];
    for (const b of buckets.values()) {
      if (!b.positions.length) continue;
      const page = this.pages[b.pageIdx];
      if (!page) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(b.uvs, 2));
      if (!b.auto) {
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(b.linearColors, 3));
        geometry.userData.slSrgbColors = new Float32Array(b.srgbColors);
      }
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();

      const material = new THREE.MeshBasicMaterial({
        map: page.texture,
        transparent: true,
        alphaTest: 0.04,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexColors: !b.auto,
        color: new THREE.Color(1, 1, 1),
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.slAnnotation = true;
      if (b.auto) mesh.userData.slAutoColor = true;
      meshes.push(mesh);
    }
    return meshes;
  }
}
