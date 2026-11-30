/**
 * 共享连接和画面同步。
 *
 * 连接：页面由 ShibaLens 的服务提供时（网页版开发 / 预览服务器、桌面版内置服务），
 * 一条连接同时收在线列表和画面同步消息。
 *
 * 画面同步（主机在共享面板里开启）：所有人看同一个画面。谁转动、缩放视图，切换显示模式、
 * 爆炸、零件平铺，选中零件，其他人都跟着变；主机重新打开（修改后的）模型，其他人自动刷新。
 *
 * 防止回声：别人的变化应用到本地时不再发出去。相机是连续变化的（动画会持续几帧），
 * 所以只有本地刚有过操作（鼠标、键盘、触摸）时才把相机变化发出去。
 */
import type { CameraState, DisplayMode, ExplodeMode } from '@shibalens/core';
import type { ShareAuthResult, ShareSyncMessage, ShareSyncState } from '@shibalens/platform';
import { closeModel, currentModelSource, getViewer, openUrl, select, setDisplayMode, setExplode, setExplodeMode, setPartsMode, setTileStack, shareCurrentModel } from './actions';
import { getSelf, reportModel } from './presence';
import { getShare } from './share';
import { getState, setState, toast, useStore } from './store';

/** 同步的画面状态；每条消息只带变化的字段 */
export interface SyncSnapshot {
  model?: { path: string; name: string } | null;
  camera?: CameraState;
  displayMode?: DisplayMode;
  explodeMode?: ExplodeMode;
  explode?: number;
  /** 选中零件在模型树里的路径（对象 id 每台设备都不一样） */
  selection?: string | null;
  parts?: { on: boolean; stack: boolean };
}

/** 本地操作之后多久之内的相机 / 爆炸变化算「自己操作的」 */
const LOCAL_WINDOW = 900;
/** 跟随别人的相机之后，这段时间内本地相机的变化不发出去（除非正在拖动视口） */
const REMOTE_QUIET = 700;
/** 连续变化（相机、爆炸）最多每秒发十几次 */
const THROTTLE = 66;

/**
 * 每个页面自己的 id（同步消息的发送者）。访客 id 存在本地，同一个浏览器开两个标签页时是一样的，
 * 不能用来分辨「这条消息是不是我自己发的」。
 */
const pageId = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

let isHost = false;
/** 合并后的远端状态：跟随恢复、远端模型加载完后用来对齐 */
let remote: SyncSnapshot = {};
let applying = 0;
let lastLocal = 0;
let viewportDrag = false;
let lastViewportInput = 0;
let remoteCameraUntil = 0;
let loadingModel: string | null = null;

const active = () => getState().sync && getState().syncFollow;

function send(patch: SyncSnapshot): void {
  if (!active() || applying) return;
  const message: ShareSyncMessage = { from: pageId, patch: patch as Record<string, unknown> };
  void getShare().sendSync(message);
}

/** 连续变化的字段：节流发送，停下来时补发最后一次 */
function throttled(make: () => SyncSnapshot | null): () => void {
  let last = 0;
  let timer = 0;
  const flush = () => {
    timer = 0;
    last = performance.now();
    const patch = make();
    if (patch) send(patch);
  };
  return () => {
    const wait = THROTTLE - (performance.now() - last);
    if (wait <= 0) flush();
    else if (!timer) timer = window.setTimeout(flush, wait);
  };
}

const sendCamera = throttled(() => {
  const v = getViewer();
  return v && getState().model ? { camera: v.getCameraState() } : null;
});

const sendExplode = throttled(() => ({ explode: getState().explode }));

/** 相机变化是不是本地用户造成的 */
function cameraIsLocal(): boolean {
  const now = performance.now();
  if (viewportDrag || now - lastViewportInput < LOCAL_WINDOW) return true;
  return now - lastLocal < LOCAL_WINDOW && now > remoteCameraUntil;
}

function selectionPath(): string | null {
  const id = getState().selection;
  return id === null ? null : (getViewer()?.getObjectPath(id) ?? null);
}

/** 完整的当前画面（主机开启同步时发给所有人） */
async function fullSnapshot(): Promise<SyncSnapshot> {
  const st = getState();
  const v = getViewer();
  const path = st.model ? await shareCurrentModel().catch(() => null) : null;
  return {
    model: st.model && path ? { path, name: st.model.name } : null,
    camera: st.model ? v?.getCameraState() : undefined,
    displayMode: st.displayMode,
    explodeMode: st.explodeMode,
    explode: st.explode,
    selection: selectionPath(),
    parts: { on: st.panels.parts, stack: st.tileStack },
  };
}

