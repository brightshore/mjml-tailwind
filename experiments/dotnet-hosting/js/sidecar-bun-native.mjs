// The sidecar as one self-contained binary with lightningcss's NATIVE addon embedded:
//   bun build --compile sidecar-bun-native.mjs --outfile out/mjml-tailwind-sidecar-native
// Bun embeds a .node file only when it is imported by a literal path, so this names this machine's
// addon (darwin-arm64). A real build would generate this import per target, after installing that
// target's lightningcss-<platform> package, and pass --target=bun-linux-x64 and so on.
// Usage: mjml-tailwind-sidecar-native [config.json]

import { createMjmlTailwind, formatDiagnostic } from '../../../dist/portable.js';
import native from '../../../node_modules/lightningcss-darwin-arm64/lightningcss.darwin-arm64.node';
import { loadOptions, serve } from './sidecar-protocol.mjs';

// As the Node entry does: the native binding takes a Buffer.
const lightningcss = {
  transform: (options) => native.transform({ ...options, code: Buffer.from(options.code) }),
};
const tw = await createMjmlTailwind({ ...(await loadOptions(process.argv[2])), lightningcss });
serve(tw, formatDiagnostic, async () => (await import('mjml')).default);
