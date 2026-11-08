import { writeFile } from "node:fs/promises";
import { build } from "esbuild";
await build({
  entryPoints: ["supabase/functions/api/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "es2022",
  outfile: "supabase/functions/api/bundle.js",
  external: ["npm:postgres@3.4.7", "node:*"],
  sourcemap: false,
});

await writeFile("supabase/functions/api/index.ts", 'import \"./bundle.js\";\n');
