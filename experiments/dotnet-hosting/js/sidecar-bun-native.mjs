// The sidecar as one self-contained binary with lightningcss's NATIVE addon embedded:
//   bun build --compile sidecar-bun-native.mjs --outfile out/mjml-tailwind-sidecar-native
// Bun embeds a .node file only when it is imported by a literal path. build.mjs writes
// out/lightningcss-native.mjs, which re-exports this machine's addon by its path. Building for
// another target means installing that target's lightningcss-<platform> package, pointing that
// module at it, and passing --target=bun-linux-x64 and so on.
// Usage: mjml-tailwind-sidecar-native [config.json]

import { createMjmlTailwind, formatDiagnostic } from '../../../dist/portable.js';
import native from './out/lightningcss-native.mjs';
import { loadOptions, serve } from './sidecar-protocol.mjs';

// As the Node entry does: the native binding takes a Buffer.
const lightningcss = {
  transform: (options) => native.transform({ ...options, code: Buffer.from(options.code) }),
};
const tw = await createMjmlTailwind({ ...(await loadOptions(process.argv[2])), lightningcss });
serve(tw, formatDiagnostic, async () => (await import('mjml')).default);
