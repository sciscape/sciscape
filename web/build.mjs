import { build } from "esbuild";
await build({
  entryPoints: ["src/reader.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: "public/reader.js",
  minify: true,
});
