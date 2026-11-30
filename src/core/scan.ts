// A byte-preserving tokenizer for MJML templates. It reports start tags with the spans of their
// attributes, so the rewrite can splice attributes and leave every other byte alone: text,
// comments, CDATA and template markers ({{ }}, {{#each}}) are never touched or reinterpreted.

export interface AttrToken {
  name: string;
  /** Span of the whole attribute, `name="value"`. */
  start: number;
  end: number;
  /** Span of the value inside its quotes (empty span for a bare attribute). */
  valueStart: number;
  valueEnd: number;
  value: string;
}

export interface TagToken {
  kind: 'mj' | 'html';
  name: string;
  start: number;
  /** Offset just past `>`. */
  end: number;
  /** Where new attributes go: before `/>` or `>`, after the last attribute or marker. */
  insertAt: number;
  attrs: AttrToken[];
  selfClosing: boolean;
  /** For html tags: the mj-* component whose content holds them. */
  component?: string;
  /** Inside <mj-attributes> (defaults, not rendered elements). */
  inAttributes: boolean;
  inHead: boolean;
}

export interface ScanResult {
  tags: TagToken[];
  root?: TagToken;
  head?: TagToken;
  /** Offset of `</mj-head>`, when there is a head. */
  headClose?: number;
}

/** Ending-tag components whose content is CSS or plain text, never scanned for HTML. */
const OPAQUE_CONTENT = new Set(['mj-style', 'mj-title', 'mj-preview', 'mj-breakpoint', 'mj-font']);
const RAW_HTML = new Set(['style', 'script']);

