// @ts-self-types="./magick-module.d.ts"
// ImageMagick's WebAssembly, compiled and not yet instantiated. In JavaScript because TypeScript does not parse source
// phase imports, and with the whole specifier because the publisher may not rewrite it in one. Same version as
// deno.json. It needs no file read, so it works the same from JSR, from node_modules and in a compiled binary.
// deno-lint-ignore no-import-prefix
import source wasm from "npm:@imagemagick/magick-wasm@0.0.47/magick.wasm";

export default wasm;
