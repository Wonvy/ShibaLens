export { Viewer, DEFAULT_CLIP, DEFAULT_VIEWER_THEME, DEFAULT_RENDER_SETTINGS, DEFAULT_ILLUSTRATION, DEFAULT_NAVIGATION, resolveViewportBackground, type ResolvedViewportBackground } from './Viewer';
export type { ViewCube, ViewCubeColors, ViewCubeLabels } from './viewcube';
export { optimizeLineArt } from './lineart';
export type { LineArt, LineArtOptimizeOptions, LineArtPath, LineArtView, LineKind } from './lineart';
export { resolveIllustrationPreviewStyle, resolveOutlinePassConfig } from './outline';
export type { IllustrationPreviewStyle, OutlinePassConfig } from './outline';
export { PRESET_MATERIALS, WOOD_PATTERNS, clearLibraryTextureCache, hasTextures, isWoodPattern } from './materials';
export { ENVIRONMENT_PRESETS } from './environments';
export { Emitter } from './emitter';
export {
  advanceAssemblyTime,
  AssemblyController,
  clampAssemblySpeed,
  collectAssemblyPartsMeta,
  computeAssemblyDuration,
  computeAssemblyFrame,
  DEFAULT_ASSEMBLY_CONFIG,
  IDLE_ASSEMBLY_STATE,
  MAX_ASSEMBLY_SPEED,
  MIN_ASSEMBLY_SPEED,
} from './assembly';
export type { ComputedAssemblyFrame } from './assembly';
export {
  clampModelAnimSpeed,
  IDLE_MODEL_ANIMATION_STATE,
  MAX_MODEL_ANIM_SPEED,
  MIN_MODEL_ANIM_SPEED,
  ModelAnimationController,
} from './clipAnimation';
export { build3mfArchive, buildObjAndMtl, exportObject3D, type Export3dResult } from './exporters';
export { normalizeModel, isPart, isInternal, isPointsObject, optimizeGeometryForExport } from './model';
export { createSharpEdgesGeometry, SLIVER_AREA_RATIO } from './edges';
export { circleFrom3 } from './measure';
export {
  DEFAULT_DIMENSION_AUTO,
  DEFAULT_DIMENSION_STYLE,
  DIMENSION_PRESETS,
  DIM_FONT_FAMILY,
  buildLinearDimension2D,
  buildRadialDimension2D,
  computeAutoBoxDimensions,
  drawDimensionsToCanvas,
  estimateTextMetrics,
  renderDimensionsToSvg,
  resolveDimensionColors,
  terminatorGeometry,
  uprightTextAngle,
} from './dimensions';
export type { DimensionColorContext } from './dimensions';
export {
  CalloutController,
  DEFAULT_CALLOUT_STYLE,
  computeCalloutTextLayout,
  computePartTopLocalAnchor,
  drawCalloutsToCanvas,
  estimateCalloutLineWidth,
  renderCalloutsToSvg,
  resolveCalloutPalette,
  resolvePartDefaultLayerName,
  resolvePartObjectName,
  splitCalloutLines,
} from './callouts';
export type { CalloutTextLayout } from './callouts';
export { MoveGizmoController, segmentIntersectsRect, selectPartsInScreenRect } from './gizmo';
export type { GizmoDragSession, GizmoHandle } from './gizmo';
export { groupCode } from './parts';
export {
  SHIBALENS_CAD_MAGIC,
  extractPartContours2D,
  layoutCadParts2D,
  parseShibaLensCadPayload,
  serializeShibaLensCadPayload,
} from './part2d';
export type { CadCircle2D, CadContour2D, CadContourKind, CadPart2D, ShibaLensCadPayload } from './part2d';
export type { ProjectedTileAnchor } from './tile';
export type * from './types';
