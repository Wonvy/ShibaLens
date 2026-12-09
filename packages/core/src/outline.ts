/**
 * 屏幕空间轮廓线：补上三角网格边线画不出来的线。
 *
 * EdgesGeometry 只能画出相邻面夹角大的「硬边」，圆柱、球、圆角这类光滑曲面的外轮廓（随视角变化的轮廓线）
 * 画不出来。这里先把模型的法线和深度渲染到离屏缓冲，再在屏幕空间找三种不连续：
 *
 * - 覆盖度跳变：模型和背景的交界，也就是最外圈的轮廓（可按亚像素精度独立控宽，且只向内画，不向外膨胀发胖）
 * - 深度跳变：前面的零件挡住后面的零件，或者曲面自己转过去（圆柱侧面的轮廓）；只画单侧像素，避免细小文字/筋条双倍发粗
 * - 法线跳变：折边（仅粗线模式启用，单侧判定避免叠加双线）
 *
 * 抗锯齿与细线精度：
 * - 低/中 DPR 屏幕（1× / 1.25× / 1.5×）使用 2×2 超采样离屏缓冲，使无法 MSAA 的深度缓冲同样具备 4× 抗锯齿，
 *   并支持 0.4–1.0 CSS px 的精细亚像素线宽；
 * - 高 DPR 屏幕（≥ 1.75×）本身已有足够子像素密度，使用 1× + 4× MSAA 兼顾清晰度与性能。
 */
import * as THREE from 'three';

/** 参与轮廓计算的物体都打开这一层（零件网格）；边线、选中高亮、地面、测量标注都不在这一层 */
export const OUTLINE_LAYER = 3;

export interface OutlineOptions {
  /** 内部线宽（CSS 像素） */
  width: number;
  /** 最外圈轮廓线宽（CSS 像素） */
  outerWidth: number;
  color: THREE.ColorRepresentation;
  /** 是否用法线检测折边 */
  creases: boolean;
  /** 折边角度阈值（度） */
  creaseAngle: number;
}

export interface OutlinePassConfig {
  /** 离屏法线/深度缓冲的超采样倍数（1 或 2） */
  supersample: 1 | 2;
  /** 离屏缓冲像素尺寸 */
  targetWidth: number;
  targetHeight: number;
  /** 离屏缓冲 MSAA 采样数（2× SSAA 时为 0，1× 时为 4） */
  samples: number;
  /** 目标缓冲纹理像素为单位的内部线宽 / 外轮廓线宽 */
  innerWidthPx: number;
  outerWidthPx: number;
}

export interface IllustrationPreviewStyle {
  /** 内部轮廓（曲面轮廓 / 遮挡边）的目标线宽（CSS 像素） */
  innerWidth: number;
  /** 最外圈轮廓的目标线宽（CSS 像素） */
  outerWidth: number;
  /** 是否在屏幕空间额外补粗折边（仅「粗」档启用，避免细/中档在硬边上叠画出双线） */
  creases: boolean;
  /** 硬边（LineSegments，硬件固定 1 设备像素）的光学不透明度，在低 DPR 下模拟亚像素细线 */
  edgeOpacity: number;
  /** 相切边（STEP / IGES 圆角过渡线）的光学不透明度 */
  tangentOpacity: number;
}

/** 计算离屏轮廓缓冲的分辨率、采样方式与目标纹理像素线宽 */
export function resolveOutlinePassConfig(
  drawingWidth: number,
  drawingHeight: number,
  dpr: number,
  options: Pick<OutlineOptions, 'width' | 'outerWidth'>,
  maxTextureSize = 4096,
): OutlinePassConfig {
  const w = Math.max(1, Math.floor(drawingWidth));
  const h = Math.max(1, Math.floor(drawingHeight));
  const safeDpr = Math.max(0.5, dpr);
  const maxDim = Math.min(maxTextureSize, 4096);
  const supersample: 1 | 2 = safeDpr < 1.75 && w * 2 <= maxDim && h * 2 <= maxDim ? 2 : 1;
  const effDpr = safeDpr * supersample;
  return {
    supersample,
    targetWidth: w * supersample,
    targetHeight: h * supersample,
    samples: supersample === 2 ? 0 : 4,
    innerWidthPx: Math.max(0, Math.min(options.width * effDpr, 4.0)),
    outerWidthPx: Math.max(0, Math.min(options.outerWidth * effDpr, 4.5)),
  };
}

