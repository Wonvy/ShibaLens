/**
 * 屏幕空间轮廓线：补上三角网格边线画不出来的线。
 *
 * EdgesGeometry 只能画出相邻面夹角大的「硬边」，圆柱、球、圆角这类光滑曲面的外轮廓（随视角变化的轮廓线）
 * 画不出来。这里先把模型的法线和深度渲染到离屏缓冲，再在屏幕空间找三种不连续：
 *
 * - 覆盖度跳变：模型和背景的交界，也就是最外圈的轮廓（可以画得更粗）
 * - 深度跳变：前面的零件挡住后面的零件，或者曲面自己转过去（圆柱侧面的轮廓）
 * - 法线跳变：折边（可选，消隐线模式里已经有矢量边线，就不用再画一遍）
 *
 * 深度用 1/z（透视）或 z（正交）的二阶差分判断：平面在屏幕上的这个量是线性的，二阶差分为 0，
 * 所以斜着看的大平面不会被误判成轮廓。阈值按「一个像素在这个深度上对应多大」来定，缩放时线的疏密保持一致。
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
uniform float innerRadius;
uniform float outerRadius;
uniform float creaseCos;
uniform float useCreases;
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
  return vec4(normalize(t.rgb / t.a * 2.0 - 1.0), t.a);
}

void main() {
  vec2 dirs[4];
  dirs[0] = vec2(1.0, 0.0);
  dirs[1] = vec2(0.0, 1.0);
  dirs[2] = vec2(0.7071, 0.7071);
  dirs[3] = vec2(0.7071, -0.7071);

  vec4 c = readNormal(vUv);

  // 外轮廓：覆盖度变化
  float silhouette = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 o = dirs[i] * texel * outerRadius;
    float a1 = texture2D(tNormal, vUv + o).a;
    float a2 = texture2D(tNormal, vUv - o).a;
    silhouette = max(silhouette, max(abs(a1 - c.a), abs(a2 - c.a)));
  }
  silhouette = smoothstep(0.15, 0.6, silhouette);

  float inner = 0.0;
  if (c.a > 0.5) {
    float zc = viewDepth(vUv);
    // 这个深度上一个（设备）像素对应的世界尺寸
    float pw = isOrtho > 0.5 ? pixelWorld : pixelWorld * zc;
    // 表面越斜，相邻像素的深度本来就差得越多；三角化的小折角在斜面上也会被放大。
    // 阈值按法线算出的「本来该有的深度变化」加大，只有真正的遮挡（深度突然跳很多）才画线
    float slope = length(c.xy) / max(abs(c.z), 0.08);
    float threshold = 3.0 * pw * innerRadius * (1.0 + 1.5 * slope);
    for (int i = 0; i < 4; i++) {
      vec2 o = dirs[i] * texel * innerRadius;
      vec4 n1 = readNormal(vUv + o);
      vec4 n2 = readNormal(vUv - o);
      if (n1.a < 0.5 || n2.a < 0.5) continue;
      float z1 = viewDepth(vUv + o);
      float z2 = viewDepth(vUv - o);
      float jump;
      if (isOrtho > 0.5) {
        jump = abs(z1 + z2 - 2.0 * zc);
      } else {
        jump = abs(1.0 / z1 + 1.0 / z2 - 2.0 / zc) * zc * zc;
      }
      float depthEdge = smoothstep(threshold, threshold * 2.0, jump);
      float creaseEdge = useCreases * smoothstep(creaseCos, creaseCos - 0.12, min(dot(c.xyz, n1.xyz), dot(c.xyz, n2.xyz)));
      inner = max(inner, max(depthEdge, creaseEdge));
    }
    // 曲面转到侧面（快要和视线平行）时，法线在屏幕上变化极快，会被误判成折边，这里淡掉；
    // 真正的轮廓已经由覆盖度和另一侧（朝向相机的面）的深度跳变画出来了
    inner *= smoothstep(0.08, 0.25, abs(c.z));
  }

  float e = max(silhouette, inner);
  if (e < 0.02) discard;
  gl_FragColor = vec4(lineColor, e);
  #include <colorspace_fragment>
}`;

export class OutlinePass {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  private readonly material: THREE.ShaderMaterial;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly clearColor = new THREE.Color();
  private readonly size = new THREE.Vector2();

  constructor() {
    const depthTexture = new THREE.DepthTexture(1, 1);
    depthTexture.type = THREE.FloatType;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      samples: 4,
      depthTexture,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.HalfFloatType,
    });
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        tNormal: { value: this.target.texture },
        tDepth: { value: depthTexture },
        texel: { value: new THREE.Vector2(1, 1) },
        cameraNear: { value: 0.1 },
        cameraFar: { value: 100 },
        isOrtho: { value: 0 },
        pixelWorld: { value: 0.001 },
        innerRadius: { value: 1 },
        outerRadius: { value: 1 },
        creaseCos: { value: Math.cos(THREE.MathUtils.degToRad(35)) },
        useCreases: { value: 0 },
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

  /**
   * 在已经画好的画面上叠加轮廓线。
   * 调用前主场景已经渲染到屏幕上（autoClear 关掉也没关系，这里会自己处理）。
   */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, options: OutlineOptions): void {
    renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, Math.floor(this.size.x));
    const h = Math.max(1, Math.floor(this.size.y));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const dpr = renderer.getPixelRatio();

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
    u.texel.value.set(1 / w, 1 / h);
    u.cameraNear.value = camera.near;
    u.cameraFar.value = camera.far;
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    u.isOrtho.value = ortho ? 1 : 0;
    if (ortho) {
      const c = camera as THREE.OrthographicCamera;
      u.pixelWorld.value = (c.top - c.bottom) / c.zoom / h;
    } else {
      const c = camera as THREE.PerspectiveCamera;
      u.pixelWorld.value = (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / c.zoom / h;
    }
    // 线宽是两侧采样距离的两倍；至少 1 个设备像素
    u.innerRadius.value = Math.max(1, (options.width * dpr) / 2);
    u.outerRadius.value = Math.max(1, (options.outerWidth * dpr) / 2);
    u.useCreases.value = options.creases ? 1 : 0;
    u.creaseCos.value = Math.cos(THREE.MathUtils.degToRad(options.creaseAngle));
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
