// The module Jering.Javascript.NodeJS invokes. Jering loads it with require() and keeps it cached
// in its Node process, so the compiled Tailwind design is reused across calls (one per config).

const { readFile } = require('node:fs/promises');
const { dirname, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const dist = pathToFileURL(resolve(__dirname, '../../../dist/index.mjs')).href;
const instances = new Map();
let mjml2html;

async function instance(configPath) {
  const key = configPath ?? '';
  if (!instances.has(key)) {
    instances.set(
      key,
      (async () => {
        const { createMjmlTailwind } = await import(dist);
        // `base` resolves from the config file's folder, as the CLI does.
        const dir = configPath && dirname(resolve(configPath));
        const options = configPath ? JSON.parse(await readFile(configPath, 'utf8')) : {};
        if (configPath) Object.assign(options, { base: options.base ? resolve(dir, options.base) : dir });
        return createMjmlTailwind(options);
      })(),
    );
    // A failed start isn't kept: the next call with this config tries again.
    instances.get(key).catch(() => instances.delete(key));
  }
  return instances.get(key);
}

module.exports = {
  transform: async (source, configPath, html) => {
    const { formatDiagnostic } = await import(dist);
    const tw = await instance(configPath);
    const result = await tw.transform(source, { filename: '<stdin>' });
    const failed = result.diagnostics.some((d) => d.severity === 'error');
    const response = { mjml: result.mjml, diagnostics: result.diagnostics.map(formatDiagnostic), failed };
    if (html && !failed) {
      mjml2html ??= (await import('mjml')).default;
      response.html = (await mjml2html(result.mjml, { validationLevel: 'strict' })).html;
    }
    return response;
  },
};
