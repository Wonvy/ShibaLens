import type { DocLayout, ModelDoc } from './doc';

/** 收集可转移的 ArrayBuffer（去重，否则 postMessage 会报错） */
export function transferables(doc: ModelDoc): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  const add = (a?: ArrayBufferView) => {
    if (a && a.buffer instanceof ArrayBuffer) set.add(a.buffer);
  };
  const collect = (d: Pick<DocLayout, 'meshes' | 'lines' | 'points' | 'textures'>) => {
    for (const m of d.meshes) {
      add(m.positions);
      add(m.normals);
      add(m.uvs);
      add(m.colors);
      add(m.indices);
      add(m.tangentEdges);
      add(m.sharpEdges);
    }
    for (const l of d.lines ?? []) {
      add(l.positions);
      add(l.colors);
    }
    for (const p of d.points ?? []) {
      add(p.positions);
      add(p.colors);
    }
    for (const t of d.textures) add(t.data);
  };
  collect(doc);
  for (const layout of doc.layouts ?? []) collect(layout);
  return [...set];
}
