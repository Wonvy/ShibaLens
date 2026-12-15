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
 * 性能与抗锯齿：
 * - 低/中 DPR 屏幕（1× / 1.25× / 1.5×）使用 2×2 超采样离屏缓冲：先输出 1 通道 R8 边缘掩码，
 *   再靠一次硬件线性采样直接完成 2×2 子像素平均，既让深度轮廓获得 4× 抗锯齿与 0.4–1.0 CSS px 细线，
 *   又避免在单 Pass 里展开 4 份边缘采样导致 Windows D3D11/FXC 编译卡顿数秒；
 * - 全部采样使用显式 mip 0（texture2DLodEXT），消除梯度分支展开警告并启用真正的背景/圈数早退。
 * - 高 DPR 屏幕（≥ 1.75×）本身已有足够子像素密度，使用 1× + 4× MSAA 并直接叠画到屏幕。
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
  // 通过光学不透明度模拟亚像素细线；支持调至极细发丝线（0.1–0.8px）时平滑淡化。
  const atUnit = THREE.MathUtils.clamp(0.3 + 0.42 * safeDpr * 0.72, 0.56, 1);
  const edgeOpacity =
    w >= 1
      ? THREE.MathUtils.clamp(0.3 + innerWidth * safeDpr * 0.72, 0.56, 1)
      : THREE.MathUtils.clamp(atUnit * Math.pow(w, 0.78), 0.12, 1);
  const tangentOpacity = THREE.MathUtils.clamp(w * 0.16 * safeDpr, 0.04, 0.45);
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

