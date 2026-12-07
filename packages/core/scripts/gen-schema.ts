import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ReportSchema } from "../src/report/schema";

const out = path.resolve(import.meta.dirname, "../../../docs/report.schema.json");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(z.toJSONSchema(ReportSchema), null, 2) + "\n");
console.log(`wrote ${out}`);