export function scanMjml(source: string, isEndingTag: (name: string) => boolean): ScanResult {
  const result: ScanResult = { tags: [] };
  const stack: string[] = [];
  let i = 0;

  const skipComment = (at: number): number | null => {
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4);
      return end < 0 ? source.length : end + 3;
    }
    if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at + 9);
      return end < 0 ? source.length : end + 3;
    }
    return null;
  };

  const skipMarker = (at: number): number | null => {
    if (!source.startsWith('{{', at)) return null;
    const end = source.indexOf('}}', at + 2);
    if (end < 0) return source.length;
    let close = end + 2;
    while (source[close] === '}') close++;
    return close;
  };

  /** Scans HTML inside an ending tag until `</closeName`, recording start tags. */
  const scanContent = (component: string, from: number, html: boolean): number => {
    // Only the complete closing tag ends the content: `</mj-text-note>` doesn't close mj-text.
    const closeRe = new RegExp(`</${escapeRegExp(component)}\\s*>`, 'iy');
    let j = from;
    while (j < source.length) {
      if (source[j] === '<') {
        closeRe.lastIndex = j;
        const closing = closeRe.exec(source);
        if (closing) return j + closing[0].length;
        const skipped = skipComment(j);
        if (skipped !== null) {
          j = skipped;
          continue;
        }
        if (html && /[a-zA-Z]/.test(source[j + 1] ?? '')) {
          const tag = readTag(j, 'html');
          if (tag) {
            tag.component = component;
            if (tag.attrs.some((a) => a.name.toLowerCase() === 'class')) result.tags.push(tag);
            j = tag.end;
            if (!tag.selfClosing && RAW_HTML.has(tag.name.toLowerCase())) {
              // Raw text runs to the complete closing tag, matched in the original source.
              const end = new RegExp(`</${escapeRegExp(tag.name)}[\\s/>]`, 'ig');
              end.lastIndex = j;
              const close = end.exec(source);
              j = close ? close.index : source.length;
            }
            continue;
          }
        }
      } else if (source[j] === '{') {
        const skipped = skipMarker(j);
        if (skipped !== null) {
          j = skipped;
          continue;
        }
      }
      j++;
    }
    return source.length;
  };

  const readTag = (at: number, kind: 'mj' | 'html'): TagToken | null => {
    const m = /^<([a-zA-Z][\w:.-]*)/.exec(source.slice(at, at + 200));
    if (!m) return null;
    const name = m[1] as string;
    let j = at + m[0].length;
    const attrs: AttrToken[] = [];
    let insertAt = j;
    while (j < source.length) {
      while (j < source.length && /\s/.test(source[j] as string)) j++;
      if (source[j] === '>') {
        return finish(j, false);
      }
      if (source.startsWith('/>', j)) {
        return finish(j, true);
      }
      const marker = skipMarker(j);
      if (marker !== null) {
        j = marker;
        insertAt = j;
        continue;
      }
      const start = j;
      while (j < source.length && !/[\s=>]/.test(source[j] as string) && !source.startsWith('/>', j)) {
        const inner = skipMarker(j);
        j = inner ?? j + 1;
      }
      const attrName = source.slice(start, j);
      let k = j;
      while (k < source.length && /\s/.test(source[k] as string)) k++;
      let valueStart = j;
      let valueEnd = j;
      if (source[k] === '=') {
        k++;
        while (k < source.length && /\s/.test(source[k] as string)) k++;
        const q = source[k];
        if (q === '"' || q === "'") {
          // A marker inside the value may hold quotes of its own: `href="{{ link "x" }}"`.
          let close = k + 1;
          while (close < source.length && source[close] !== q) close = skipMarker(close) ?? close + 1;
          valueStart = k + 1;
          valueEnd = Math.min(close, source.length);
          j = valueEnd + 1;
        } else {
          valueStart = k;
          while (k < source.length && !/[\s>]/.test(source[k] as string)) {
            const inner = skipMarker(k);
            k = inner ?? k + 1;
          }
          valueEnd = k;
          j = k;
        }
      }
      if (!attrName) {
        j++;
        continue;
      }
      attrs.push({
        name: attrName,
        start,
        end: j,
        valueStart,
        valueEnd,
        value: source.slice(valueStart, valueEnd),
      });
      insertAt = j;
    }
    return finish(source.length, false);

    function finish(close: number, selfClosing: boolean): TagToken {
      return {
        kind,
        name,
        start: at,
        end: selfClosing ? close + 2 : Math.min(close + 1, source.length),
        insertAt,
        attrs,
        selfClosing,
        inAttributes: stack.includes('mj-attributes'),
        inHead: stack.includes('mj-head'),
      };
    }
  };

  while (i < source.length) {
    const ch = source[i];
    if (ch === '{') {
      const skipped = skipMarker(i);
      if (skipped !== null) {
        i = skipped;
        continue;
      }
    }
    if (ch !== '<') {
      i++;
      continue;
    }
    const skipped = skipComment(i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (source[i + 1] === '/') {
      const m = /^<\/([a-zA-Z][\w:.-]*)\s*>/.exec(source.slice(i, i + 200));
      if (m) {
        const name = (m[1] as string).toLowerCase();
        if (name === 'mj-head') result.headClose = i;
        const at = stack.lastIndexOf(name);
        if (at >= 0) stack.length = at;
        i += m[0].length;
        continue;
      }
      i++;
      continue;
    }
    const tag = readTag(i, 'mj');
    if (!tag) {
      i++;
      continue;
    }
    const name = tag.name.toLowerCase();
    i = tag.end;
    if (name === 'mjml') {
      result.root = tag;
      if (!tag.selfClosing) stack.push(name);
      continue;
    }
    if (!name.startsWith('mj-')) continue;
    result.tags.push(tag);
    if (name === 'mj-head') result.head = tag;
    if (tag.selfClosing) continue;
    if (isEndingTag(name) || OPAQUE_CONTENT.has(name)) {
      i = scanContent(name, i, !OPAQUE_CONTENT.has(name) && !tag.inAttributes);
    } else {
      stack.push(name);
    }
  }
  return result;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 1-based line and column of each offset, by binary search over line starts. */
export function lineLocator(source: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - (starts[lo] as number) + 1 };
  };
}