const edgeFragmentShader = /* glsl */ `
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
uniform int outerRings;
uniform int innerTaps;
uniform vec3 lineColor;
uniform float maskOnly;
varying vec2 vUv;

float viewDepth(vec2 uv) {
  float d = texture2DLodEXT(tDepth, uv, 0.0).x;
  return isOrtho > 0.5
    ? -orthographicDepthToViewZ(d, cameraNear, cameraFar)
    : -perspectiveDepthToViewZ(d, cameraNear, cameraFar);
}

// 多重采样会把边缘像素和透明背景混在一起，先除掉覆盖度再解码法线
vec4 readNormal(vec2 uv) {
  vec4 t = texture2DLodEXT(tNormal, uv, 0.0);
  if (t.a < 0.01) return vec4(0.0);
  vec3 n = t.rgb / t.a * 2.0 - 1.0;
  float len2 = dot(n, n);
  if (len2 < 1e-6) return vec4(0.0, 0.0, 1.0, t.a);
  return vec4(n * inversesqrt(len2), t.a);
}

void main() {
  vec4 c = readNormal(vUv);
  // 轮廓线只在模型覆盖像素内向内绘制，纯背景立即早退
  if (c.a < 0.01) {
    if (maskOnly > 0.5) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    discard;
  }

  // ① 最外圈轮廓：利用线性过滤的向内覆盖度跌落，积分线宽严格等于 outerWidth，不向背景膨胀
  float silhouette = 0.0;
  if (outerRings > 0) {
    for (int ring = 0; ring < 4; ring++) {
      if (ring >= outerRings || silhouette >= 0.999) break;
      float r = ring == 3 ? min(outerWidth, 4.5) : min(outerWidth, float(ring + 1));
      vec2 o0 = vec2(r, 0.0) * texel;
      vec2 o1 = vec2(0.0, r) * texel;
      vec2 o2 = vec2(0.70710678 * r, 0.70710678 * r) * texel;
      vec2 o3 = vec2(0.70710678 * r, -0.70710678 * r) * texel;
      float minA = min(
        min(texture2DLodEXT(tNormal, vUv + o0, 0.0).a, texture2DLodEXT(tNormal, vUv - o0, 0.0).a),
        min(texture2DLodEXT(tNormal, vUv + o1, 0.0).a, texture2DLodEXT(tNormal, vUv - o1, 0.0).a)
      );
      minA = min(
        minA,
        min(
          min(texture2DLodEXT(tNormal, vUv + o2, 0.0).a, texture2DLodEXT(tNormal, vUv - o2, 0.0).a),
          min(texture2DLodEXT(tNormal, vUv + o3, 0.0).a, texture2DLodEXT(tNormal, vUv - o3, 0.0).a)
        )
      );
      silhouette = max(silhouette, c.a - minA);
    }
    silhouette = clamp(silhouette, 0.0, 1.0);
    // 极细线宽（< 1 缓冲像素）按光学覆盖度同步收轻，确保发丝线在各 DPI 屏幕都能清晰区分
    if (outerWidth < 1.0) silhouette *= outerWidth;
  }

  // ② 内部深度跳变与可选折边：按各向同性权重组合 1 / 2 / 3 像素步长，单侧绘制避免双倍发粗
  float inner = 0.0;
  if (c.a > 0.5 && innerTaps > 0 && silhouette < 0.999) {
    float zc = viewDepth(vUv);
    float pw = isOrtho > 0.5 ? pixelWorld : pixelWorld * zc;
    float slope = length(c.xy) / max(abs(c.z), 0.12);
    float fgMask = smoothstep(0.20, 0.34, abs(c.z));
    float creaseFade = useCreases > 0.5 ? smoothstep(0.12, 0.30, abs(c.z)) : 0.0;
    float baseThresh = 2.0 * pw * (1.0 + 0.55 * slope);

    float card1W = min(innerWidth, 1.0);
    float diag1W = innerWidth <= 1.0
      ? 0.41421356 * innerWidth
      : clamp(innerWidth * 1.41421356 - 1.0, 0.0, 1.0);
    float card2W = clamp(innerWidth - 1.0, 0.0, 1.0);
    float diag2W = clamp(innerWidth * 1.41421356 - 2.0, 0.0, 1.0);
    float card3W = clamp(innerWidth - 2.0, 0.0, 1.0);

    vec4 taps[10];
    taps[0] = vec4(1.0,  0.0, 1.0,        card1W);
    taps[1] = vec4(0.0,  1.0, 1.0,        card1W);
    taps[2] = vec4(1.0,  1.0, 1.41421356, diag1W);
    taps[3] = vec4(1.0, -1.0, 1.41421356, diag1W);
    taps[4] = vec4(2.0,  0.0, 2.0,        card2W);
    taps[5] = vec4(0.0,  2.0, 2.0,        card2W);
    taps[6] = vec4(2.0,  2.0, 2.82842712, diag2W);
    taps[7] = vec4(2.0, -2.0, 2.82842712, diag2W);
    taps[8] = vec4(3.0,  0.0, 3.0,        card3W);
    taps[9] = vec4(0.0,  3.0, 3.0,        card3W);

    for (int i = 0; i < 10; i++) {
      if (i >= innerTaps || inner >= 0.999) break;
      float w = taps[i].w;
      if (w <= 0.001) continue;
      vec2 o = taps[i].xy * texel;
      vec4 n1 = readNormal(vUv + o);
      if (n1.a >= 0.5) {
        if (creaseFade > 0.001 && i < 6) {
          float cr = smoothstep(creaseCos, creaseCos - 0.12, dot(c.xyz, n1.xyz));
          inner = max(inner, cr * w * creaseFade);
        }
        vec4 n2 = readNormal(vUv - o);
        if (n2.a >= 0.5) {
          float z1 = viewDepth(vUv + o);
          float z2 = viewDepth(vUv - o);
          float lap = isOrtho > 0.5
            ? (z1 + z2 - 2.0 * zc)
            : ((2.0 / zc - 1.0 / z1 - 1.0 / z2) * zc * zc);
          float threshold = baseThresh * taps[i].z;
          float edge = smoothstep(threshold, threshold * 2.0, abs(lap));
          if (edge > 0.001) {
            // 前景侧（lap > 0）与背景侧（lap < 0）按前景法线朝向互补分摊，总宽度严格保持 1 份
            float side = lap > 0.0
              ? fgMask
              : (1.0 - smoothstep(0.20, 0.34, abs((z1 < z2 ? n1 : n2).z)));
            inner = max(inner, edge * side * w);
          }
        }
      }
    }
  }

  float e = max(silhouette, inner);
  if (maskOnly > 0.5) {
    gl_FragColor = vec4(e, 0.0, 0.0, 1.0);
    return;
  }
  if (e < 0.015) discard;
  gl_FragColor = vec4(lineColor, e);
  #include <colorspace_fragment>
}`;

