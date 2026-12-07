import { Project, ts } from "ts-morph";
import type { SourceSnapshot } from "@bumpscope/core";

const ASSET = /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|json|md|mdx|html|txt|wasm)(?:\?.*)?$/i;

export interface LoadedProject {
  project: Project;
  options: ts.CompilerOptions;
  /** Resolve a module specifier from a file to an internal file key (path without leading "/"), if any. */
  resolve(spec: string, fromFile: string): string | undefined;
  isAsset(spec: string): boolean;
}

export function loadProject(snapshot: SourceSnapshot): LoadedProject {
  let options: ts.CompilerOptions = {};
  if (snapshot.tsconfig) {
    const parsed = ts.parseConfigFileTextToJson("tsconfig.json", snapshot.tsconfig);
    options = ts.convertCompilerOptionsFromJson((parsed.config as { compilerOptions?: object } | undefined)?.compilerOptions ?? {}, "/").options;
  }
  options = { allowJs: true, jsx: ts.JsxEmit.Preserve, ...options, moduleResolution: options.moduleResolution ?? ts.ModuleResolutionKind.Bundler, module: options.module ?? ts.ModuleKind.ESNext, noEmit: true, types: [] };

  const project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true, compilerOptions: options });
  for (const [file, text] of snapshot.files) {
    if (/\.(?:vue|svelte)$/.test(file)) continue;
    project.createSourceFile(`/${file}`, text, { overwrite: true });
  }
  const host = project.getModuleResolutionHost();
  const cache = new Map<string, string | undefined>();
  return {
    project,
    options,
    isAsset: (spec) => ASSET.test(spec),
    resolve(spec, fromFile) {
      const key = `${fromFile}\0${spec}`;
      if (cache.has(key)) return cache.get(key);
      const r = ts.resolveModuleName(spec, `/${fromFile}`, options, host).resolvedModule?.resolvedFileName;
      const out = r && !r.includes("/node_modules/") && snapshot.files.has(r.slice(1)) ? r.slice(1) : undefined;
      cache.set(key, out);
      return out;
    },
  };
}
