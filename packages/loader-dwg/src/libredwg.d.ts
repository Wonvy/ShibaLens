/**
 * @mlightcad/libredwg-web 在运行时导出了原始的 emscripten 模块工厂 createModule，
 * 但它的类型声明里没有。这里只补上我们用到的部分。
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