const blitFragmentShader = /* glsl */ `
uniform sampler2D tEdge;
uniform vec3 lineColor;
varying vec2 vUv;
void main() {
  // 2×2 超采样 R8 掩码的中心点线性采样等价于 4 个子像素的精确平均
  float e = texture2DLodEXT(tEdge, vUv, 0.0).r;
  if (e < 0.015) discard;
  gl_FragColor = vec4(lineColor, e);
  #include <colorspace_fragment>
}`;

export class OutlinePass {
  private target: THREE.WebGLRenderTarget;
  private edgeTarget: THREE.WebGLRenderTarget | null = null;
  private readonly normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  private readonly edgeMaterial: THREE.ShaderMaterial;
  private readonly blitMaterial: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly clearColor = new THREE.Color();
  private readonly size = new THREE.Vector2();

  constructor() {
    this.target = this.createTarget(1, 1, 0);
    this.edgeMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader: edgeFragmentShader,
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
        outerRings: { value: 2 },
        innerTaps: { value: 4 },
        lineColor: { value: new THREE.Color(0x111111) },
        maskOnly: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.blitMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader: blitFragmentShader,
      uniforms: {
        tEdge: { value: null },
        lineColor: { value: new THREE.Color(0x111111) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.edgeMaterial);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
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

  private ensureEdgeTarget(w: number, h: number): THREE.WebGLRenderTarget {
    if (!this.edgeTarget) {
      this.edgeTarget = new THREE.WebGLRenderTarget(w, h, {
        format: THREE.RedFormat,
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      this.blitMaterial.uniforms.tEdge.value = this.edgeTarget.texture;
    } else if (this.edgeTarget.width !== w || this.edgeTarget.height !== h) {
      this.edgeTarget.setSize(w, h);
    }
    return this.edgeTarget;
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
      this.edgeMaterial.uniforms.tNormal.value = this.target.texture;
      this.edgeMaterial.uniforms.tDepth.value = this.target.depthTexture;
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

    // ② 边缘检测 uniform
    const u = this.edgeMaterial.uniforms;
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
    u.outerRings.value = cfg.outerWidthPx <= 0.001 ? 0 : Math.min(4, Math.ceil(cfg.outerWidthPx));
    u.innerTaps.value =
      cfg.innerWidthPx <= 0.001
        ? 0
        : cfg.innerWidthPx <= 1.001
          ? 4
          : cfg.innerWidthPx <= 1.4143
            ? 6
            : cfg.innerWidthPx <= 2.001
              ? 8
              : 10;
    u.lineColor.value.set(options.color);

    renderer.autoClear = false;
    if (cfg.supersample === 2) {
      // 2×2 超采样：先写 R8 边缘掩码，再通过单次线性过滤降采样叠到屏幕
      const edgeTarget = this.ensureEdgeTarget(cfg.targetWidth, cfg.targetHeight);
      u.maskOnly.value = 1;
      this.quad.material = this.edgeMaterial;
      renderer.setRenderTarget(edgeTarget);
      renderer.render(this.quadScene, this.quadCamera);

      this.blitMaterial.uniforms.lineColor.value.set(options.color);
      this.quad.material = this.blitMaterial;
      renderer.setRenderTarget(prevTarget);
      renderer.render(this.quadScene, this.quadCamera);
    } else {
      u.maskOnly.value = 0;
      this.quad.material = this.edgeMaterial;
      renderer.setRenderTarget(prevTarget);
      renderer.render(this.quadScene, this.quadCamera);
    }
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.edgeTarget?.dispose();
    this.normalMaterial.dispose();
    this.edgeMaterial.dispose();
    this.blitMaterial.dispose();
    this.quad.geometry.dispose();
  }
}
