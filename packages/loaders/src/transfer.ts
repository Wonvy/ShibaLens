import type { ModelDoc } from './doc';

/** 收集可转移的 ArrayBuffer（去重，否则 postMessage 会报错） */
export function transferables(doc: ModelDoc): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  const add = (a?: ArrayBufferView) => {
    if (a && a.buffer instanceof ArrayBuffer) set.add(a.buffer);
  };
  for (const m of doc.meshes) {
    add(m.positions);
    add(m.normals);
    add(m.uvs);
    add(m.colors);
    add(m.indices);
    add(m.tangentEdges);
    add(m.sharpEdges);
  }
  for (const l of doc.lines ?? []) {
    add(l.positions);
    add(l.colors);
  }
  for (const t of doc.textures) add(t.data);
  return [...set];
}