// ───────────────────────── 应用别人的变化 ─────────────────────────

/** 去掉模型字段（模型已经对上了，只对齐视角等其余状态） */
function withoutModel(s: SyncSnapshot): SyncSnapshot {
  const rest = { ...s };
  delete rest.model;
  return rest;
}

function apply(patch: SyncSnapshot): void {
  const v = getViewer();
  if (!v) return;
  // 模型只跟主机走：主机换了模型，访客重新打开；加载完再对齐其余状态
  if ('model' in patch && !isHost) {
    const model = patch.model;
    if (!model) {
      if (getState().model) closeModel();
      return;
    }
    if (model.path !== currentModelSource() && model.path !== loadingModel) {
      loadingModel = model.path;
      void openUrl(model.path).finally(() => {
        loadingModel = null;
        if (active()) apply(withoutModel(remote));
      });
      return;
    }
    if (loadingModel) return;
  }
  if (!getState().model) return;

  applying++;
  try {
    const st = getState();
    if (patch.parts) {
      if (patch.parts.stack !== st.tileStack) setTileStack(patch.parts.stack);
      if (patch.parts.on !== st.panels.parts) void setPartsMode(patch.parts.on);
    }
    if (patch.camera) {
      remoteCameraUntil = performance.now() + REMOTE_QUIET;
      v.setCameraState(patch.camera, true);
      if (patch.camera.projection !== st.projection) setState({ projection: patch.camera.projection });
    }
    if (patch.displayMode && patch.displayMode !== st.displayMode) setDisplayMode(patch.displayMode);
    if (patch.explodeMode && patch.explodeMode !== st.explodeMode) setExplodeMode(patch.explodeMode);
    if (patch.explode !== undefined && Math.abs(patch.explode - st.explode) > 1e-3) setExplode(patch.explode, true);
    if ('selection' in patch) {
      const id = patch.selection ? v.findObjectByPath(patch.selection) : null;
      if (id !== st.selection) select(id);
    }
  } finally {
    applying--;
  }
}

function onSyncMessage(message: ShareSyncMessage): void {
  if (message.from === pageId) return;
  const patch = message.patch as SyncSnapshot;
  remote = { ...remote, ...patch };
  if (active()) apply(patch);
}

function onSyncState(state: ShareSyncState): void {
  const was = getState().sync;
  remote = state.snapshot as SyncSnapshot;
  setState({ sync: state.enabled });
  if (state.enabled && !was && !isHost) toast('info', 'sync.started');
  if (!state.enabled && was && !isHost) toast('info', 'sync.stopped');
  // 主机自己就是状态的来源，不用对齐
  if (state.enabled && !isHost && getState().syncFollow) apply(remote);
}

// ───────────────────────── 对外接口 ─────────────────────────

/** 主机：开关画面同步 */
export async function setSyncEnabled(on: boolean): Promise<void> {
  try {
    await getShare().setSync(on, on ? ((await fullSnapshot()) as Record<string, unknown>) : {});
    setState({ sync: on, syncFollow: true });
  } catch (err) {
    toast('error', 'sync.failed', { detail: err instanceof Error ? err.message : String(err) });
  }
}

/** 访客：暂停 / 恢复跟随（暂停时自己随便看，也不影响别人） */
export function setSyncFollow(follow: boolean): void {
  setState({ syncFollow: follow });
  if (follow && getState().sync) apply(remote);
}

export function isShareHost(): boolean {
  return isHost;
}

// ───────────────────────── 访问密码 ─────────────────────────

let resolveAccess: () => void = () => {};
const accessReady = new Promise<void>((resolve) => {
  resolveAccess = resolve;
});
let recheck: (() => Promise<void>) | null = null;

/** 页面能看共享内容了（不需要密码、已经输对密码，或者不是共享页面）时完成 */
export function whenShareAccessible(): Promise<void> {
  return accessReady;
}

/** 访客：提交 6 位访问密码；对了就连上共享，打开链接里的模型 */
export async function submitAccessCode(code: string): Promise<ShareAuthResult> {
  const result = await getShare().submitCode(code);
  if (result.ok) await recheck?.();
  return result;
}

// ───────────────────────── 头像激活（有人在操作） ─────────────────────────

