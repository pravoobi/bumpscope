import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/cli.ts", "src/index.ts"],
    format: ["esm"],
    target: "node22",
    clean: true,
    // Internal workspace packages are inlined; third-party deps stay external.
    noExternal: [/^@bumpscope\//],
  },
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: { only: true, resolve: [/^@bumpscope\//] },
  },
]);
