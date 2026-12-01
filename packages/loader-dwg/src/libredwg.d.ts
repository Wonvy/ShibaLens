/**
 * @mlightcad/libredwg-web 在运行时导出了原始的 emscripten 模块工厂 createModule，
 * 以及它的 FS / dwg_write_dxf 方法。这里补齐类型供直接转换与回退路径使用。
 */
import '@mlightcad/libredwg-web';

declare module '@mlightcad/libredwg-web' {
  export interface RawLibreDwgModule {
    FS: {
      writeFile(path: string, data: Uint8Array): void;
      readFile(path: string): Uint8Array;
      unlink(path: string): void;
    };
    /** 把 DWG 转成 DXF，返回 LibreDWG 的错误位掩码（>= 128 为严重错误） */
    dwg_write_dxf(input: string, output: string): number;
  }

  export function createModule(options?: { locateFile?: (path: string, prefix: string) => string }): Promise<RawLibreDwgModule>;
}
