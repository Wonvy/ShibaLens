import type { CadTool } from './types';

export type CadActionId =
  | 'fitAll'
  | 'delete'
  | 'explode'
  | 'join'
  | 'group'
  | 'ungroup'
  | 'save'
  | 'overkill'
  | 'nest';

export interface CadCommandDef {
  alias: string;
  aliases: string[];
  labelZh: string;
  labelEn: string;
  tool?: CadTool;
  action?: CadActionId;
}

export const CAD_COMMANDS: CadCommandDef[] = [
  { alias: 'L', aliases: ['L', 'LINE'], labelZh: '直线', labelEn: 'Line', tool: 'line' },
  { alias: 'PL', aliases: ['PL', 'PLINE', 'POLYLINE'], labelZh: '多段线', labelEn: 'Polyline', tool: 'polyline' },
  { alias: 'REC', aliases: ['REC', 'RECT', 'RECTANGLE'], labelZh: '矩形', labelEn: 'Rectangle', tool: 'rect' },
  { alias: 'POL', aliases: ['POL', 'POLYGON'], labelZh: '正多边形', labelEn: 'Polygon', tool: 'polygon' },
  { alias: 'C', aliases: ['C', 'CIRCLE'], labelZh: '圆', labelEn: 'Circle', tool: 'circle' },
  { alias: 'A', aliases: ['A', 'ARC'], labelZh: '三点圆弧', labelEn: 'Arc', tool: 'arc' },
  { alias: 'SLOT', aliases: ['SLOT'], labelZh: '腰型槽', labelEn: 'Slot', tool: 'slot' },
  { alias: 'PEN', aliases: ['PEN', 'SPL', 'BEZIER'], labelZh: '钢笔曲线', labelEn: 'Pen Tool', tool: 'pen' },
  { alias: 'NODE', aliases: ['NODE', 'PE', 'PEDIT'], labelZh: '顶点编辑', labelEn: 'Edit Nodes', tool: 'node' },
  { alias: 'T', aliases: ['T', 'TEXT', 'DT'], labelZh: '单行文字', labelEn: 'Text', tool: 'text' },
  { alias: 'TR', aliases: ['TR', 'TRIM'], labelZh: '修剪', labelEn: 'Trim', tool: 'trim' },
  { alias: 'EX', aliases: ['EX', 'EXTEND'], labelZh: '延伸', labelEn: 'Extend', tool: 'extend' },
  { alias: 'O', aliases: ['O', 'OFFSET'], labelZh: '等距偏移', labelEn: 'Offset', tool: 'offset' },
  { alias: 'M', aliases: ['M', 'MOVE'], labelZh: '移动', labelEn: 'Move', tool: 'move' },
  { alias: 'CO', aliases: ['CO', 'CP', 'COPY'], labelZh: '复制', labelEn: 'Copy', tool: 'copy' },
  { alias: 'RO', aliases: ['RO', 'ROTATE'], labelZh: '旋转', labelEn: 'Rotate', tool: 'rotate' },
  { alias: 'MI', aliases: ['MI', 'MIRROR'], labelZh: '镜像', labelEn: 'Mirror', tool: 'mirror' },
  { alias: 'SC', aliases: ['SC', 'SCALE'], labelZh: '缩放', labelEn: 'Scale', tool: 'scale' },
  { alias: 'F', aliases: ['F', 'FILLET'], labelZh: 'CNC 圆角', labelEn: 'CNC Fillet', tool: 'fillet' },
  { alias: 'CHA', aliases: ['CHA', 'CHAMFER'], labelZh: '倒斜角', labelEn: 'Chamfer', tool: 'chamfer' },
  { alias: 'AR', aliases: ['AR', 'ARRAY'], labelZh: '阵列', labelEn: 'Array', tool: 'array' },
  { alias: 'DI', aliases: ['DI', 'DIST'], labelZh: '两点测距', labelEn: 'Distance', tool: 'measure2d' },
  { alias: 'MA', aliases: ['MA', 'MATCHPROP'], labelZh: '格式刷(匹配图层)', labelEn: 'Match Layer', tool: 'matchProp' },
  { alias: 'V', aliases: ['V', 'SEL', 'SELECT'], labelZh: '选择', labelEn: 'Select', tool: 'select' },
  { alias: 'J', aliases: ['J', 'JOIN'], labelZh: '合并闭合', labelEn: 'Join & Close', action: 'join' },
  { alias: 'X', aliases: ['X', 'EXPLODE'], labelZh: '炸开/转圆弧', labelEn: 'Explode', action: 'explode' },
  { alias: 'E', aliases: ['E', 'ERASE', 'DEL'], labelZh: '删除', labelEn: 'Erase', action: 'delete' },
  { alias: 'G', aliases: ['G', 'GROUP'], labelZh: '编组', labelEn: 'Group', action: 'group' },
  { alias: 'UG', aliases: ['UG', 'UNGROUP'], labelZh: '取消编组', labelEn: 'Ungroup', action: 'ungroup' },
  { alias: 'ZE', aliases: ['ZE', 'Z', 'ZOOM'], labelZh: '全局缩放', labelEn: 'Zoom Extents', action: 'fitAll' },
  { alias: 'OK', aliases: ['OK', 'OVERKILL'], labelZh: '重线清理', labelEn: 'Overkill', action: 'overkill' },
  { alias: 'NEST', aliases: ['NEST', 'PLK'], labelZh: '自动排料', labelEn: 'Auto Nest', action: 'nest' },
  { alias: 'SAVE', aliases: ['SAVE', 'QSAVE'], labelZh: '保存 DXF', labelEn: 'Save DXF', action: 'save' },
];

export function resolveCommand(raw: string): CadCommandDef | null {
  const up = raw.trim().toUpperCase();
  if (!up) return null;
  for (const cmd of CAD_COMMANDS) {
    if (cmd.aliases.includes(up)) return cmd;
  }
  return null;
}

export function matchCommands(raw: string, limit = 6): CadCommandDef[] {
  const up = raw.trim().toUpperCase();
  if (!up) return [];
  const exact: CadCommandDef[] = [];
  const prefix: CadCommandDef[] = [];
  for (const cmd of CAD_COMMANDS) {
    if (cmd.aliases.includes(up)) exact.push(cmd);
    else if (cmd.aliases.some((a) => a.startsWith(up))) prefix.push(cmd);
  }
  return [...exact, ...prefix].slice(0, limit);
}