/** 最多每隔这么久发一次「我在操作」 */
const ACTIVITY_THROTTLE = 1200;
let lastActivity = 0;
let connected = false;

function noteActivity(): void {
  const st = getState();
  // 只有自己在线时不用发
  if (!connected || st.shareAuth !== 'ok' || st.presence.length < 2) return;
  const now = performance.now();
  if (now - lastActivity < ACTIVITY_THROTTLE) return;
  lastActivity = now;
  void getShare().sendActivity(getSelf().id);
}

function onActivity(id: string): void {
  if (id === getSelf().id) return;
  setState((s) => ({ presenceActive: { ...s.presenceActive, [id]: Date.now() } }));
}

/** 连接共享服务（在线列表 + 画面同步），返回断开的函数 */
export function startShare(): () => void {
  let disconnect: (() => void) | null = null;
  let cancelled = false;

  const connect = () => {
    disconnect?.();
    connected = true;
    disconnect = getShare().connect(getSelf(), {
      presence: (list) => setState({ presence: list }),
      sync: onSyncMessage,
      syncState: onSyncState,
      activity: onActivity,
      // 服务端断开了这条连接（例如主机刚打开访问密码）：重新检查要不要输入密码
      closed: () => {
        connected = false;
        disconnect = null;
        setState({ presence: [] });
        void check();
      },
    });
    reportModel(getState().model?.name ?? null);
  };

  const check = async () => {
    const info = await getShare().info();
    if (cancelled) return;
    if (!info) {
      setState({ shareAuth: 'ok' });
      resolveAccess();
      return;
    }
    isHost = info.isHost;
    if (!isHost && info.access?.required && !info.access.ok) {
      setState({ shareAuth: 'required' });
      return;
    }
    setState({ shareAuth: 'ok', sync: info.sync });
    resolveAccess();
    if (!connected) connect();
  };
  recheck = check;
  void check();

  // 本地操作：只在视口里的拖动 / 滚轮才算在动相机
  const inViewport = (e: Event) => e.target instanceof Element && !!e.target.closest('.viewport, .quad-view');
  const onPointerDown = (e: PointerEvent) => {
    lastLocal = performance.now();
    if (inViewport(e)) viewportDrag = true;
    noteActivity();
  };
  // 鼠标在视口里移动也算在操作（指着某个地方给对方看）
  const onPointerMove = (e: PointerEvent) => {
    if (inViewport(e)) noteActivity();
  };
  const onPointerUp = () => {
    if (viewportDrag) lastViewportInput = performance.now();
    viewportDrag = false;
  };
  const onWheel = (e: WheelEvent) => {
    lastLocal = performance.now();
    if (inViewport(e)) lastViewportInput = lastLocal;
    noteActivity();
  };
  const onKey = () => {
    lastLocal = performance.now();
    noteActivity();
  };
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerUp, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  window.addEventListener('keydown', onKey, true);

  const offCamera = getViewer()?.events.on('camera', () => {
    if (active() && !applying && cameraIsLocal()) sendCamera();
  });

  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.model !== prev.model) {
      reportModel(s.model?.name ?? null);
      // 访客自己（通过链接）打开了模型：加载完按同步状态对齐视角
      if (s.model && !isHost && active() && !loadingModel) apply(withoutModel(remote));
      // 主机换了模型：把新模型交给共享服务，通知大家重新打开
      if (isHost && active()) {
        if (!s.model) send({ model: null });
        else
          void shareCurrentModel().then((path) => {
            const m = getState().model;
            if (path && m) send({ model: { path, name: m.name } });
          });
      }
    }
    if (!active() || applying) return;
    const patch: SyncSnapshot = {};
    if (s.displayMode !== prev.displayMode) patch.displayMode = s.displayMode;
    if (s.explodeMode !== prev.explodeMode) patch.explodeMode = s.explodeMode;
    if (s.selection !== prev.selection && s.model === prev.model) patch.selection = selectionPath();
    if (s.panels.parts !== prev.panels.parts || s.tileStack !== prev.tileStack) patch.parts = { on: s.panels.parts, stack: s.tileStack };
    if (Object.keys(patch).length) send(patch);
    if (s.explode !== prev.explode && performance.now() - lastLocal < LOCAL_WINDOW) sendExplode();
  });

  return () => {
    cancelled = true;
    connected = false;
    recheck = null;
    disconnect?.();
    offCamera?.();
    unsubscribe();
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerUp, true);
    window.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('keydown', onKey, true);
  };
}
