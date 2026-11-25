// Loaded only for legacy links, before the editor and its external resources.
const takeLegacyTraceImport = (() => {
  const basePath = new URL(document.baseURI).pathname;
  const { pathname } = window.location;
  let token = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : '';
  window.history.replaceState(window.history.state, '', basePath);

  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  function parseJavaCollection(text) {
    if (/["']|\b(?:select|from|where|insert|update|delete)\b/i.test(text)) throw new Error();
    let cursor = 0;
    const skipSpace = () => {
      while (/[ \t\r\n]/.test(text[cursor] ?? '')) cursor++;
    };
    const scan = stops => {
      const start = cursor;
      while (cursor < text.length && !stops.includes(text[cursor])) cursor++;
      return text.slice(start, cursor);
    };
    const read = (depth, key) => {
      const opening = text[cursor];
      if (opening !== '[' && opening !== '{') {
        const value = scan(',]}[{');
        if (text[cursor] === '[' || text[cursor] === '{' || (!key && !value.trim())) throw new Error();
        if (value === 'null') return null;
        if (value === 'true' || value === 'false') return value === 'true';
        const identifier = key && /(?:id|code|number|account|zip|postalcode)$/i.test(
          key.replace(/__c$/i, '').replaceAll('_', '')
        );
        if (!identifier && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) &&
            value.replace(/\D/g, '').replace(/^0+/, '').length <= 15 && Number.isFinite(Number(value))) {
          return Number(value);
        }
        return value;
      }

      if (depth >= 30) throw new Error();
      const map = opening === '{';
      const closing = map ? '}' : ']';
      const result = map ? Object.create(null) : [];
      cursor++;
      skipSpace();
      if (text[cursor] === closing) {
        cursor++;
        return result;
      }
      while (cursor < text.length) {
        if (map) {
          skipSpace();
          const name = scan('=,}').trim();
          if (!/^[A-Za-z_$][\w$]*$/.test(name) || text[cursor++] !== '=' || Object.hasOwn(result, name)) {
            throw new Error();
          }
          result[name] = read(depth + 1, name);
        } else {
          result.push(read(depth + 1));
        }
        const separator = text[cursor++];
        if (separator === closing) return result;
        if (separator !== ',') throw new Error();
        if (text[cursor] === ' ') cursor++;
      }
      throw new Error();
    };
    const result = read(0);
    if (cursor !== text.length) throw new Error();
    return result;
  }

  function capturedValue(value) {
    if (value !== null && typeof value === 'object') return { format: 'JAVA', content: JSON.stringify(value) };
    if (typeof value !== 'string') return { format: 'JSON', content: JSON.stringify(value) };
    const text = value.trim();
    if (text.startsWith('<')) return { format: 'XML', content: value };
    try {
      JSON.parse(text);
      return { format: 'JSON', content: value };
    } catch {
      if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
        try {
          return { format: 'JAVA', content: JSON.stringify(parseJavaCollection(text)) };
        } catch { /* Leave an unrecoverable trace value unchanged. */ }
      }
    }
    return { format: 'TXT', content: value };
  }

  return async () => {
    if (token === null) return null;
    const encoded = token;
    token = null;
    const invalid = 'Invalid or incomplete legacy trace link.';
    if (!/^[A-Za-z0-9_-]{32,}$/.test(encoded)) return { error: invalid };

    let inflater;
    try {
      inflater = new DecompressionStream('deflate-raw');
    } catch {
      return { error: 'This browser cannot open legacy trace links. Use Trace Bridge or a newer browser.' };
    }

    let reader;
    try {
      const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
      reader = new Blob([bytes]).stream().pipeThrough(inflater).getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let size = 0;
      let json = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 5_000_000) return { error: 'The legacy trace import exceeds the 5 MB limit.' };
        json += decoder.decode(value, { stream: true });
      }
      const { input, script } = JSON.parse(json + decoder.decode());
      if (!isRecord(input) || !Object.hasOwn(input, 'body') || !isRecord(input.headers) ||
          !isRecord(input.properties) || !isRecord(script) || typeof script.code !== 'string' ||
          typeof script.function !== 'string') return { error: invalid };

      const entries = values => Object.entries(values).map(([name, value]) => ({ name, ...capturedValue(value) }));
      return {
        context: {
          transformationType: 'groovy',
          script: script.code,
          payload: capturedValue(input.body),
          headers: entries(input.headers),
          exchangeProperties: entries(input.properties),
        },
        functionName: script.function,
      };
    } catch {
      return { error: invalid };
    } finally {
      if (reader) await reader.cancel().catch(() => {});
    }
  };
})();
