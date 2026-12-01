// atob for engines without it: cheerio's entity decoder (via mjml-browser and juice) needs it.
if (typeof globalThis.atob !== 'function') {
  globalThis.atob = (input) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const s = String(input).replace(/[\t\n\f\r =]/g, '');
    let out = '';
    let buffer = 0;
    let bits = 0;
    for (let i = 0; i < s.length; i++) {
      buffer = ((buffer << 6) | chars.indexOf(s[i])) & 0xffffff;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buffer >> bits) & 0xff);
      }
    }
    return out;
  };
}
