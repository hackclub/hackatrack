// Minifies tracker/t.js into tracker/t.min.js, which is what the service serves at /t.js.
import { readFile, writeFile } from "node:fs/promises";
import { transform } from "esbuild";

const dir = new URL("../tracker/", import.meta.url);

export async function minifyTracker() {
  const source = await readFile(new URL("t.js", dir), "utf8");
  const { code } = await transform(source, { minify: true, target: "es2017" });
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const code = await minifyTracker();
  await writeFile(new URL("t.min.js", dir), code);
  console.log(`tracker/t.min.js: ${Buffer.byteLength(code)} bytes`);
}
