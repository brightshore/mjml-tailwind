// Glue for embedded engines (ClearScript V8): loaded after dist/portable.iife.js and the
// lightningcss-wasm IIFE (and, for rendering, atob.js, cheerio-slim and mjml-browser). The host
// calls __mtw.init once per engine and __mtw.run per template, passing and getting strings only.

globalThis.__mtw = {
  tw: undefined,
  async init(configJson, wasmBytes) {
    await lightningcss.default(Promise.resolve(wasmBytes));
    const options = configJson ? JSON.parse(configJson) : {};
    this.tw = await MjmlTailwind.createMjmlTailwind({
      ...options,
      lightningcss: { transform: lightningcss.transform },
    });
  },
  async run(source, html) {
    const result = await this.tw.transform(source, { filename: '<stdin>' });
    const failed = result.diagnostics.some((d) => d.severity === 'error');
    const response = {
      mjml: result.mjml,
      diagnostics: result.diagnostics.map(MjmlTailwind.formatDiagnostic),
      failed,
    };
    if (html && !failed) response.html = (await mjml(result.mjml, { validationLevel: 'strict' })).html;
    return JSON.stringify(response);
  },
};
