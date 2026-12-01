// The sidecar as one self-contained binary: `bun build --compile sidecar-bun.mjs`. Bun can't embed
// lightningcss's native addon when it is loaded the package's way, through a computed require, so
// this uses the portable build with lightningcss-wasm, whose wasm file is embedded in the binary.
// sidecar-bun-native.mjs embeds the native addon instead, by importing it from a literal path.
// Usage: mjml-tailwind-sidecar [config.json]

import { readFileSync } from 'node:fs';
import { createMjmlTailwind, formatDiagnostic } from '../../../dist/portable.js';
import init, { transform } from '../../../node_modules/lightningcss-wasm/index.mjs';
import wasmPath from '../../../node_modules/lightningcss-wasm/lightningcss_node.wasm' with { type: 'file' };
import { loadOptions, serve } from './sidecar-protocol.mjs';

await init(Promise.resolve(readFileSync(wasmPath)));
const tw = await createMjmlTailwind({ ...(await loadOptions(process.argv[2])), lightningcss: { transform } });
serve(tw, formatDiagnostic, async () => (await import('mjml')).default);