/** 说明书预览模式的线宽与墨色光学密度：与 SVG 导出线宽比例保持一致，并适配 1×/2× 屏幕 */
export function resolveIllustrationPreviewStyle(
  lineWidth: number,
  isQuad: boolean,
  dpr: number,
): IllustrationPreviewStyle {
  const safeLw = Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : 1.5;
  const safeDpr = Math.max(0.5, dpr);
  const w = safeLw * (isQuad ? 0.72 : 1);
  const innerWidth = w * 0.42;
  const outerWidth = w * 0.72;
  // WebGL 线段固定 1 设备像素（= 1 / dpr CSS px）；当目标折边线宽小于 1 设备像素时，
  // 适度压轻不透明度模拟亚像素细线的光学笔重，保持细 / 中 / 粗三档清晰可辨。
  const edgeOpacity = THREE.MathUtils.clamp(0.3 + innerWidth * safeDpr * 0.72, 0.56, 1);
  const tangentOpacity = THREE.MathUtils.clamp(w * 0.16 * safeDpr, 0.16, 0.45);
  return {
    innerWidth,
    outerWidth,
    creases: w >= 1.6,
    edgeOpacity,
    tangentOpacity,
  };
}

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const fragmentShader = /* glsl */ `
#include <packing>
uniform sampler2D tNormal;
uniform sampler2D tDepth;
uniform vec2 texel;
uniform float cameraNear;
uniform float cameraFar;
uniform float isOrtho;
uniform float pixelWorld;
uniform float innerWidth;
uniform float outerWidth;
uniform float creaseCos;
uniform float useCreases;
uniform float supersample;
uniform vec3 lineColor;
varying vec2 vUv;

float viewDepth(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  return isOrtho > 0.5
    ? -orthographicDepthToViewZ(d, cameraNear, cameraFar)
    : -perspectiveDepthToViewZ(d, cameraNear, cameraFar);
}

// 多重采样会把边缘像素和透明背景混在一起，先除掉覆盖度再解码法线
vec4 readNormal(vec2 uv) {
  vec4 t = texture2D(tNormal, uv);
  if (t.a < 0.01) return vec4(0.0);
  vec3 n = t.rgb / t.a * 2.0 - 1.0;
  float len2 = dot(n, n);
  if (len2 < 1e-6) return vec4(0.0, 0.0, 1.0, t.a);
  return vec4(n * inversesqrt(len2), t.a);
}

// 单侧深度跳变检测：
// - 平面上二阶差分严格为 0；
// - 前景像素（lap > 0）与背景像素（lap < 0）按前景表面法线朝向互补分摊，总宽度严格保持 1 份：
//   朝向相机的盒体/文字/筋条（|n_fg.z| >= 0.42）100% 画在前景，零背景外溢；
//   圆柱/球面等掠射曲面轮廓（|n_fg.z| <= 0.28）100% 切到低斜率背景侧，不会因高斜率阈值断线。
float evalDepthPair(vec2 uv, vec2 o, float stepLen, vec4 c, float zc, float pw, float slope) {
  vec4 n1 = readNormal(uv + o);
  vec4 n2 = readNormal(uv - o);
  if (n1.a < 0.5 || n2.a < 0.5) return 0.0;

  float z1 = viewDepth(uv + o);
  float z2 = viewDepth(uv - o);

  float lap;
  if (isOrtho > 0.5) {
    lap = z1 + z2 - 2.0 * zc;
  } else {
    lap = (2.0 / zc - 1.0 / z1 - 1.0 / z2) * zc * zc;
  }

  float threshold = 2.0 * pw * stepLen * (1.0 + 0.55 * slope);
  float edge = smoothstep(threshold, threshold * 2.0, abs(lap));
  if (edge < 0.001) return 0.0;

  if (lap > 0.0) {
    return edge * smoothstep(0.20, 0.34, abs(c.z));
  } else {
    vec4 nNear = z1 < z2 ? n1 : n2;
    return edge * (1.0 - smoothstep(0.20, 0.34, abs(nNear.z)));
  }
}

// 单侧法线折边检测（仅检测正方向邻域，避免同一条折边在两侧重复画成 2 倍粗）
float evalCreaseOneSide(vec2 uv, vec2 o, vec4 c) {
  vec4 n1 = readNormal(uv + o);
  if (n1.a < 0.5) return 0.0;
  return smoothstep(creaseCos, creaseCos - 0.12, dot(c.xyz, n1.xyz));
}

float evalEdgeAt(vec2 uv) {
  vec4 c = readNormal(uv);
  // 轮廓线只在模型覆盖像素内向内绘制，纯背景直接跳过
  if (c.a < 0.01) return 0.0;

  // ① 最外圈轮廓：利用线性过滤的向内覆盖度跌落，积分线宽严格等于 outerWidth，不向背景膨胀
  float silhouette = 0.0;
  if (outerWidth > 0.001) {
    vec2 sDirs[4];
    sDirs[0] = vec2(1.0, 0.0);
    sDirs[1] = vec2(0.0, 1.0);
    sDirs[2] = vec2(0.70710678, 0.70710678);
    sDirs[3] = vec2(0.70710678, -0.70710678);

    float r1 = min(outerWidth, 1.0);
    for (int i = 0; i < 4; i++) {
      vec2 o = sDirs[i] * texel * r1;
      float a1 = texture2D(tNormal, uv + o).a;
      float a2 = texture2D(tNormal, uv - o).a;
      silhouette = max(silhouette, c.a - min(a1, a2));
    }
    if (outerWidth > 1.001 && silhouette < 0.999) {
      float r2 = min(outerWidth, 2.0);
      for (int i = 0; i < 4; i++) {
        vec2 o = sDirs[i] * texel * r2;
        float a1 = texture2D(tNormal, uv + o).a;
        float a2 = texture2D(tNormal, uv - o).a;
        silhouette = max(silhouette, c.a - min(a1, a2));
      }
    }
    if (outerWidth > 2.001 && silhouette < 0.999) {
      float r3 = min(outerWidth, 3.0);
      for (int i = 0; i < 4; i++) {
        vec2 o = sDirs[i] * texel * r3;
        float a1 = texture2D(tNormal, uv + o).a;
        float a2 = texture2D(tNormal, uv - o).a;
        silhouette = max(silhouette, c.a - min(a1, a2));
      }
    }
    if (outerWidth > 3.001 && silhouette < 0.999) {
      float r4 = min(outerWidth, 4.5);
      for (int i = 0; i < 4; i++) {
        vec2 o = sDirs[i] * texel * r4;
        float a1 = texture2D(tNormal, uv + o).a;
        float a2 = texture2D(tNormal, uv - o).a;
        silhouette = max(silhouette, c.a - min(a1, a2));
      }
    }
    silhouette = clamp(silhouette, 0.0, 1.0);
  }

  // ② 内部深度跳变与可选折边：按各向同性权重组合 1 / 2 / 3 像素步长，让横竖与 45° 斜线等宽
  float inner = 0.0;
  if (c.a > 0.5 && innerWidth > 0.001 && silhouette < 0.999) {
    float zc = viewDepth(uv);
    float pw = isOrtho > 0.5 ? pixelWorld : pixelWorld * zc;
    float slope = length(c.xy) / max(abs(c.z), 0.12);

    float card1W = min(innerWidth, 1.0);
    float diag1W = innerWidth <= 1.0
      ? 0.41421356 * innerWidth
      : clamp(innerWidth * 1.41421356 - 1.0, 0.0, 1.0);

    vec2 ox1 = vec2(texel.x, 0.0);
    vec2 oy1 = vec2(0.0, texel.y);
    vec2 od1 = vec2(texel.x, texel.y);
    vec2 od2 = vec2(texel.x, -texel.y);

    float d1c = max(
      evalDepthPair(uv, ox1, 1.0, c, zc, pw, slope),
      evalDepthPair(uv, oy1, 1.0, c, zc, pw, slope)
    );
    float d1d = max(
      evalDepthPair(uv, od1, 1.41421356, c, zc, pw, slope),
      evalDepthPair(uv, od2, 1.41421356, c, zc, pw, slope)
    );
    inner = max(d1c * card1W, d1d * diag1W);

    if (innerWidth > 1.001 && inner < 0.999) {
      float card2W = clamp(innerWidth - 1.0, 0.0, 1.0);
      float d2c = max(
        evalDepthPair(uv, ox1 * 2.0, 2.0, c, zc, pw, slope),
        evalDepthPair(uv, oy1 * 2.0, 2.0, c, zc, pw, slope)
      );
      inner = max(inner, d2c * card2W);

      if (innerWidth > 1.4143 && inner < 0.999) {
        float diag2W = clamp(innerWidth * 1.41421356 - 2.0, 0.0, 1.0);
        float d2d = max(
          evalDepthPair(uv, od1 * 2.0, 2.82842712, c, zc, pw, slope),
          evalDepthPair(uv, od2 * 2.0, 2.82842712, c, zc, pw, slope)
        );
        inner = max(inner, d2d * diag2W);
      }
    }

    if (innerWidth > 2.001 && inner < 0.999) {
      float card3W = clamp(innerWidth - 2.0, 0.0, 1.0);
      float d3c = max(
        evalDepthPair(uv, ox1 * 3.0, 3.0, c, zc, pw, slope),
        evalDepthPair(uv, oy1 * 3.0, 3.0, c, zc, pw, slope)
      );
      inner = max(inner, d3c * card3W);
    }

    if (useCreases > 0.5 && inner < 0.999) {
      // 曲面转到侧面（快要和视线平行）时法线变化剧烈，淡掉折边检测避免出现假噪点
      float creaseFade = smoothstep(0.12, 0.30, abs(c.z));
      if (creaseFade > 0.001) {
        float c1c = max(evalCreaseOneSide(uv, ox1, c), evalCreaseOneSide(uv, oy1, c));
        float c1d = max(evalCreaseOneSide(uv, od1, c), evalCreaseOneSide(uv, od2, c));
        float cr = max(c1c * card1W, c1d * diag1W);
        if (innerWidth > 1.001 && cr < 0.999) {
          float card2W = clamp(innerWidth - 1.0, 0.0, 1.0);
          float c2c = max(evalCreaseOneSide(uv, ox1 * 2.0, c), evalCreaseOneSide(uv, oy1 * 2.0, c));
          cr = max(cr, c2c * card2W);
        }
        inner = max(inner, cr * creaseFade);
      }
    }
  }

  return max(silhouette, inner);
}

void main() {
  float e;
  if (supersample > 1.5) {
    // 2×2 子像素解析：把超采样缓冲的四个子像素平均成一个平滑抗锯齿输出像素
    vec2 h = texel * 0.5;
    e = 0.25 * (
      evalEdgeAt(vUv + vec2(-h.x, -h.y)) +
      evalEdgeAt(vUv + vec2( h.x, -h.y)) +
      evalEdgeAt(vUv + vec2(-h.x,  h.y)) +
      evalEdgeAt(vUv + vec2( h.x,  h.y))
    );
  } else {
    e = evalEdgeAt(vUv);
  }

  if (e < 0.015) discard;
  gl_FragColor = vec4(lineColor, e);
  #include <colorspace_fragment>
}`;

