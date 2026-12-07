import { Node } from "ts-morph";
import { packageOfSpecifier, type FrameworkAdapter, type SourceAnalysis } from "@bumpscope/core";
import { loadProject } from "./project";
import { reactComponents } from "./props";
import { annotationRoutes, dedupeRoutes, extractRoutes } from "./routes";
import { findUsagesInFile } from "./usage";

export { reactComponents } from "./props";

export const reactAdapter: FrameworkAdapter = {
  id: "react",
  detect: (deps) => deps.has("react") || deps.has("next"),
  components: reactComponents,

  async analyzeSource(snapshot, { packages, config }): Promise<SourceAnalysis> {
    const lp = loadProject(snapshot);
    const notes: string[] = [];
    const usages = [];
    const graph = new Map<string, string[]>();
    let unresolvedImports = 0;
    let dynamicNonLiteral = 0;

    for (const sf of lp.project.getSourceFiles()) {
      const file = sf.getFilePath().slice(1);
      const deps = new Set<string>();

      for (const lit of sf.getImportStringLiterals()) {
        const spec = lit.getLiteralText();
        const resolved = lp.resolve(spec, file);
        if (resolved) deps.add(resolved);
        else if (spec.startsWith(".") && !lp.isAsset(spec)) unresolvedImports++;
      }
      sf.forEachDescendant((n) => {
        if (Node.isCallExpression(n) && n.getExpression().getKind() === 102 && n.getArguments()[0] && !Node.isStringLiteral(n.getArguments()[0]!) && !Node.isNoSubstitutionTemplateLiteral(n.getArguments()[0]!)) dynamicNonLiteral++;
      });
      graph.set(file, [...deps].sort());

      const text = snapshot.files.get(file) ?? "";
      let mentions = false;
      for (const p of packages) if (text.includes(p)) { mentions = true; break; }
      if (mentions) usages.push(...findUsagesInFile(sf, file, packages));
    }
    if (dynamicNonLiteral) notes.push(`${dynamicNonLiteral} dynamic import() call(s) with non-literal specifiers were not followed.`);
    if (unresolvedImports) notes.push(`${unresolvedImports} relative import(s) could not be resolved (aliases outside tsconfig paths?).`);

    const globalFiles: string[] = [];
    let routes = annotationRoutes(snapshot.files);
    for (const rc of config.routes) {
      const res = extractRoutes(lp, rc as never, snapshot.files);
      routes.push(...res.routes);
      notes.push(...res.notes);
      globalFiles.push(...(res.globalFiles ?? []));
    }
    routes = dedupeRoutes(routes);

    return { usages, routes, graph, globalFiles, unresolvedImports, notes };
  },
};
