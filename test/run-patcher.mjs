// Runs the browser patcher from the command line, for tests:
//   node test/run-patcher.mjs <in.ipa> <Prism.dylib> <out.ipa> [--strip]
import { openAsBlob, readFileSync, writeFileSync } from "node:fs";
import "../patcher.js";

const [input, dylib, output, flag] = process.argv.slice(2);
try {
  const file = await openAsBlob(input);
  const result = await globalThis.PrismPatcher.patch(file, new Uint8Array(readFileSync(dylib)), { stripExtensions: flag === "--strip" });
  writeFileSync(output, Buffer.from(await result.blob.arrayBuffer()));
  console.log(JSON.stringify({ bundleId: result.bundleId, version: result.version, added: result.added, removed: result.removed.length }));
} catch (e) {
  console.error(e.name === "PatchError" ? "PatchError: " + e.message : e.stack);
  process.exit(e.name === "PatchError" ? 1 : 2);
}
