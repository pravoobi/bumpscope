import { Project, ts } from "ts-morph";
import type { SourceSnapshot } from "@bumpscope/core";
import { loadCompiler, parseSfc, type Sfc } from "./sfc";

const ASSET = /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|json|md|html|txt)(?:\?.*)?$/i;

export interface LoadedProject {
  project: Project;
  /** Parsed single-file components by path. */
  sfcs: Map<string, Sfc>;
  /** Resolve a module specifier from a file to an internal file key (path without leading "/"), if any. `.vue` files resolve to themselves. */
  resolve(spec: string, fromFile: string): string | undefined;
  isAsset(spec: string): boolean;
  /** TypeScript source file for a repo file (the virtual script of a .vue file). */
  sourceOf(file: string): import("ts-morph").SourceFile | undefined;
}

const virtual = (file: string) => (file.endsWith(".vue") ? `${file}.ts` : file);

export async function loadProject(snapshot: SourceSnapshot): Promise<LoadedProject> {
  let options: ts.CompilerOptions = {};
  if (snapshot.tsconfig) {
    const parsed = ts.parseConfigFileTextToJson("tsconfig.json", snapshot.tsconfig);
    options = ts.convertCompilerOptionsFromJson((parsed.config as { compilerOptions?: object } | undefined)?.compilerOptions ?? {}, "/").options;
  }
  options = { allowJs: true, jsx: ts.JsxEmit.Preserve, ...options, moduleResolution: options.moduleResolution ?? ts.ModuleResolutionKind.Bundler, module: options.module ?? ts.ModuleKind.ESNext, noEmit: true, types: [] };

  const project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true, compilerOptions: options });
  const sfcs = new Map<string, Sfc>();
  const compiler = [...snapshot.files.keys()].some((f) => f.endsWith(".vue")) ? await loadCompiler() : undefined;
  for (const [file, text] of snapshot.files) {
    if (/\.svelte$/.test(file)) continue;
    if (file.endsWith(".vue")) {
      const sfc = parseSfc(compiler!, file, text);
      sfcs.set(file, sfc);
      project.createSourceFile(`/${virtual(file)}`, sfc.script, { overwrite: true });
    } else project.createSourceFile(`/${file}`, text, { overwrite: true });
  }
  const host = project.getModuleResolutionHost();
  const cache = new Map<string, string | undefined>();
  const tryResolve = (spec: string, fromFile: string): string | undefined => {
    const r = ts.resolveModuleName(spec, `/${virtual(fromFile)}`, options, host).resolvedModule?.resolvedFileName;
    if (!r || r.includes("/node_modules/")) return undefined;
    const file = r.slice(1).replace(/\.vue\.ts$/, ".vue");
    return snapshot.files.has(file) ? file : undefined;
  };
  return {
    project,
    sfcs,
    isAsset: (spec) => ASSET.test(spec),
    sourceOf: (file) => project.getSourceFile(`/${virtual(file)}`),
    resolve(spec, fromFile) {
      const key = `${fromFile}\0${spec}`;
      if (cache.has(key)) return cache.get(key);
      // `@/x` and `~/x` conventionally mean `src/x` (Vite/Vue CLI) when tsconfig has no matching `paths`.
      const out = tryResolve(spec, fromFile) ?? (/^[@~]\//.test(spec) ? tryResolve(`/src/${spec.slice(2)}`, fromFile) : undefined);
      cache.set(key, out);
      return out;
    },
  };
}
