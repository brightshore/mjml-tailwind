// Long-lived Node sidecar: compiles the Tailwind design once, then answers requests over
// stdin/stdout (protocol in sidecar-protocol.mjs). Uses the Node entry, with native lightningcss.
// Usage: node sidecar.mjs [config.json]

import { createMjmlTailwind, formatDiagnostic } from '../../../dist/index.mjs';
import { loadOptions, serve } from './sidecar-protocol.mjs';

const tw = await createMjmlTailwind(await loadOptions(process.argv[2]));
serve(tw, formatDiagnostic, async () => (await import('mjml')).default);
