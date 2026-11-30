import type { LengthUnit, MeasureFormatter, PartGroup } from '@shibalens/core';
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