export class OutlinePass {
  private target: THREE.WebGLRenderTarget;
  private readonly normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  private readonly material: THREE.ShaderMaterial;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly clearColor = new THREE.Color();
  private readonly size = new THREE.Vector2();

  constructor() {
    this.target = this.createTarget(1, 1, 0);
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        tNormal: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        texel: { value: new THREE.Vector2(1, 1) },
        cameraNear: { value: 0.1 },
        cameraFar: { value: 100 },
        isOrtho: { value: 0 },
        pixelWorld: { value: 0.001 },
        innerWidth: { value: 1 },
        outerWidth: { value: 1.5 },
        creaseCos: { value: Math.cos(THREE.MathUtils.degToRad(35)) },
        useCreases: { value: 0 },
        supersample: { value: 1 },
        lineColor: { value: new THREE.Color(0x111111) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.quadScene.add(quad);
  }

  private createTarget(w: number, h: number, samples: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(w, h);
    depthTexture.type = THREE.FloatType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;
    return new THREE.WebGLRenderTarget(w, h, {
      samples,
      depthTexture,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.HalfFloatType,
    });
  }

  /**
   * 在已经画好的画面上叠加轮廓线。
   * 调用前主场景已经渲染到屏幕上（autoClear 关掉也没关系，这里会自己处理）。
   */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, options: OutlineOptions): void {
    renderer.getDrawingBufferSize(this.size);
    const dpr = renderer.getPixelRatio();
    const cfg = resolveOutlinePassConfig(
      this.size.x,
      this.size.y,
      dpr,
      options,
      renderer.capabilities.maxTextureSize,
    );

    if (this.target.samples !== cfg.samples) {
      this.target.depthTexture?.dispose();
      this.target.dispose();
      this.target = this.createTarget(cfg.targetWidth, cfg.targetHeight, cfg.samples);
      this.material.uniforms.tNormal.value = this.target.texture;
      this.material.uniforms.tDepth.value = this.target.depthTexture;
    } else if (this.target.width !== cfg.targetWidth || this.target.height !== cfg.targetHeight) {
      this.target.setSize(cfg.targetWidth, cfg.targetHeight);
    }

    // ① 法线 + 深度
    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;
    const prevMask = camera.layers.mask;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    const prevAutoClear = renderer.autoClear;

    scene.overrideMaterial = this.normalMaterial;
    scene.background = null;
    camera.layers.set(OUTLINE_LAYER);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);

