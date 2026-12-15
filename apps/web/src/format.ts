import type { DimensionDisplayUnit, DimensionFormatter, DimensionRole, DimensionStyle, LengthUnit, MeasureFormatter, PartGroup } from '@shibalens/core';
import type { TFunction } from './i18n';

/**
 * 数值显示：已知公制单位统一换算成毫米（面积 mm²、体积 cm³），英寸保持英寸，未知单位显示原始数值。
 */

/** 显示时 1 个模型单位乘以多少（米、厘米换成毫米） */
export function scaleOf(unit: LengthUnit): number {
  return unit === 'm' ? 1000 : unit === 'cm' ? 10 : 1;
}

/** 显示用的单位后缀：mm / in / 空（未知单位） */
export function suffixOf(unit: LengthUnit): string {
  if (unit === 'm' || unit === 'cm' || unit === 'mm') return 'mm';
  if (unit === 'inch') return 'in';
  return '';
}

function digitsFor(value: number): number {
  const v = Math.abs(value);
  return v >= 1000 ? 1 : v >= 1 ? 2 : 4;
}

export function formatNumber(value: number, lang: string, digits = digitsFor(value)): string {
  return new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(value);
}

export function formatLength(value: number, unit: LengthUnit, lang: string): string {
  const v = value * scaleOf(unit);
  const suffix = suffixOf(unit);
  return formatNumber(v, lang) + (suffix ? ` ${suffix}` : '');
}

export function formatSize(size: [number, number, number], unit: LengthUnit, lang: string): string {
  const values = size.map((v) => v * scaleOf(unit));
  const digits = digitsFor(Math.max(...values.map(Math.abs)));
  const suffix = suffixOf(unit);
  return values.map((v) => formatNumber(v, lang, digits)).join(' × ') + (suffix ? ` ${suffix}` : '');
}

export function formatArea(value: number, unit: LengthUnit, lang: string): string {
  const s = scaleOf(unit);
  const v = value * s * s;
  const suffix = suffixOf(unit);
  if (!suffix) return `${formatNumber(v, lang)} ²`;
  return `${formatNumber(v, lang)} ${suffix}²`;
}

export function formatVolume(value: number, unit: LengthUnit, lang: string): string {
  const s = scaleOf(unit);
  const v = value * s * s * s;
  const suffix = suffixOf(unit);
  if (suffix === 'mm') return `${formatNumber(v / 1000, lang)} cm³`;
  if (!suffix) return `${formatNumber(v, lang)} ³`;
  return `${formatNumber(v, lang)} ${suffix}³`;
}

export function formatAngle(deg: number, lang: string): string {
  return `${formatNumber(deg, lang, 2)}°`;
}

export function formatPoint(p: [number, number, number], unit: LengthUnit, lang: string): string {
  const s = scaleOf(unit);
  return ['X', 'Y', 'Z'].map((axis, i) => `${axis} ${formatNumber(p[i] * s, lang, 2)}`).join('  ');
}

export function measureFormatter(unit: LengthUnit, lang: string): MeasureFormatter {
  return {
    length: (v) => formatLength(v, unit, lang),
    angle: (d) => formatAngle(d, lang),
    point: (p) => formatPoint(p, unit, lang),
  };
}

const MM_PER_UNIT: Record<Exclude<LengthUnit, 'unknown'>, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  inch: 25.4,
};

const DISPLAY_SUFFIX: Record<Exclude<DimensionDisplayUnit, 'auto'>, string> = {
  mm: 'mm',
  cm: 'cm',
  m: 'm',
  inch: 'in',
};

/** 专业尺寸标注数值格式化：支持自由切换 mm/cm/m/in 与小数位数，默认自动去尾零、无千分位逗号 */
export function formatDimensionValue(raw: number, modelUnit: LengthUnit, style: Pick<DimensionStyle, 'displayUnit' | 'decimals' | 'showUnit'>, lang: string): string {
  let value = raw;
  let suffix = '';
  if (style.displayUnit === 'auto') {
    value = raw * scaleOf(modelUnit);
    suffix = suffixOf(modelUnit);
  } else {
    suffix = DISPLAY_SUFFIX[style.displayUnit];
    if (modelUnit !== 'unknown') {
      value = raw * (MM_PER_UNIT[modelUnit] / MM_PER_UNIT[style.displayUnit]);
    }
  }
  const abs = Math.abs(value);
  const autoDigits = abs >= 10 ? 1 : abs >= 1 ? 2 : 3;
  const maxDigits = style.decimals >= 0 ? style.decimals : autoDigits;
  const minDigits = style.decimals >= 0 ? style.decimals : 0;
  // 极近整数时在自动模式下直接取整，避免详情页出现 120.0 cm
  const rounded = style.decimals < 0 && Math.abs(value - Math.round(value)) < 0.049 && abs >= 10 ? Math.round(value) : value;
  const numStr = new Intl.NumberFormat(lang, {
    useGrouping: false,
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  }).format(rounded);
  return style.showUnit && suffix ? `${numStr} ${suffix}` : numStr;
}

export function dimensionFormatter(unit: LengthUnit, lang: string, t: TFunction): DimensionFormatter {
  const prefixMap: Record<DimensionRole, string> = {
    length: t('dim.prefixLength' as never),
    width: t('dim.prefixWidth' as never),
    height: t('dim.prefixHeight' as never),
  };
  return {
    value: (raw, style) => formatDimensionValue(raw, unit, style, lang),
    rolePrefix: (role) => prefixMap[role],
  };
}

/** 一种零件的显示名称 */
export function groupLabel(g: Pick<PartGroup, 'name' | 'nameKey'>, t: TFunction): string {
  return g.name || t((g.nameKey ?? 'tree.unnamedPart') as never);
}

/** 材质名：材质库的内置材质存的是 i18n key */
export function materialName(name: string, t: TFunction): string {
  if (/^[a-z]+(\.[\w-]+)+$/.test(name)) {
    const translated = t(name as never);
    if (translated !== name) return translated;
  }
  return name;
}