    scene.overrideMaterial = prevOverride;
    scene.background = prevBackground;
    camera.layers.mask = prevMask;
    renderer.setClearColor(this.clearColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);

    // ② 在屏幕上叠加线条
    const u = this.material.uniforms;
    u.texel.value.set(1 / cfg.targetWidth, 1 / cfg.targetHeight);
    u.cameraNear.value = camera.near;
    u.cameraFar.value = camera.far;
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    u.isOrtho.value = ortho ? 1 : 0;
    if (ortho) {
      const c = camera as THREE.OrthographicCamera;
      u.pixelWorld.value = (c.top - c.bottom) / c.zoom / cfg.targetHeight;
    } else {
      const c = camera as THREE.PerspectiveCamera;
      u.pixelWorld.value = (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / c.zoom / cfg.targetHeight;
    }
    u.innerWidth.value = cfg.innerWidthPx;
    u.outerWidth.value = cfg.outerWidthPx;
    u.useCreases.value = options.creases ? 1 : 0;
    u.creaseCos.value = Math.cos(THREE.MathUtils.degToRad(options.creaseAngle));
    u.supersample.value = cfg.supersample;
    u.lineColor.value.set(options.color);

    renderer.autoClear = false;
    renderer.render(this.quadScene, this.quadCamera);
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.normalMaterial.dispose();
    this.material.dispose();
  }
}
