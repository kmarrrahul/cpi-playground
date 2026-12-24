// Transformation editor and AI interaction mixin

async function decodeDeflateBase64UrlJson(encoded, {
  minLength = 8,
  maxBytes = 5_000_000,
  invalidError = 'Invalid or incomplete trace link.',
  unsupportedError = 'This browser cannot open compressed trace links. Use a newer browser or Trace Bridge.',
  limitError = 'The trace import exceeds the 5 MB limit.',
} = {}) {
  const pattern = new RegExp(`^[A-Za-z0-9_-]{${minLength},}={0,2}$`);
  if (typeof encoded !== 'string' || !pattern.test(encoded)) return { error: invalidError };

  let inflater;
  try {
    inflater = new DecompressionStream('deflate-raw');
  } catch {
    return { error: unsupportedError };
  }

  let reader;
  try {
    const normalized = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const bytes = Uint8Array.from(atob(normalized), char => char.charCodeAt(0));
    reader = new Blob([bytes]).stream().pipeThrough(inflater).getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let json = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) return { error: limitError };
      json += decoder.decode(value, { stream: true });
    }
    return { data: JSON.parse(json + decoder.decode()) };
  } catch {
    return { error: invalidError };
  } finally {
    if (reader) await reader.cancel().catch(() => {});
  }
}

function transformationMixin() {
  return {
    inputEditor: null,
    transformEditor: null,
    outputEditor: null,
    
    aiProvider: null,
    showSettings: false,
    
    isExecuting: false,
    isAiLoading: false,
    aiTaskType: 'cpi_generate_transform_from_expected',
    transformationType: 'groovy',
    transformationScripts: {
      groovy: null,
      xslt: null,
    },
    autoRunTransform: true,
    agentAutoRecover: true,
    aiPrompt: '',
    aiError: '',
    aiReasoning: '',

    showInputPane: true,
    showTransformPane: true,
    showOutputPane: true,
    showConsolePane: false,
    consoleUnread: false,
    consoleHasError: false,
    outputViewMode: 'queue',
    lastOutputDiff: null,
    showRightSidebar: false,
    showExamplesMenu: false,
    consoleLogs: '',

    showAddInputModal: false,
    newInputType: '',
    newInputIdentifier: '',
    newInputFormat: 'TXT',

    inputs: [
      { id: 'payload', role: 'payload', format: 'JSON', content: '{\n  "message": "Hello World"\n}' }
    ],
    groovyInputs: null,
    xsltInputs: [
      {
        id: 'payload',
        role: 'payload',
        format: 'XML',
        content: '<root>\n  <message>Hello World</message>\n</root>',
      },
    ],
    activeInputId: 'payload',
    activeInputIds: { groovy: 'payload', xslt: 'payload' },
    detectedUdfs: [],
    selectedUdfName: '',
    udfArgs: [],
    selectedUdfArgName: '',
    _udfArgHistory: {},
    outputFormat: 'JSON',
    groovyOutputFormat: 'JSON',
    outputResult: { output: '', headers: {}, exchangeProperties: {} },
    activeOutputTab: 'payload',
    activeOutputEntry: { headers: '', exchangeProperties: '' },
    outputMetadataFormats: { headers: {}, exchangeProperties: {} },
    newOutputMetadataName: '',
    importNotice: '',
    importNoticeIsError: false,

    detectFormat(str) {
      if (!str) return 'JSON';
      const trimmed = str.trim();
      if (trimmed.startsWith('<')) return 'XML';
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'JSON';
      return 'TXT';
    },

    getModeForFormat(format) {
      switch(format) {
        case 'XML': return 'xml';
        case 'JSON':
        case 'JAVA': return {name: 'javascript', json: true};
        default: return 'text/plain';
      }
    },

    isUdfMode() {
      return this.transformationType === 'groovy' && this.detectedUdfs.length > 0;
    },

    activeUdf() {
      if (!this.isUdfMode()) return null;
      return this.detectedUdfs.find(u => u.name === this.selectedUdfName) ?? this.detectedUdfs[0] ?? null;
    },

    activeUdfArg() {
      return this.udfArgs.find(arg => arg.name === this.selectedUdfArgName) ?? this.udfArgs[0] ?? null;
    },

    _udfArgHistoryKey(param) {
      return `${param.name}:${param.type}`;
    },

    _defaultUdfArg(param) {
      const baseType = param.type.replace(/\[\]$/, '').split('.').pop();
      if (param.isArray) {
        if (baseType === 'String') {
          return { format: 'JSON', content: JSON.stringify([`sample-${param.name}`]) };
        }
        if (['int', 'Integer', 'long', 'Long', 'short', 'Short', 'byte', 'Byte'].includes(baseType)) {
          return { format: 'JSON', content: '[1]' };
        }
        if (['double', 'Double', 'float', 'Float', 'BigDecimal'].includes(baseType)) {
          return { format: 'JSON', content: '[1.0]' };
        }
        if (['boolean', 'Boolean'].includes(baseType)) {
          return { format: 'JSON', content: '[true]' };
        }
        return { format: 'JSON', content: '[]' };
      }
      if (['int', 'Integer', 'long', 'Long', 'short', 'Short', 'byte', 'Byte'].includes(baseType)) {
        return { format: 'JSON', content: '1' };
      }
      if (['double', 'Double', 'float', 'Float', 'BigDecimal'].includes(baseType)) {
        return { format: 'JSON', content: '1.0' };
      }
      if (['boolean', 'Boolean'].includes(baseType)) {
        return { format: 'JSON', content: 'true' };
      }
      return { format: 'TXT', content: `sample-${param.name}` };
    },

    _syncUdfArgsForActive() {
      const udf = this.activeUdf();
      const dataParams = (udf?.params ?? []).filter(p => !p.isOutput && !p.isContext);
      const history = this._udfArgHistory || (this._udfArgHistory = {});
      for (const existing of this.udfArgs) {
        history[this._udfArgHistoryKey(existing)] = { format: existing.format, content: existing.content };
      }
      const prevByName = new Map(this.udfArgs.map(arg => [arg.name, arg]));
      this.udfArgs = dataParams.map(param => {
        const key = this._udfArgHistoryKey(param);
        const saved = history[key] ?? (prevByName.get(param.name)?.type === param.type ? prevByName.get(param.name) : null);
        const seed = saved ? { format: saved.format, content: saved.content } : this._defaultUdfArg(param);
        return {
          name: param.name,
          type: param.type,
          isArray: param.isArray,
          format: seed.format,
          content: seed.content,
        };
      });
      if (!this.udfArgs.some(arg => arg.name === this.selectedUdfArgName)) {
        this.selectedUdfArgName = this.udfArgs[0]?.name ?? '';
      }
    },

    selectUdf(name) {
      if (!this.detectedUdfs.some(u => u.name === name) || name === this.selectedUdfName) return;
      this._saveInputEditor();
      this.selectedUdfName = name;
      this._syncUdfArgsForActive();
      if (this.activeInputId === 'udfArgs') {
        this._refreshInputEditor();
      }
    },

    selectUdfArg(name) {
      if (!this.udfArgs.some(arg => arg.name === name)) return;
      this._saveInputEditor();
      this.selectedUdfArgName = name;
      this._refreshInputEditor();
    },

    activeInput() {
      if (this.isUdfMode() && this.activeInputId === 'udfArgs') {
        return { id: 'udfArgs', role: 'udfArgs', params: this.udfArgs };
      }
      return this.inputs.find(input => input.id === this.activeInputId);
    },

    activeMetadataEntry(input = this.activeInput()) {
      return input?.entries?.find(entry => entry.name === input.selectedEntry) ?? input?.entries?.[0];
    },

    getInputCount(role) {
      if (role === 'udfArgs') {
        return this.udfArgs.length;
      }
      if (role === 'xsltParam') {
        return this.inputs.filter(input => input.role === role).length;
      }
      return this.inputs.find(input => input.role === role)?.entries?.length ?? 0;
    },

    getOutputMetadataCount(role) {
      return Object.keys(this.outputResult[role] ?? {}).length;
    },

    activeInputValue() {
      const input = this.activeInput();
      if (input?.role === 'udfArgs') return this.activeUdfArg();
      return input?.entries ? this.activeMetadataEntry(input) : input;
    },

    _refreshInputEditor() {
      const editor = window.cmEditors?.inputEditor;
      if (!editor) return;
      const value = this.activeInputValue();
      editor.setOption('mode', this.getModeForFormat(value?.format));
      editor.setOption('readOnly', !value);
      editor.setValue(value?.content ?? '');
    },

    _saveInputEditor() {
      const input = this.activeInput();
      const value = this.activeInputValue();
      if (!value) return;
      value.content = window.cmEditors.inputEditor.getValue();
      if (input?.role === 'udfArgs') {
        const history = this._udfArgHistory || (this._udfArgHistory = {});
        history[this._udfArgHistoryKey(value)] = { format: value.format, content: value.content };
      }
    },

    selectMetadataEntry(name) {
      this.activeInput().selectedEntry = name;
      this._refreshInputEditor();
    },

    removeMetadataEntry() {
      const entry = this.activeMetadataEntry();
      if (!entry || !confirm(`Remove "${entry.name}"?`)) return;
      const input = this.activeInput();
      input.entries = input.entries.filter(item => item.name !== entry.name);
      this.selectMetadataEntry(input.entries[0]?.name);
    },

    inputFilename() {
      const value = this.activeInputValue();
      const format = value?.format ?? 'JSON';
      return `${value?.name ?? 'input'}.${format === 'JAVA' ? 'json' : format.toLowerCase()}`;
    },

    getInputLabel(input) {
      switch (input.role) {
        case 'payload': return 'Payload';
        case 'exchangeProperties': return 'Exchange Properties';
        case 'headers': return 'Headers';
        case 'xsltParam': return input.id === 'Q{}payload' ? 'payload (param)' : input.label ?? input.id;
        default: return input.id;
      }
    },

    getAvailableInputTypes() {
      if (this.transformationType === 'xslt') {
        return [];
      }
      return [
        { id: 'exchangeProperties', role: 'exchangeProperties', label: 'Exchange Properties' },
        { id: 'headers', role: 'headers', label: 'Headers' },
      ];
    },

    getNextXsltParamName() {
      let index = 1;
      while (this.inputs.some(input => input.role === 'xsltParam' && input.id === `param${index}`)) {
        index += 1;
      }
      return `param${index}`;
    },

    _normalizeCapturedContext(message) {
      const invalid = error => ({ error });
      if (message.version !== 1) return invalid('Unsupported CPI Playground import version.');

      const context = message.context;
      if (!context || !['groovy', 'xslt'].includes(context.transformationType)) {
        return invalid('Choose Groovy or XSLT in the imported context.');
      }
      if (typeof context.script !== 'string' || typeof context.payload?.content !== 'string') {
        return invalid('The imported script and payload must be text.');
      }
      if (context.script.length > 1_000_000) return invalid('The imported script is too large.');

      const groovyFormats = ['TXT', 'JSON', 'JAVA', 'XML'];
      const payloadFormats = context.transformationType === 'xslt' ? ['XML'] : groovyFormats;
      const payloadFormat = context.payload.format === 'CSV' && context.transformationType === 'groovy'
        ? 'TXT' : context.payload.format;
      if (!payloadFormats.includes(payloadFormat)) {
        return invalid(`Unsupported ${context.transformationType.toUpperCase()} payload format.`);
      }

      let totalCharacters = context.script.length + context.payload.content.length;
      const normalizeEntries = (entries, label, formats) => {
        if (entries === undefined) return { entries: [], error: '' };
        if (!Array.isArray(entries) || entries.length > 500) {
          return { entries: [], error: `Invalid ${label} list in the imported context.` };
        }
        const names = new Set();
        const normalized = [];
        for (const entry of entries) {
          if (!entry || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 256 ||
              names.has(entry.name)) {
            return { entries: [], error: `Invalid or duplicate ${label} in the imported context.` };
          }
          const hasContent = Object.prototype.hasOwnProperty.call(entry, 'content');
          const hasValue = Object.prototype.hasOwnProperty.call(entry, 'value');
          if (hasContent === hasValue) {
            return { entries: [], error: `Invalid ${label} value in the imported context.` };
          }
          const rawValue = hasContent ? entry.content : entry.value;
          const format = entry.format === 'CSV' && formats.includes('JAVA') ? 'TXT' :
            entry.format ?? (Object.prototype.toString.call(rawValue) === '[object Map]' ? 'JAVA'
            : hasValue || typeof rawValue !== 'string' ? 'JSON' : '');
          if (!formats.includes(format)) {
            return { entries: [], error: `Invalid ${label} format in the imported context.` };
          }

          let content = rawValue;
          if (['JSON', 'JAVA'].includes(format) && (hasValue || typeof rawValue !== 'string')) {
            const activeValues = new Set();
            const toJsonValue = (value, depth = 0) => {
              if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
              if (typeof value === 'number' && Number.isFinite(value)) return value;
              if (typeof value !== 'object' || depth >= 64 || activeValues.has(value)) {
                throw new Error('Value is not JSON-compatible.');
              }
              activeValues.add(value);
              try {
                if (Array.isArray(value)) {
                  return value.map(item => toJsonValue(item, depth + 1));
                }
                if (Object.prototype.toString.call(value) === '[object Map]') {
                  const mapped = Object.create(null);
                  for (const [key, item] of value) {
                    if (typeof key !== 'string') throw new Error('Map keys must be strings.');
                    mapped[key] = toJsonValue(item, depth + 1);
                  }
                  return mapped;
                }
                const prototype = Object.getPrototypeOf(value);
                if (Object.prototype.toString.call(value) !== '[object Object]' ||
                    (prototype !== null && prototype.constructor?.name !== 'Object')) {
                  throw new Error('Value is not a plain JSON object.');
                }
                const mapped = Object.create(null);
                for (const [key, item] of Object.entries(value)) {
                  mapped[key] = toJsonValue(item, depth + 1);
                }
                return mapped;
              } finally {
                activeValues.delete(value);
              }
            };
            try {
              content = JSON.stringify(toJsonValue(rawValue));
            } catch {
              return { entries: [], error: `${label} "${entry.name}" must be a JSON value, List, or Map.` };
            }
          }
          if (typeof content !== 'string') {
            return { entries: [], error: `Invalid ${label} value in the imported context.` };
          }
          names.add(entry.name);
          totalCharacters += entry.name.length + content.length;
          normalized.push({ name: entry.name, format, content });
        }
        return { entries: normalized, error: '' };
      };

      const metadata = {};
      if (context.transformationType === 'groovy') {
        for (const role of ['headers', 'exchangeProperties']) {
          const result = normalizeEntries(context[role], role, groovyFormats);
          if (result.error) return invalid(result.error);
          metadata[role] = result.entries;
        }
      } else {
        const result = normalizeEntries(context.xsltParams, 'XSLT parameter', ['TXT', 'XML']);
        if (result.error) return invalid(result.error);
        metadata.xsltParams = result.entries;
      }
      if (totalCharacters > 5_000_000) return invalid('The imported context is too large (maximum 5 million characters).');

      return {
        context: {
          transformationType: context.transformationType,
          script: context.script,
          payload: { format: payloadFormat, content: context.payload.content },
          ...metadata,
        },
      };
    },

    importCapturedContext(context) {
      if (this.isExecuting || this.isAiLoading) {
        return 'Wait for the current operation to finish before importing trace data.';
      }

      if (context.transformationType !== this.transformationType) {
        this.setTransformationType(context.transformationType);
      }

      const payload = {
        id: 'payload',
        role: 'payload',
        format: context.payload.format,
        content: context.payload.content,
      };
      let importedInputs = this._withDetectedInputs(context.script, [payload]);

      if (context.transformationType === 'groovy') {
        for (const role of ['headers', 'exchangeProperties']) {
          const entries = context[role];
          if (!entries.length) continue;
          let input = importedInputs.find(item => item.role === role);
          if (!input) {
            const option = this.getAvailableInputTypes().find(item => item.role === role);
            input = { ...option, entries: [] };
            importedInputs.push(input);
          }
          for (const captured of entries) {
            const existing = input.entries.find(entry => entry.name === captured.name);
            if (existing) {
              Object.assign(existing, captured, { source: 'trace' });
            } else {
              input.entries.push({ ...captured, detected: false, source: 'trace' });
            }
          }
          input.selectedEntry = input.entries[0]?.name;
        }
      } else {
        for (const captured of context.xsltParams) {
          const existing = importedInputs.find(input => input.role === 'xsltParam' &&
            (input.id === captured.name || input.label === captured.name));
          if (existing) {
            Object.assign(existing, {
              format: captured.format,
              content: captured.content,
              source: 'trace',
            });
          } else {
            importedInputs.push({
              id: captured.name === 'payload' ? 'Q{}payload' : captured.name,
              label: captured.name,
              role: 'xsltParam',
              format: captured.format,
              content: captured.content,
              detected: false,
              source: 'trace',
            });
          }
        }
      }

      this.inputs = importedInputs;
      if (context.transformationType === 'groovy') {
        this.groovyInputs = importedInputs;
        this.detectedUdfs = this._detectGroovyUdfs(context.script);
        this.selectedUdfName = this.detectedUdfs[0]?.name ?? '';
        this._syncUdfArgsForActive();
      } else {
        this.xsltInputs = importedInputs;
      }
      this.activeInputId = this.isUdfMode() ? 'udfArgs' : 'payload';
      this.activeInputIds[context.transformationType] = this.activeInputId;
      this.transformationScripts[context.transformationType] = context.script;
      this.outputResult = { output: '', headers: {}, exchangeProperties: {} };
      this.consoleLogs = '';
      this.consoleUnread = false;
      this.consoleHasError = false;
      this.lastOutputDiff = null;
      this.activeOutputTab = 'payload';
      this.showInputPane = true;
      this.showTransformPane = true;
      this.showOutputPane = true;
      this.showAddInputModal = false;

      const transformEditor = window.cmEditors?.transformEditor;
      if (transformEditor) {
        transformEditor.setOption('mode', this.getTransformationMode());
        transformEditor.setValue(context.script);
      }
      this._lastDetectedScript = context.script;
      this._lastDetectedType = context.transformationType;
      this._refreshInputEditor();
      this._renderOutputTab();
      return '';
    },

    handleCapturedContextMessage(event, transferId) {
      if (event.source !== window || event.origin !== window.location.origin ||
          window.location.hash !== `#cpi-import=${transferId}`) return;
      const message = event.data;
      if (message?.channel !== 'cpi-playground' || message.transferId !== transferId) return;
      if (message.type === 'ready-request' && message.version === 1) {
        this._postCpiPlaygroundReady(transferId);
        return;
      }
      if (message.type !== 'import-context') return;

      const error = this._applyTraceImport(this._normalizeCapturedContext(message));
      if (!error) {
        window.removeEventListener('message', this._cpiPlaygroundImportListener);
        this._cpiPlaygroundImportListener = null;
        const { origin, pathname, search } = window.location;
        window.history.replaceState(window.history.state, '', origin + pathname + search);
      }
      window.postMessage({
        channel: 'cpi-playground',
        type: 'import-result',
        version: 1,
        transferId,
        ok: !error,
        error: error || undefined,
      }, window.location.origin);
    },

    _applyTraceImport(normalized, warning = '') {
      const error = normalized.error || this.importCapturedContext(normalized.context);
      this.importNoticeIsError = Boolean(error);
      this.importNotice = error || `Trace context loaded. Review the script and inputs before transforming.${warning}`;
      return error;
    },

    async _importLegacyTrace() {
      if (typeof takeLegacyTraceImport !== 'function') return;
      const legacy = await takeLegacyTraceImport();
      if (!legacy) return;
      const warning = legacy.context && legacy.functionName !== 'processData'
        ? ' This script specifies a different entry point; the runner calls processData.' : '';
      this._applyTraceImport(legacy.error ? legacy : this._normalizeCapturedContext({ version: 1, context: legacy.context }), warning);
    },

    _isWellFormedXml(value) {
      if (typeof value !== 'string') return false;
      const trimmed = value.trim();
      if (!trimmed.startsWith('<') || /<!DOCTYPE\b/i.test(value) || typeof DOMParser !== 'function') {
        return false;
      }
      try {
        const doc = new DOMParser().parseFromString(value, 'application/xml');
        if (!doc?.documentElement || doc.documentElement.localName === 'parsererror') return false;
        if (doc.getElementsByTagNameNS?.('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror')?.length) {
          return false;
        }
        return !doc.getElementsByTagName?.('parsererror')?.length;
      } catch {
        return false;
      }
    },

    _parseXsltSharePayload(data) {
      const invalid = 'Invalid or incomplete XSLT share link.';
      const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!isRecord(data) || typeof data.xml !== 'string' || typeof data.xslt !== 'string') {
        return { error: invalid };
      }

      const toPairs = (collection) => {
        if (collection === undefined) return { pairs: [], ok: true };
        if (Array.isArray(collection)) {
          const pairs = [];
          for (const item of collection) {
            if (!isRecord(item) || typeof item.name !== 'string') return { pairs: [], ok: false };
            const name = item.name.trim();
            if (name && name.length <= 256) pairs.push([name, item.value]);
          }
          return { pairs, ok: true };
        }
        if (isRecord(collection)) {
          return {
            pairs: Object.entries(collection)
              .map(([name, value]) => [name.trim(), value])
              .filter(([name]) => name && name.length <= 256),
            ok: true,
          };
        }
        return { pairs: [], ok: false };
      };

      const headerList = toPairs(data.headers);
      const propertyList = toPairs(data.properties);
      if (!headerList.ok || !propertyList.ok) return { error: invalid };

      const merged = new Map([...headerList.pairs, ...propertyList.pairs]);
      const parsed = data.xslt.trim() ? this._parseXsltParamDeclarations(data.xslt) : null;
      const declaredByName = new Map();
      const localMatches = new Map();
      if (parsed) {
        for (const [qname, info] of parsed.declarations) {
          const asAttr = info.param.getAttribute?.('as')?.trim() || '';
          const declaredFormat = /^(?:document-node|node)\s*\(/.test(asAttr) ? 'XML' : (asAttr ? 'TXT' : null);
          const entry = { qname, label: info.label, format: declaredFormat };
          declaredByName.set(info.label, entry);
          declaredByName.set(qname, entry);
          const local = qname.replace(/^Q\{[^}]*\}/, '');
          if (!localMatches.has(local)) localMatches.set(local, entry);
          else localMatches.set(local, null);
        }
        for (const [local, entry] of localMatches) {
          if (entry && !declaredByName.has(local)) declaredByName.set(local, entry);
        }
      }

      const matched = [];
      const extras = [];
      const matchedDeclaredQnames = new Set();
      for (const [name, rawValue] of merged) {
        const content = rawValue === null || rawValue === undefined ? ''
          : typeof rawValue === 'string' ? rawValue
          : typeof rawValue === 'object' ? JSON.stringify(rawValue) : String(rawValue);
        const declared = declaredByName.get(name) ?? null;
        let format;
        if (declared?.format === 'TXT') format = 'TXT';
        else format = this._isWellFormedXml(content) ? 'XML' : 'TXT';
        const entry = { name: declared?.label ?? name, format, content };
        if (declared) {
          matchedDeclaredQnames.add(declared.qname);
          matched.push(entry);
        } else {
          extras.push(entry);
        }
      }

      const unmatchedDeclaredCount = parsed
        ? [...parsed.declarations.keys()].filter(qname => !matchedDeclaredQnames.has(qname)).length
        : 0;
      const extraSlots = Math.max(0, 64 - unmatchedDeclaredCount - matched.length);
      const xsltParams = [...matched, ...extras.slice(0, extraSlots)];

      const warnings = [];
      if (!data.xslt.trim()) {
        warnings.push(' XSLT script was omitted from the share link; enter or generate a stylesheet.');
      }
      if (!data.xml.trim()) {
        warnings.push(' Message body was omitted from the share link; enter an XML payload before transforming.');
      }
      if (extras.length > extraSlots) {
        warnings.push(' Showing the first 64 XSLT parameters (matching declared <xsl:param> names first).');
      }

      return {
        context: {
          transformationType: 'xslt',
          script: data.xslt,
          payload: { format: 'XML', content: data.xml },
          xsltParams,
        },
        warning: warnings.join(''),
      };
    },

    async _importXsltShareFragment() {
      const hash = window.location?.hash || '';
      if (!hash.startsWith('#share/')) return;
      const encoded = hash.slice('#share/'.length);
      const basePath = typeof document !== 'undefined' && document?.baseURI
        ? new URL(document.baseURI).pathname
        : '/';
      const cleanUrl = /(?:^|\/)share\/?$/.test(window.location.pathname || '')
        ? basePath
        : (window.location.origin || '') + (window.location.pathname || '/') + (window.location.search || '');
      window.history?.replaceState?.(window.history.state, '', cleanUrl);

      const decoded = await decodeDeflateBase64UrlJson(encoded, {
        minLength: 8,
        invalidError: 'Invalid or incomplete XSLT share link.',
        unsupportedError: 'This browser cannot open XSLT share links. Use Trace Bridge or a newer browser.',
        limitError: 'The XSLT share import exceeds the 5 MB limit.',
      });
      if (decoded.error) {
        this._applyTraceImport({ error: decoded.error });
        return;
      }
      const share = this._parseXsltSharePayload(decoded.data);
      if (share.error) {
        this._applyTraceImport({ error: share.error });
        return;
      }
      this._applyTraceImport(
        this._normalizeCapturedContext({ version: 1, context: share.context }),
        share.warning
      );
    },

    _postCpiPlaygroundReady(transferId) {
      window.postMessage({
        channel: 'cpi-playground',
        type: 'ready',
        version: 1,
        transferId,
      }, window.location.origin);
    },

    _listenForCapturedContext() {
      const transferId = /^#cpi-import=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(window.location.hash)?.[1];
      if (!transferId) return;
      if (this._cpiPlaygroundImportListener) return;
      this._cpiPlaygroundImportListener = event => this.handleCapturedContextMessage(event, transferId);
      window.addEventListener('message', this._cpiPlaygroundImportListener);
      this._postCpiPlaygroundReady(transferId);
    },

    initCpiPlaygroundImportBridge() {
      this._listenForCapturedContext();
      if (['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
        window.cpiPlaygroundTestImport = (context = {
          transformationType: 'groovy',
          script: `def Message processData(Message message) {
    message.getHeader('OrderID', String)
    message.getProperty('Region')
    return message
}`,
          payload: { format: 'JSON', content: '{"order":{"id":"ORD-1001"}}' },
          headers: [{ name: 'OrderID', format: 'TXT', content: 'ORD-1001' }],
          exchangeProperties: [{ name: 'Region', format: 'TXT', content: 'EMEA' }],
        }) => {
          if (this._cpiPlaygroundImportListener) return;
          const transferId = window.crypto.randomUUID();
          window.history.replaceState(window.history.state, '', `#cpi-import=${transferId}`);
          this._listenForCapturedContext();
          window.postMessage({
            channel: 'cpi-playground',
            type: 'import-context',
            version: 1,
            transferId,
            context,
          }, window.location.origin);
        };
      }
    },

    currentSessionId: null,
    thinkingSteps: [],
    chatHistory: [],

    getTransformationPlaceholder(type = this.transformationType) {
      return type === 'xslt'
        ? `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0"
    xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <!-- Identity transform: copy the input XML unchanged. Add templates to customize it. -->
  <xsl:template match="@* | node()">
    <xsl:copy>
      <xsl:apply-templates select="@* | node()"/>
    </xsl:copy>
  </xsl:template>
</xsl:stylesheet>
`
        : `import com.sap.gateway.ip.core.customdev.util.Message;

def Message processData(Message message) {
    // Get the body content
    def body = message.getBody(String.class);

    // Your code here

    // Set the body back
    message.setBody(body);

    return message;
}
`;
    },

    getTransformationMode() {
      return this.transformationType === 'xslt' ? 'xml' : 'text/plain';
    },

    _tokenizeGroovy(script) {
      return (script.match(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|\$\/[\s\S]*?\/\$|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\p{ID_Start}_$][\p{ID_Continue}$]*|\?\.|\S/gu) || [])
        .filter(token => !token.startsWith('//') && !token.startsWith('/*'));
    },

    _isSapMappingType(typeName, expectedSimple) {
      const cleaned = typeName.replace(/<.*>$/, '').trim();
      return cleaned === expectedSimple || cleaned === `com.sap.it.api.mapping.${expectedSimple}`;
    },

    _detectGroovyUdfs(script) {
      if (!script || !script.trim()) return [];
      const tokens = this._tokenizeGroovy(script);
      const identifier = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;
      const modifiers = new Set(['def', 'public', 'private', 'protected', 'static', 'final', 'synchronized']);
      const keywords = new Set([
        'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'try', 'catch', 'finally',
        'return', 'throw', 'throws', 'new', 'import', 'package', 'class', 'interface', 'enum', 'trait',
        'extends', 'implements', 'assert', 'break', 'continue', 'as', 'in', 'instanceof', 'true', 'false', 'null',
      ]);

      const splitTopLevelCommas = (slice) => {
        const parts = [];
        let current = [];
        let angle = 0;
        let paren = 0;
        let bracket = 0;
        for (const tok of slice) {
          if (tok === '<') angle++;
          else if (tok === '>' && angle > 0) angle--;
          else if (tok === '(') paren++;
          else if (tok === ')' && paren > 0) paren--;
          else if (tok === '[') bracket++;
          else if (tok === ']' && bracket > 0) bracket--;
          else if (tok === ',' && angle === 0 && paren === 0 && bracket === 0) {
            if (current.length) parts.push(current);
            current = [];
            continue;
          }
          current.push(tok);
        }
        if (current.length) parts.push(current);
        return parts;
      };

      const parseParam = (part) => {
        const filtered = [];
        for (let k = 0; k < part.length; k++) {
          if (part[k] === '@') {
            k++;
            while (k < part.length && part[k] === '.') k += 2;
            if (part[k] === '(') {
              let d = 1;
              k++;
              while (k < part.length && d > 0) {
                if (part[k] === '(') d++;
                else if (part[k] === ')') d--;
                k++;
              }
              k--;
            }
            continue;
          }
          if (part[k] === '=') break;
          if (part[k] === 'final') continue;
          filtered.push(part[k]);
        }
        if (!filtered.length) return null;
        const name = filtered[filtered.length - 1];
        if (!identifier.test(name)) return null;
        const typeTokens = filtered.slice(0, -1);
        let type = typeTokens.join(' ')
          .replace(/\s*\.\s*/g, '.')
          .replace(/\s*\[\s*\]/g, '[]')
          .replace(/\s*<\s*/g, '<')
          .replace(/\s*>\s*/g, '>')
          .replace(/\s*,\s*/g, ', ')
          .trim();
        if (!type) type = 'Object';
        const isArray = type.endsWith('[]') || type.endsWith('...');
        const baseType = type.replace(/(\[\]|\.\.\.)$/, '');
        const isOutput = !isArray && this._isSapMappingType(baseType, 'Output');
        const isContext = !isArray && this._isSapMappingType(baseType, 'MappingContext');
        return { name, type, isArray, isOutput, isContext };
      };

      const udfs = [];
      let braceDepth = 0;
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok === '{') {
          braceDepth++;
          continue;
        }
        if (tok === '}') {
          if (braceDepth > 0) braceDepth--;
          continue;
        }
        if (braceDepth !== 0) continue;
        if (tok !== '(' || i < 2) continue;

        const name = tokens[i - 1];
        if (!identifier.test(name) || keywords.has(name) || tokens[i - 2] === '.') continue;

        // Walk backward to collect modifier/return type prefix.
        let start = i - 2;
        let angleBack = 0;
        let foundPrefix = false;
        while (start >= 0) {
          const prev = tokens[start];
          if ([';', '}', '{', '=', ',', ')', '(', '?'].includes(prev)) break;
          if (prev === '>') { angleBack++; start--; continue; }
          if (prev === '<' && angleBack > 0) { angleBack--; start--; continue; }
          if (modifiers.has(prev)) { foundPrefix = true; start--; continue; }
          if (angleBack > 0 || prev === '.' || prev === '[' || prev === ']') { start--; continue; }
          if (identifier.test(prev) && !keywords.has(prev)) { foundPrefix = true; start--; continue; }
          break;
        }
        if (!foundPrefix) continue;
        const prefix = tokens.slice(start + 1, i - 1);
        if (!prefix.length) continue;

        // Find matching ')'.
        let closeIdx = -1;
        let pDepth = 1;
        for (let j = i + 1; j < tokens.length; j++) {
          if (tokens[j] === '(') pDepth++;
          else if (tokens[j] === ')') {
            pDepth--;
            if (pDepth === 0) { closeIdx = j; break; }
          }
        }
        if (closeIdx === -1) continue;

        // Skip optional throws clause; require '{' for a method declaration.
        let bodyIdx = closeIdx + 1;
        if (tokens[bodyIdx] === 'throws') {
          bodyIdx++;
          while (bodyIdx < tokens.length && tokens[bodyIdx] !== '{' && tokens[bodyIdx] !== ';') {
            bodyIdx++;
          }
        }
        if (tokens[bodyIdx] !== '{') continue;

        if (name === 'processData') {
          return [];
        }

        const paramParts = splitTopLevelCommas(tokens.slice(i + 1, closeIdx));
        const params = [];
        let validParams = true;
        for (const part of paramParts) {
          const parsed = parseParam(part);
          if (!parsed) { validParams = false; break; }
          params.push(parsed);
        }
        if (!validParams || !params.length) continue;

        const hasOutput = params.some(p => p.isOutput);
        const hasContext = params.some(p => p.isContext);
        if (!hasOutput && !hasContext) continue;

        const returnTypeTokens = prefix.filter(t => !modifiers.has(t));
        const returnType = returnTypeTokens.join(' ')
          .replace(/\s*\.\s*/g, '.')
          .replace(/\s*\[\s*\]/g, '[]')
          .trim() || 'Object';

        if (!udfs.some(u => u.name === name)) {
          udfs.push({ name, returnType, hasOutput, hasContext, params });
        }
      }
      return udfs;
    },

    _detectGroovyInputs(script) {
      // Tokenize comments and strings as units so examples in them aren't treated as calls.
      const tokens = this._tokenizeGroovy(script);
      const identifier = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;
      const messageNames = new Set(['message', 'inputMessage']);
      for (const udf of this._detectGroovyUdfs(script)) {
        for (const param of udf.params) {
          if (param.isContext) messageNames.add(param.name);
        }
      }
      const found = { exchangeProperties: new Map(), headers: new Map() };
      const member = token => token === '.' || token === '?.';
      const literal = token => {
        if (!token || !/^(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')$/.test(token)) return '';
        const inner = token.slice(1, -1);
        if (token[0] === '"' && /(?:^|[^\\])(?:\\\\)*\$/.test(inner)) return '';
        const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', s: ' ' };
        return inner.replace(/\\(?:u([0-9a-f]{4})|([\s\S]))/gi, (_, hex, char) =>
          hex ? String.fromCharCode(parseInt(hex, 16)) : (escapes[char] ?? char));
      };

      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === 'processData' && tokens[i + 1] === '(' && tokens[i - 1] !== '.' &&
            (tokens[i - 1] === 'def' || tokens[i - 1] === 'Message')) {
          let end = i + 2;
          while (end < tokens.length && (identifier.test(tokens[end]) || tokens[end] === '.')) end++;
          if (end > i + 2 && [')', ','].includes(tokens[end])) messageNames.add(tokens[end - 1]);
        }
      }

      const metadataAliases = new Map();
      for (let i = 0; i < tokens.length - 6; i++) {
        const receiver = tokens[i + 2];
        const method = tokens[i + 4];
        if (!identifier.test(tokens[i]) || tokens[i + 1] !== '=' || !messageNames.has(receiver) ||
            !member(tokens[i + 3]) || !['getHeaders', 'getProperties'].includes(method) ||
            tokens[i + 5] !== '(' || tokens[i + 6] !== ')') continue;
        metadataAliases.set(tokens[i], method === 'getHeaders' ? 'headers' : 'exchangeProperties');
      }

      for (let i = 0; i < tokens.length; i++) {
        const aliasRole = metadataAliases.get(tokens[i]);
        if (aliasRole && member(tokens[i + 1])) {
          let name;
          if (tokens[i + 2] === '[' && tokens[i + 4] === ']') name = literal(tokens[i + 3]);
          else if (tokens[i + 2] === 'get' && tokens[i + 3] === '(' && tokens[i + 5] === ')') {
            name = literal(tokens[i + 4]);
          } else if (identifier.test(tokens[i + 2]) && !['(', '='].includes(tokens[i + 3])) {
            name = tokens[i + 2];
          }
          if (name?.trim()) found[aliasRole].set(name, undefined);
        }
        if (!messageNames.has(tokens[i]) || !member(tokens[i + 1])) continue;
        const method = tokens[i + 2];
        let name;
        let role;
        let type;
        if (method === 'getHeader' || method === 'getProperty') {
          role = method === 'getHeader' ? 'headers' : 'exchangeProperties';
          if (tokens[i + 3] === '(' && [',', ')'].includes(tokens[i + 5])) name = literal(tokens[i + 4]);
          if (method === 'getHeader' && tokens[i + 5] === ',') type = tokens[i + 6];
        } else if (['getHeaders', 'getProperties', 'headers', 'properties'].includes(method)) {
          role = method === 'headers' || method === 'getHeaders' ? 'headers' : 'exchangeProperties';
          let next = i + 3;
          if (method.startsWith('get')) {
            if (tokens[next] !== '(' || tokens[next + 1] !== ')') continue;
            next += 2;
          }
          if (tokens[next] === '[' && tokens[next + 2] === ']' && tokens[next + 3] !== '=') name = literal(tokens[next + 1]);
          else if (member(tokens[next]) && tokens[next + 1] === 'get' && tokens[next + 2] === '(' &&
                   tokens[next + 4] === ')') name = literal(tokens[next + 3]);
          else if (member(tokens[next]) && tokens[next + 1] && identifier.test(tokens[next + 1]) &&
                   !['(', '='].includes(tokens[next + 2])) name = tokens[next + 1];
        }
        if (name?.trim() && (type || !found[role].has(name))) found[role].set(name, type);
      }
      return found;
    },

    _parseXsltParamDeclarations(script) {
      if (!script.trim() || /<!DOCTYPE\b/i.test(script) || typeof DOMParser !== 'function') return null;
      const ns = 'http://www.w3.org/1999/XSL/Transform';
      const doc = new DOMParser().parseFromString(script, 'application/xml');
      const root = doc.documentElement;
      if (root?.namespaceURI !== ns || !['stylesheet', 'transform', 'package'].includes(root.localName)
          || doc.getElementsByTagNameNS?.('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror')?.length) {
        return null;
      }
      const qualifiedName = (name, node) => {
        const expanded = /^(?:Q)?\{([^}]*)\}(.+)$/.exec(name);
        if (expanded) return `Q{${expanded[1]}}${expanded[2]}`;
        if (!name.includes(':')) return `Q{}${name}`;
        const [prefix, local] = name.split(':');
        const uri = node.lookupNamespaceURI(prefix);
        return uri && local ? `Q{${uri}}${local}` : null;
      };
      const declarations = new Map();
      for (const param of root.children) {
        if (param.namespaceURI !== ns || param.localName !== 'param' ||
            ['yes', 'true', '1'].includes(param.getAttribute('static'))) continue;
        const label = param.getAttribute('name')?.trim();
        if (!label) continue;
        const name = qualifiedName(label, param);
        if (name) declarations.set(name, { param, label });
      }
      return { root, qualifiedName, declarations };
    },

    _withDetectedInputs(script, inputs) {
      const updated = [...inputs];
      if (this.transformationType === 'groovy') {
        const found = this._detectGroovyInputs(script);
        for (const option of this.getAvailableInputTypes()) {
          const names = found[option.role];
          const index = updated.findIndex(input => input.role === option.role);
          const existing = updated[index];
          const entries = (existing?.entries ?? []).filter(entry => !entry.detected || names.has(entry.name));
          const retainedNames = new Set(entries.map(entry => entry.name));
          for (const [name, type] of names) {
            if (retainedNames.has(name)) continue;
            const sample = type === 'Boolean' || type === 'boolean' ? 'true'
              : ['Integer', 'int', 'Long', 'long', 'Short', 'short', 'Double', 'double', 'Float', 'float',
                'BigDecimal', 'BigInteger', 'Number'].includes(type) ? '1' : null;
            entries.push({ name, content: sample ?? `sample-${name}`, format: sample ? 'JAVA' : 'TXT', detected: true });
          }
          if (!entries.length) {
            if (existing?.entries.length) updated.splice(index, 1);
            continue;
          }
          const selectedEntry = entries.find(entry => entry.name === existing?.selectedEntry)?.name ?? entries[0].name;
          const input = { ...option, entries, selectedEntry };
          if (existing) updated[index] = input;
          else updated.push(input);
        }
      } else {
        if (!script.trim()) return updated.filter(input => !input.detected || input.role !== 'xsltParam');
        const parsed = this._parseXsltParamDeclarations(script);
        if (!parsed) return updated;
        const { root, qualifiedName, declarations } = parsed;
        const retained = updated.filter(input => !input.detected || input.role !== 'xsltParam'
          || declarations.has(qualifiedName(input.id, root)));
        for (const [name, { param, label }] of declarations) {
          const index = retained.findIndex(input => input.role === 'xsltParam' && qualifiedName(input.id, root) === name);
          const existing = retained[index];
          if (existing ? !existing.detected : retained.length >= 65) continue;
          const id = !name.startsWith('Q{}') || label === 'payload' ? name : label;
          const format = /^(?:document-node|node)\s*\(/.test(param.getAttribute('as')?.trim() || '') ? 'XML' : 'TXT';
          const select = param.getAttribute('select')?.trim();
          const literal = /^'((?:[^']|'')*)'$|^"((?:[^"]|"")*)"$/.exec(select ?? '');
          const defaultText = literal
            ? (literal[1]?.replaceAll("''", "'") ?? literal[2].replaceAll('""', '"'))
            : !select && !param.children.length && param.textContent.trim() ? param.textContent : undefined;
          const content = format === 'XML' ? '<sample/>' : defaultText ?? `sample-${label}`;
          const useDefault = Boolean(select !== undefined || param.children.length || param.textContent.trim()) &&
            !['yes', 'true', '1'].includes(param.getAttribute('required'));
          const seed = { format, content, useDefault };
          if (!existing) {
            retained.push({ id, label, role: 'xsltParam', format, content, detected: true, seed });
          } else if (label !== existing.label || content !== existing.seed.content ||
                     format !== existing.seed.format || useDefault !== existing.seed.useDefault) {
            const edited = existing.source === 'trace' ||
              existing.content !== existing.seed.content || existing.format !== existing.seed.format;
            retained[index] = { ...existing, label, seed, ...(edited ? {} : { format, content }) };
          }
        }
        return retained;
      }
      return updated;
    },

    _syncDetectedInputs(script) {
      if (this._lastDetectedScript === script && this._lastDetectedType === this.transformationType) return;
      this._lastDetectedScript = script;
      this._lastDetectedType = this.transformationType;
      const activeValue = this.activeInputValue();
      if (this.transformationType === 'groovy') {
        const wasUdf = this.detectedUdfs.length > 0;
        const detected = this._detectGroovyUdfs(script);
        this.detectedUdfs = detected;
        if (detected.length > 0) {
          if (!detected.some(u => u.name === this.selectedUdfName)) {
            this.selectedUdfName = detected[0].name;
          }
          this._syncUdfArgsForActive();
          if (!wasUdf && this.activeInputId === 'payload') {
            this.activeInputId = 'udfArgs';
            this.activeInputIds.groovy = 'udfArgs';
          }
        } else {
          this.selectedUdfName = '';
          this.udfArgs = [];
          this.selectedUdfArgName = '';
          if (this.activeInputId === 'udfArgs') {
            this.activeInputId = 'payload';
            this.activeInputIds.groovy = 'payload';
          }
        }
      }
      this.inputs = this._withDetectedInputs(script, this.inputs);
      if (!this.activeInput()) this.switchInputTab(this.isUdfMode() ? 'udfArgs' : 'payload');
      else if (this.activeInputValue() !== activeValue) this._refreshInputEditor();
    },

    setTransformationType(type) {
      if (type !== 'groovy' && type !== 'xslt') {
        console.error(`Unsupported transformation type: ${type}`);
        return;
      }
      if (type === this.transformationType || this.isExecuting || this.isAiLoading) return;

      const currentType = this.transformationType;
      const transformEditor = window.cmEditors?.transformEditor;
      if (currentType === 'groovy') {
        this.groovyInputs = this.inputs;
        this.groovyOutputFormat = this.outputFormat;
      } else {
        this.xsltInputs = this.inputs;
      }
      this.activeInputIds[currentType] = this.activeInputId;
      if (transformEditor) {
        this.transformationScripts[currentType] = transformEditor.getValue();
      }

      this.transformationType = type;
      this.inputs = type === 'groovy'
        ? (this.groovyInputs ?? this.inputs)
        : this.xsltInputs;
      const validUdfTab = type === 'groovy' && this.isUdfMode() && this.activeInputIds[type] === 'udfArgs';
      if (!validUdfTab && !this.inputs.some(input => input.id === this.activeInputIds[type])) {
        this.activeInputIds[type] = (type === 'groovy' && this.isUdfMode()) ? 'udfArgs' : 'payload';
      }
      this.activeInputId = this.activeInputIds[type];
      this.outputFormat = type === 'xslt' ? 'XML' : this.groovyOutputFormat;
      if (type === 'xslt' && this.activeOutputTab !== 'payload') {
        this.selectOutputTab('payload');
      }

      if (transformEditor) {
        transformEditor.setOption('mode', this.getTransformationMode());
        transformEditor.setValue(
          this.transformationScripts[type] ?? this.getTransformationPlaceholder(type)
        );
      }
      this._refreshInputEditor();
      if (window.cmEditors?.outputEditor) {
        window.cmEditors.outputEditor.setOption('mode', this.getModeForFormat(this.outputFormat));
      }
    },

    initTransformationEditor() {
      if (this._cmInitialized) return;
      this._cmInitialized = true;
      // Initialize CodeMirror instances outside Alpine's reactive proxy to prevent corruption
      window.cmEditors = window.cmEditors || {};
      window.cmEditors.inputEditor = CodeMirror.fromTextArea(document.getElementById('inputEditor'), {
        mode: this.getModeForFormat(
          this.inputs.find(input => input.id === this.activeInputId)?.format || 'JSON'
        ),
        theme: 'default',
        lineNumbers: true,
        tabSize: 2,
        extraKeys: {
          'Ctrl-Enter': () => { this.executeTransform(); },
          'Cmd-Enter': () => { this.executeTransform(); },
        },
      });
      
      window.cmEditors.transformEditor = CodeMirror.fromTextArea(document.getElementById('transformEditor'), {
        mode: this.getTransformationMode(),
        theme: 'default',
        lineNumbers: true,
        tabSize: 2,
        extraKeys: {
          'Ctrl-Enter': () => { this.executeTransform(); },
          'Cmd-Enter': () => { this.executeTransform(); },
        },
      });
      
      window.cmEditors.outputEditor = CodeMirror.fromTextArea(document.getElementById('outputEditor'), {
        mode: this.getModeForFormat(this.outputFormat),
        theme: 'default',
        lineNumbers: true,
        tabSize: 2,
        extraKeys: {
          'Ctrl-Enter': () => { this.executeTransform(); },
          'Cmd-Enter': () => { this.executeTransform(); },
        },
      });

      // Remove this old $watch for inputFormat
      
      this.$watch('outputFormat', (fmt) => {
        if (window.cmEditors?.outputEditor && this.activeOutputTab === 'payload') {
          window.cmEditors.outputEditor.setOption('mode', this.getModeForFormat(fmt));
        }
      });

      // Setup watchers to refresh CodeMirror when panes toggle
      this.$watch('showInputPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showTransformPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showOutputPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showConsolePane', (open) => {
        if (open) {
          this.consoleUnread = false;
        }
        setTimeout(() => { window._resizeCM(); }, 50);
        setTimeout(() => { window._resizeCM(); }, 350);
      });
      this.$watch('outputViewMode', () => {
        setTimeout(() => { window._resizeCM(); }, 50);
        setTimeout(() => { window._resizeCM(); }, 200);
      });
      this.$watch('showRightSidebar', () => {
        if (!this.showRightSidebar) {
           setTimeout(() => { window._resizeCM(); }, 350);
        }
      });
      
      this.$watch('aiTaskType', (newVal) => {
        if (newVal === 'cpi_generate_transform_from_expected') {
          this.autoRunTransform = true;
        } else {
          this.autoRunTransform = false;
        }
      });

      // Seed boilerplate
      this._refreshInputEditor();
      window.cmEditors.transformEditor.setValue(
        this.transformationScripts[this.transformationType] ??
          this.getTransformationPlaceholder()
      );
      
      // Sync on input format change via proxy watch for active tab
      window.cmEditors.inputEditor.on('change', () => this._saveInputEditor());
      window.cmEditors.outputEditor.on('change', () => this._saveOutputEditor());
      window.cmEditors.transformEditor.on('change', () => {
        const type = this.transformationType;
        const script = window.cmEditors.transformEditor.getValue();
        this.transformationScripts[type] = script;
        clearTimeout(this._inputDetectionTimer);
        this._inputDetectionTimer = setTimeout(() => {
          if (this.transformationType === type) this._syncDetectedInputs(script);
        }, 250);
      });
      window._resizeCM = function() {
        const row = document.getElementById('workspaceRow') || document.querySelector('main');
        if (!row || !row.clientHeight) return;
        const rowPadding = row.tagName === 'MAIN' ? 24 : 0;
        const paneHeaderHeight = document.querySelector('#inputEditorWrap')
          ?.previousElementSibling?.offsetHeight || 40;
        const fallbackHeight = row.clientHeight - rowPadding - paneHeaderHeight - 2;

        if (fallbackHeight <= 0) return;

        [window.cmEditors.inputEditor, window.cmEditors.transformEditor, window.cmEditors.outputEditor]
          .forEach(editor => {
            const wrapHeight = editor.getWrapperElement?.()?.parentElement?.clientHeight;
            const targetHeight = wrapHeight > 0 ? wrapHeight : fallbackHeight;
            editor.setSize(null, targetHeight + 'px');
            editor.refresh();
          });
      };

      // Initial sizing after layout settles
      setTimeout(() => { window._resizeCM(); }, 150);
      // Resize on window resize
      window.addEventListener('resize', () => { window._resizeCM(); });
      // Ctrl+Enter / Cmd+Enter shortcut to run Transform (except inside AI prompt box)
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          const target = event.target;
          const isAiPrompt = target?.tagName === 'TEXTAREA' &&
            target.getAttribute('x-model') === 'aiPrompt';
          if (isAiPrompt || this.showAddInputModal || this.showSettings) return;
          event.preventDefault();
          void this.executeTransform();
        }
      });
      this.initCpiPlaygroundImportBridge();
      void this._importLegacyTrace();
      void this._importXsltShareFragment();
    },
    
    switchInputTab(id) {
       this.activeInputId = id;
       this.activeInputIds[this.transformationType] = id;
       this._refreshInputEditor();
    },

    switchInputRole(role) {
       if (role === 'udfArgs' && this.isUdfMode()) {
           this.switchInputTab('udfArgs');
           return;
       }
       if (role === 'xsltParam' && this.transformationType === 'xslt') {
           const param = this.inputs.find(input => input.role === role);
           if (param) this.switchInputTab(param.id);
           else this.addInput();
           return;
       }
       const input = this.inputs.find(item => item.role === role);
       if (input) {
           this.switchInputTab(input.id);
           return;
       }
       const option = this.getAvailableInputTypes().find(item => item.role === role);
       if (!option) return;
       this.inputs.push({ ...option, entries: [] });
       this.switchInputTab(option.id);
    },
    
    changeActiveFormat(fmt) {
       const value = this.activeInputValue();
       const formats = this.transformationType === 'groovy' ? ['TXT', 'JSON', 'JAVA', 'XML'] : ['TXT', 'XML'];
       if (value && formats.includes(fmt) && (this.transformationType === 'groovy' || value.role === 'xsltParam')) {
           value.format = fmt;
           if (window.cmEditors && window.cmEditors.inputEditor) {
              window.cmEditors.inputEditor.setOption('mode', this.getModeForFormat(fmt));
           }
       }
    },
    
    addInput(role) {
       if (this.transformationType === 'xslt') {
           this.newInputIdentifier = this.getNextXsltParamName();
           this.newInputFormat = 'TXT';
           this.showAddInputModal = true;
           setTimeout(() => {
               const inputEl = document.getElementById('newInputIdentifier');
               if (inputEl) inputEl.focus();
           }, 50);
           return;
       }

       const available = this.getAvailableInputTypes();
       this.newInputType = role ?? (available.find(option =>
         !this.inputs.some(input => input.role === option.role)
       ) ?? available[0]).role;
       this.newInputIdentifier = '';
       this.showAddInputModal = true;
       setTimeout(() => {
           document.getElementById('newInputIdentifier')?.focus();
       }, 50);
    },
    
    confirmAddInput() {
       if (this.transformationType === 'xslt') {
           const name = this.newInputIdentifier.trim();
           if (!name) {
               alert('Enter a name for the XSLT parameter.');
               return;
           }
           if (this.inputs.some(input => input.id === name)) {
               alert(`An input named "${name}" already exists.`);
               return;
           }
           if (this.newInputFormat !== 'TXT' && this.newInputFormat !== 'XML') {
               alert('Choose String or XML for the XSLT parameter value.');
               return;
           }
           this.inputs.push({
             id: name,
             role: 'xsltParam',
             format: this.newInputFormat,
             content: '',
           });
           this.switchInputTab(name);
           this.showAddInputModal = false;
           return;
       }

       const option = this.getAvailableInputTypes().find(
         item => item.role === this.newInputType
       );
       if (!option) {
           alert('Select an input type for this transformation.');
           return;
       }
       const name = this.newInputIdentifier.trim();
       if (!name) return;
       let input = this.inputs.find(item => item.role === option.role);
       if (input?.entries.some(entry => entry.name === name)) {
           alert(`"${name}" already exists in ${option.label}.`);
           return;
       }
       if (!input) {
           this.inputs.push({ ...option, entries: [] });
           input = this.inputs.find(item => item.role === option.role);
       }
       input.entries.push({ name, format: 'TXT', content: '', detected: false });
       input.selectedEntry = name;
       this.switchInputTab(input.id);
       this.showAddInputModal = false;
    },
    
    cancelAddInput() {
       this.showAddInputModal = false;
    },
    
    removeInput(id) {
       const input = this.inputs.find(item => item.id === id);
       if (input?.role === 'payload') {
           alert('Payload is required and cannot be removed.');
           return;
       }
       if (this.inputs.length <= 1) {
           alert("You must have at least one input.");
           return;
       }
       if (confirm(`Remove input '${id}'?`)) {
           this.inputs = this.inputs.filter(i => i.id !== id);
           if (this.activeInputId === id) {
               this.switchInputTab(this.inputs[0].id);
           }
       }
    },
    
    consoleLogLineCount() {
      if (!this.consoleLogs) return 0;
      return this.consoleLogs.replace(/\r?\n$/, '').split(/\r?\n/).length;
    },

    clearPane(pane) {
      if (pane === 'input') window.cmEditors.inputEditor.setValue('');
      if (pane === 'transform') window.cmEditors.transformEditor.setValue('');
      if (pane === 'console') {
        this.consoleLogs = '';
        this.consoleUnread = false;
        this.consoleHasError = false;
      }
      if (pane === 'output') {
        if (this.activeOutputTab === 'payload') this.outputResult.output = '';
        else {
          const name = this.activeOutputEntry[this.activeOutputTab];
          if (name) this.outputResult[this.activeOutputTab] = { ...this.outputResult[this.activeOutputTab], [name]: '' };
        }
        window.cmEditors.outputEditor.setValue(this._getOutputContent());
      }
    },

    copyPane(pane) {
      let content = '';
      if (pane === 'input') content = window.cmEditors.inputEditor.getValue();
      if (pane === 'transform') content = window.cmEditors.transformEditor.getValue();
      if (pane === 'output') content = window.cmEditors.outputEditor.getValue();
      if (pane === 'console') content = this.consoleLogs;
      
      navigator.clipboard.writeText(content).then(() => {
        // Optional: show a quick toast or change button text
      });
    },

    downloadPane(pane, filename) {
      let content = '';
      if (pane === 'input') content = window.cmEditors.inputEditor.getValue();
      if (pane === 'transform') content = window.cmEditors.transformEditor.getValue();
      if (pane === 'output') content = window.cmEditors.outputEditor.getValue();
      if (pane === 'console') content = this.consoleLogs;

      const blob = new Blob([content], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },

    _serializeUdfArgs(udfArgs) {
      return udfArgs.map(arg => {
        if (arg.isArray) {
          let parsed;
          try {
            parsed = JSON.parse(arg.content.trim() || '[]');
          } catch {
            throw new Error(`Invalid JSON array for UDF argument "${arg.name}".`);
          }
          if (!Array.isArray(parsed)) {
            throw new Error(`UDF argument "${arg.name}" (${arg.type}) must be a JSON array.`);
          }
          return parsed;
        }
        if (arg.format === 'JSON' || arg.format === 'JAVA') {
          if (!arg.content.trim()) {
            throw new Error(`Enter a JSON value for UDF argument "${arg.name}".`);
          }
          try {
            return JSON.parse(arg.content);
          } catch {
            throw new Error(`Invalid ${arg.format === 'JAVA' ? 'Java JSON' : 'JSON'} for UDF argument "${arg.name}".`);
          }
        }
        return arg.content;
      });
    },

    getExamplesByGroup(group) {
      const list = window.CPI_PLAYGROUND_EXAMPLES || [];
      return list.filter(example => example.group === group);
    },

    loadExample(exampleId) {
      if (this.isExecuting || this.isAiLoading) return;
      const example = (window.CPI_PLAYGROUND_EXAMPLES || []).find(item => item.id === exampleId);
      if (!example) return;
      this.showExamplesMenu = false;

      if (example.transformationType !== this.transformationType) {
        this.setTransformationType(example.transformationType);
      }

      const payload = example.payload
        ? {
            id: 'payload',
            role: 'payload',
            format: example.payload.format,
            content: example.payload.content,
          }
        : {
            id: 'payload',
            role: 'payload',
            format: example.transformationType === 'xslt' ? 'XML' : 'JSON',
            content: '',
          };

      const nextInputs = [payload];
      if (example.transformationType === 'groovy') {
        for (const role of ['headers', 'exchangeProperties']) {
          const entries = (example[role] ?? []).map(entry => ({
            name: entry.name,
            format: entry.format,
            content: entry.content,
            detected: false,
          }));
          if (entries.length) {
            nextInputs.push({
              id: role,
              role,
              label: role === 'headers' ? 'Headers' : 'Exchange Properties',
              entries,
              selectedEntry: entries[0].name,
            });
          }
        }
      } else {
        for (const param of example.xsltParams ?? []) {
          nextInputs.push({
            id: param.id,
            label: param.id,
            role: 'xsltParam',
            format: param.format,
            content: param.content,
            detected: false,
          });
        }
      }

      this.inputs = nextInputs;
      if (example.transformationType === 'groovy') {
        this.groovyInputs = nextInputs;
        this.detectedUdfs = this._detectGroovyUdfs(example.script);
        if (this.detectedUdfs.length > 0) {
          this.selectedUdfName = example.udf?.function && this.detectedUdfs.some(u => u.name === example.udf.function)
            ? example.udf.function
            : this.detectedUdfs[0].name;
          this._udfArgHistory = {};
          this.udfArgs = [];
          this.selectedUdfArgName = '';
          this._syncUdfArgsForActive();
          for (const preset of example.udf?.args ?? []) {
            const targetArg = this.udfArgs.find(arg => arg.name === preset.name);
            if (targetArg) {
              targetArg.format = preset.format;
              targetArg.content = preset.content;
              this._udfArgHistory[this._udfArgHistoryKey(targetArg)] = {
                format: targetArg.format,
                content: targetArg.content,
              };
            }
          }
          this.selectedUdfArgName = this.udfArgs[0]?.name ?? '';
        } else {
          this.selectedUdfName = '';
          this.udfArgs = [];
          this.selectedUdfArgName = '';
        }
      } else {
        this.xsltInputs = nextInputs;
      }

      this.activeInputId = this.isUdfMode() ? 'udfArgs' : 'payload';
      this.activeInputIds[example.transformationType] = this.activeInputId;
      this.transformationScripts[example.transformationType] = example.script;
      this.outputFormat = example.outputFormat ?? (example.transformationType === 'xslt' ? 'XML' : 'JSON');
      if (example.transformationType === 'groovy') {
        this.groovyOutputFormat = this.outputFormat;
      }
      this.outputResult = { output: '', headers: {}, exchangeProperties: {} };
      this.consoleLogs = '';
      this.consoleUnread = false;
      this.consoleHasError = false;
      this.lastOutputDiff = null;
      this.activeOutputTab = 'payload';
      this.activeOutputEntry = { headers: '', exchangeProperties: '' };
      this.outputMetadataFormats = { headers: {}, exchangeProperties: {} };
      this.showInputPane = true;
      this.showTransformPane = true;
      this.showOutputPane = true;
      this.showAddInputModal = false;
      this.importNoticeIsError = false;
      this.importNotice = `Loaded example "${example.title}". Click Transform to run it.`;

      const transformEditor = window.cmEditors?.transformEditor;
      if (transformEditor) {
        transformEditor.setOption('mode', this.getTransformationMode());
        transformEditor.setValue(example.script);
      }
      this._lastDetectedScript = example.script;
      this._lastDetectedType = example.transformationType;
      this._refreshInputEditor();
      this._renderOutputTab();
      if (window.cmEditors?.outputEditor) {
        window.cmEditors.outputEditor.setOption('mode', this.getModeForFormat(this.outputFormat));
      }
    },

    getTransformRequest() {
      this._saveInputEditor();
      const script = window.cmEditors.transformEditor.getValue();
      this._syncDetectedInputs(script);
      if (this.isUdfMode()) {
        const udf = this.activeUdf();
        const outputNames = udf.params.filter(p => p.isOutput).map(p => p.name);
        const udfPayload = {
          function: udf.name,
          args: this._serializeUdfArgs(this.udfArgs),
        };
        if (outputNames.length > 1) {
          udfPayload.output_names = outputNames;
        }
        return {
          transformation_type: this.transformationType,
          transform_script: script,
          output_format: this.outputFormat,
          inputs: this.inputs
            .filter(input => input.role !== 'payload')
            .map(({id, role, format, content, detected, seed, source, entries}) =>
              entries ? {id, role, entries: entries.map(entry => ({...entry}))} :
                {id, role, format, content, detected, seed, source}),
          udf: udfPayload,
        };
      }
      return {
        transformation_type: this.transformationType,
        transform_script: script,
        output_format: this.transformationType === 'xslt' ? 'XML' : this.outputFormat,
        inputs: this.inputs.map(({id, role, format, content, detected, seed, source, entries}) =>
          entries ? {id, role, entries: entries.map(entry => ({...entry}))} :
            {id, role, format, content, detected, seed, source}),
      };
    },

    _serializeInputs(inputs) {
      return inputs.filter(({content, format, seed, source}) =>
        !(source !== 'trace' && seed?.useDefault && content === seed.content && format === seed.format))
        .map(({id, role, format, content, entries}) => {
          if (!entries) return { id, role, format, content };
          const values = Object.fromEntries(entries.map(entry => {
            if (!['JSON', 'JAVA'].includes(entry.format)) return [entry.name, entry.content];
            try {
              const parsed = JSON.parse(entry.content);
              return [entry.name, entry.format === 'JAVA' ? parsed : entry.content];
            } catch {
              throw new Error(`Invalid ${entry.format === 'JAVA' ? 'Java JSON' : 'JSON'} for ${role === 'headers' ? 'header' : 'exchange property'} "${entry.name}".`);
            }
          }));
          const formats = Object.fromEntries(entries.map(({name, format}) => [name, format]));
          return { id, role, format: 'JSON', content: JSON.stringify(values), formats };
        });
    },

    async runTransform(request) {
      let inputs;
      try {
        inputs = this._serializeInputs(request.inputs);
      } catch (error) {
        return { error: error.message };
      }
      try {
        const response = await fetch('api/cpi/transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...request, inputs }),
        });
        const result = await response.json();
        return response.ok && typeof result.output === 'string'
          ? {
              output: result.output,
              outputFormat: result.outputFormat,
              headerFormats: result.headerFormats,
              exchangePropertyFormats: result.exchangePropertyFormats,
              logs: typeof result.logs === 'string' ? result.logs : '',
              headers: result.headers && typeof result.headers === 'object' && !Array.isArray(result.headers)
                ? result.headers : {},
              exchangeProperties: result.exchangeProperties &&
                typeof result.exchangeProperties === 'object' && !Array.isArray(result.exchangeProperties)
                ? result.exchangeProperties : {},
            }
          : { error: result.error || `Transformation failed (HTTP ${response.status}).`,
              logs: typeof result.logs === 'string' ? result.logs : '',
              unavailable: response.status === 503 };
      } catch {
        return { error: 'Could not reach the CPI transformation API.', unavailable: true };
      }
    },

    async executeTransform() {
      if (this.isExecuting || this.isAiLoading) return;
      this.isExecuting = true;
      try {
        let request;
        try {
          request = this.getTransformRequest();
        } catch (error) {
          this.showTransformResult({ error: error.message });
          return;
        }
        this.showTransformResult(await this.runTransform(request));
      } finally {
        this.isExecuting = false;
      }
    },

    showTransformResult(result) {
      this.consoleLogs = typeof result.logs === 'string' ? result.logs : '';
      this.consoleHasError = Boolean(result.error);
      if (!this.showConsolePane && (this.consoleLogs || this.consoleHasError)) {
        this.consoleUnread = true;
      } else if (this.showConsolePane) {
        this.consoleUnread = false;
      }
      this.outputResult = result.error
        ? { output: `Error: ${result.error}`, headers: {}, exchangeProperties: {} }
        : {
            output: result.output,
            headers: result.headers ?? {},
            exchangeProperties: result.exchangeProperties ?? {},
          };
      if (!result.error) {
        const validResultFormat = ['JSON', 'JAVA', 'XML', 'TXT'].includes(result.outputFormat);
        const inputPayload = this.inputs.find(input => input.role === 'payload');
        const unchangedInputFormat = inputPayload?.content === result.output
          ? inputPayload.format === 'CSV' ? 'TXT' : inputPayload.format : null;
        this.outputFormat = this.transformationType === 'xslt' ? 'XML' : validResultFormat
          ? result.outputFormat : unchangedInputFormat || this.detectFormat(result.output);
        if (this.transformationType === 'groovy') this.groovyOutputFormat = this.outputFormat;
      }
      this.activeOutputTab = 'payload';
      this.activeOutputEntry.headers = Object.keys(this.outputResult.headers)[0] ?? '';
      this.activeOutputEntry.exchangeProperties = Object.keys(this.outputResult.exchangeProperties)[0] ?? '';
      this.outputMetadataFormats = { headers: {}, exchangeProperties: {} };
      for (const role of ['headers', 'exchangeProperties']) {
        const formats = role === 'headers' ? result.headerFormats : result.exchangePropertyFormats;
        const inputEntries = this.inputs.find(input => input.role === role)?.entries ?? [];
        const entries = Object.entries(this.outputResult[role]).map(([name, value]) => {
          let format = formats?.[name];
          const inputEntry = inputEntries.find(entry => entry.name === name);
          const inputValue = inputEntry?.format === 'JAVA'
            ? this._parseMetadataValue(inputEntry.content) : inputEntry?.content;
          if (!['JSON', 'JAVA', 'XML', 'TXT'].includes(format)) {
            format = inputEntry && this._sameOutputValue(inputValue, value)
              ? inputEntry.format === 'CSV' ? 'TXT' : inputEntry.format
              : typeof value === 'string' ? this.detectFormat(value) : 'JAVA';
          }
          const quote = typeof value === 'string' && format === 'JAVA';
          return [name, format, quote ? JSON.stringify(value) : value];
        });
        this.outputMetadataFormats[role] = Object.fromEntries(entries.map(([name, format]) => [name, format]));
        this.outputResult[role] = Object.fromEntries(entries.map(([name, , value]) => [name, value]));
      }
      this._renderOutputTab();
    },

    _parseMetadataValue(content) {
      try {
        return JSON.parse(content);
      } catch {
        return undefined;
      }
    },

    _sameOutputValue(left, right) {
      if (Object.is(left, right)) return true;
      if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
      if (Array.isArray(left) !== Array.isArray(right)) return false;
      const leftKeys = Object.keys(left);
      const rightKeys = Object.keys(right);
      return leftKeys.length === rightKeys.length &&
        leftKeys.every(key => Object.prototype.hasOwnProperty.call(right, key) &&
          this._sameOutputValue(left[key], right[key]));
    },

    outputEntryNames(tab = this.activeOutputTab) {
      if (!['headers', 'exchangeProperties'].includes(tab)) return [];
      return Object.keys(this.outputResult[tab] ?? {});
    },

    selectOutputEntry(name) {
      if (!this.outputEntryNames().includes(name)) return;
      this._saveOutputEditor();
      this.activeOutputEntry[this.activeOutputTab] = name;
      this._renderOutputTab();
    },

    outputMetadataFormat() {
      const role = this.activeOutputTab;
      const name = this.activeOutputEntry[role];
      const value = this._activeOutputEntryValue(role);
      return this.outputMetadataFormats[role]?.[name] ??
        (value === undefined || typeof value !== 'string' ? 'JSON' : this.detectFormat(value));
    },

    changeOutputMetadataFormat(format) {
      if (!['TXT', 'JSON', 'JAVA', 'XML'].includes(format)) return;
      this._saveOutputEditor();
      const role = this.activeOutputTab;
      const name = this.activeOutputEntry[role];
      if (!name) return;
      const value = this.outputResult[role]?.[name];
      if (!['JSON', 'JAVA'].includes(format) && value !== undefined && typeof value !== 'string') {
        this.outputResult[role] = { ...this.outputResult[role], [name]: JSON.stringify(value) };
      }
      this.outputMetadataFormats[role] = { ...this.outputMetadataFormats[role], [name]: format };
      this._renderOutputTab();
    },

    addOutputMetadata() {
      if (!['headers', 'exchangeProperties'].includes(this.activeOutputTab)) return;
      const name = this.newOutputMetadataName.trim();
      if (!name) return;
      const role = this.activeOutputTab;
      if (Object.prototype.hasOwnProperty.call(this.outputResult[role], name)) {
        this.aiError = `An expected ${role === 'headers' ? 'header' : 'exchange property'} named "${name}" already exists.`;
        return;
      }
      this.outputResult[role] = { ...this.outputResult[role], [name]: '' };
      this.outputMetadataFormats[role] = { ...this.outputMetadataFormats[role], [name]: 'TXT' };
      this.activeOutputEntry[role] = name;
      this.newOutputMetadataName = '';
      this.aiError = '';
      this._renderOutputTab();
    },

    removeOutputMetadata() {
      const role = this.activeOutputTab;
      const name = this.activeOutputEntry[role];
      if (!name || !confirm(`Remove expected ${role === 'headers' ? 'header' : 'exchange property'} "${name}"?`)) return;
      this.outputResult[role] = Object.fromEntries(Object.entries(this.outputResult[role]).filter(([key]) => key !== name));
      this.outputMetadataFormats[role] = Object.fromEntries(Object.entries(this.outputMetadataFormats[role]).filter(([key]) => key !== name));
      this.activeOutputEntry[role] = Object.keys(this.outputResult[role])[0] ?? '';
      this._renderOutputTab();
    },

    _activeOutputEntryValue(tab = this.activeOutputTab) {
      const name = this.activeOutputEntry[tab];
      return name ? this.outputResult[tab]?.[name] : undefined;
    },

    _saveOutputEditor() {
      const editor = window.cmEditors?.outputEditor;
      if (!editor) return;
      if (this.activeOutputTab === 'payload') {
        this.outputResult.output = editor.getValue();
        return;
      }
      const role = this.activeOutputTab;
      const name = this.activeOutputEntry[role];
      if (name) this.outputResult[role] = { ...this.outputResult[role], [name]: editor.getValue() };
    },

    _serializeExpectedOutputMetadata() {
      const serialized = {};
      for (const role of ['headers', 'exchangeProperties']) {
        const values = [];
        for (const [name, rawValue] of Object.entries(this.outputResult[role] ?? {})) {
          const format = this.outputMetadataFormats[role]?.[name] ??
            (typeof rawValue === 'string' ? this.detectFormat(rawValue) : 'JSON');
          if (format === 'JAVA' && typeof rawValue !== 'string') {
            values.push([name, rawValue]);
          } else {
            const text = typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue);
            try {
              const parsed = ['JSON', 'JAVA'].includes(format) ? JSON.parse(text) : undefined;
              values.push([name, format === 'JAVA' ? parsed : text]);
            } catch {
              throw new Error(`Invalid JSON for expected ${role === 'headers' ? 'header' : 'exchange property'} "${name}".`);
            }
          }
        }
        serialized[role] = Object.fromEntries(values);
      }
      return serialized;
    },

    parsedQueueOutput() {
      if (!this.isUdfMode() || this.activeOutputTab !== 'payload' || this.outputFormat !== 'JSON') {
        return null;
      }
      const udf = this.activeUdf();
      if (!udf?.hasOutput) return null;
      const raw = this.outputResult?.output ?? '';
      if (!raw.trim()) return null;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
      if (Array.isArray(parsed)) {
        const outputName = udf.params?.find(p => p.isOutput)?.name || 'output';
        return { kind: 'single', columns: [{ name: outputName, values: parsed }] };
      }
      if (parsed && typeof parsed === 'object') {
        const entries = Object.entries(parsed);
        if (entries.length > 0 && entries.every(([, val]) => Array.isArray(val))) {
          return { kind: 'multi', columns: entries.map(([name, values]) => ({ name, values })) };
        }
      }
      return null;
    },

    canShowQueueView() {
      return this.parsedQueueOutput() !== null;
    },

    queueRowCount(parsed = this.parsedQueueOutput()) {
      if (!parsed?.columns?.length) return 0;
      return parsed.columns.reduce((max, col) => Math.max(max, col.values.length), 0);
    },

    queueCellBadge(value) {
      if (value === undefined) return { label: '—', cls: 'text-slate-400' };
      if (value === null) return { label: 'null', cls: 'bg-rose-50 text-rose-700 border border-rose-200 italic' };
      if (value === 'SUPPRESS') return { label: 'SUPPRESS', cls: 'bg-amber-100 text-amber-800 border border-amber-300 font-bold' };
      if (value === 'CONTEXT_CHANGE') return { label: 'CONTEXT_CHANGE', cls: 'bg-sky-100 text-sky-800 border border-sky-300 font-bold' };
      if (value === 'XSI_NIL') return { label: 'XSI_NIL', cls: 'bg-slate-200 text-slate-700 border border-slate-300 font-bold' };
      if (value === '') return { label: '"" (empty)', cls: 'bg-slate-50 text-slate-400 border border-slate-200 italic' };
      if (typeof value === 'boolean') return { label: String(value), cls: 'bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono' };
      if (typeof value === 'number') return { label: String(value), cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono' };
      if (typeof value === 'object') return { label: JSON.stringify(value), cls: 'bg-slate-100 text-slate-700 border border-slate-300 font-mono' };
      return { label: String(value), cls: 'bg-white text-slate-800 border border-slate-200 font-mono' };
    },

    _formatDiffValue(value) {
      if (value === undefined) return '(missing)';
      if (typeof value === 'string') return JSON.stringify(value);
      return JSON.stringify(value);
    },

    _summarizeOutputDiff(actualRaw, expectedRaw, format, maxItems = 10) {
      const items = [];
      let total = 0;
      const push = (path, expected, actual) => {
        total++;
        if (items.length < maxItems) {
          items.push({ path, expected: this._formatDiffValue(expected), actual: this._formatDiffValue(actual) });
        }
      };

      if (format === 'JSON' || format === 'JAVA') {
        let actualParsed, expectedParsed;
        try {
          actualParsed = JSON.parse(actualRaw);
          expectedParsed = JSON.parse(expectedRaw);
        } catch {
          actualParsed = undefined;
          expectedParsed = undefined;
        }
        if (actualParsed !== undefined && expectedParsed !== undefined) {
          const walk = (path, exp, act) => {
            if (Array.isArray(exp) && Array.isArray(act)) {
              const len = Math.max(exp.length, act.length);
              for (let i = 0; i < len; i++) {
                walk(`${path}[${i}]`, exp[i], act[i]);
              }
              return;
            }
            if (exp && act && typeof exp === 'object' && typeof act === 'object' &&
                !Array.isArray(exp) && !Array.isArray(act)) {
              const keys = new Set([...Object.keys(exp), ...Object.keys(act)]);
              for (const key of keys) {
                const childPath = path ? `${path}.${key}` : key;
                const hasExp = Object.prototype.hasOwnProperty.call(exp, key);
                const hasAct = Object.prototype.hasOwnProperty.call(act, key);
                if (!hasExp || !hasAct) {
                  push(childPath, hasExp ? exp[key] : undefined, hasAct ? act[key] : undefined);
                } else {
                  walk(childPath, exp[key], act[key]);
                }
              }
              return;
            }
            if (!Object.is(exp, act)) {
              push(path || 'root', exp, act);
            }
          };
          walk('', expectedParsed, actualParsed);
          return { matches: total === 0, total, items };
        }
      }

      const norm = v => String(v ?? '').replace(/\r\n/g, '\n').trim();
      const actLines = norm(actualRaw).split('\n');
      const expLines = norm(expectedRaw).split('\n');
      const maxLen = Math.max(actLines.length, expLines.length);
      for (let i = 0; i < maxLen; i++) {
        if (actLines[i] !== expLines[i]) {
          push(`line ${i + 1}`, expLines[i], actLines[i]);
        }
      }
      return { matches: total === 0, total, items };
    },

    _summarizeMetadataDiff(result, expected) {
      const items = [];
      for (const role of ['headers', 'exchangeProperties']) {
        const label = role === 'headers' ? 'header' : 'exchangeProperty';
        const actual = result[role] ?? {};
        for (const [name, expVal] of Object.entries(expected[role] ?? {})) {
          if (!Object.prototype.hasOwnProperty.call(actual, name)) {
            items.push({ path: `${label}.${name}`, expected: this._formatDiffValue(expVal), actual: '(missing)' });
          } else if (this.outputMetadataFormats[role]?.[name] === 'JSON') {
            if (typeof actual[name] !== 'string' || !this._matchesExpectedOutput(actual[name], expVal, 'JSON')) {
              items.push({ path: `${label}.${name}`, expected: this._formatDiffValue(expVal), actual: this._formatDiffValue(actual[name]) });
            }
          } else if (!this._sameOutputValue(actual[name], expVal)) {
            items.push({ path: `${label}.${name}`, expected: this._formatDiffValue(expVal), actual: this._formatDiffValue(actual[name]) });
          }
        }
      }
      return items;
    },

    outputPrimaryTabLabel() {
      if (!this.isUdfMode()) return 'Payload';
      const udf = this.activeUdf();
      const outputCount = (udf?.params ?? []).filter(p => p.isOutput).length;
      if (outputCount > 1) return 'Queues';
      if (outputCount === 1) return 'Queue';
      return 'Result';
    },

    _getOutputContent(tab = this.activeOutputTab) {
      if (tab === 'payload') {
        if (this.outputFormat === 'JAVA' || (this.isUdfMode() && this.outputFormat === 'JSON')) {
          try {
            return JSON.stringify(JSON.parse(this.outputResult.output), null, 2);
          } catch {
            return this.outputResult.output;
          }
        }
        return this.outputResult.output;
      }
      const value = this._activeOutputEntryValue(tab);
      if (value === undefined) return '';
      return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    },

    _renderOutputTab() {
      const editor = window.cmEditors?.outputEditor;
      if (!editor) return;
      const format = this.activeOutputTab === 'payload' ? this.outputFormat : this.outputMetadataFormat();
      editor.setOption('mode', this.getModeForFormat(format));
      editor.setOption('readOnly', false);
      editor.setValue(this._getOutputContent());
    },

    selectOutputTab(tab) {
      if (!['payload', 'headers', 'exchangeProperties'].includes(tab) ||
          (tab !== 'payload' && this.transformationType !== 'groovy')) return;
      this._saveOutputEditor();
      this.activeOutputTab = tab;
      if (tab !== 'payload' && !this.outputEntryNames(tab).includes(this.activeOutputEntry[tab])) {
        this.activeOutputEntry[tab] = this.outputEntryNames(tab)[0] ?? '';
      }
      this._renderOutputTab();
    },

    outputFilename() {
      if (this.activeOutputTab !== 'payload') {
        const name = this.activeOutputEntry[this.activeOutputTab];
        const safeName = name?.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || this.activeOutputTab;
        const format = this.outputMetadataFormat();
        return `${safeName}.${format === 'JAVA' ? 'json' : format.toLowerCase()}`;
      }
      return `output.${this.outputFormat === 'JAVA' ? 'json' : this.outputFormat.toLowerCase()}`;
    },

    connectProvider(provider) {
      this.aiProvider = provider;
      if (!this.isConnected()) {
        this.showSettings = true;
      }
    },

    async submitAiPrompt() {
      if (!this.aiPrompt.trim() || this.isAiLoading || this.isExecuting) return;

      let request;
      try {
        request = this.getTransformRequest();
      } catch (error) {
        this.aiError = error.message;
        return;
      }
      this._saveOutputEditor();
      const expected = this.activeOutputTab === 'payload'
        ? window.cmEditors.outputEditor.getValue() : this.outputResult.output;
      const query = this.aiPrompt.trim();
      const feature = this.aiTaskType;
      const format = this.outputFormat;
      const hasExpectedMetadata = Object.keys(this.outputResult.headers).length > 0 ||
        Object.keys(this.outputResult.exchangeProperties).length > 0;
      const recover = feature === 'cpi_generate_transform_from_expected' && this.agentAutoRecover &&
        (expected.trim() || hasExpectedMetadata);

      // UI Validation: Block if both panes are exactly the seed boilerplate
      if (request.inputs.length === 1 && request.inputs[0].content === '{\n  "message": "Hello World"\n}' && request.transform_script === this.getTransformationPlaceholder()) {
        this.aiError = "Please modify the seed input or transform script before asking the AI. This prevents unnecessary requests using boilerplate data.";
        return;
      }

      let serializedInputs;
      try {
        serializedInputs = this._serializeInputs(request.inputs);
      } catch (error) {
        this.aiError = error.message;
        return;
      }
      let expectedOutputMetadata = { headers: {}, exchangeProperties: {} };
      if (feature === 'cpi_generate_transform_from_expected' && this.transformationType === 'groovy') {
        try {
          expectedOutputMetadata = this._serializeExpectedOutputMetadata();
        } catch (error) {
          this.aiError = error.message;
          return;
        }
      }

      this.isAiLoading = true;
      this.aiError = '';
      
      // If no session ID, reset thinking steps. Otherwise just append to it.
      if (!this.currentSessionId) {
        this.thinkingSteps = [];
      }
      this.thinkingSteps.push({ content: query, role: 'user', separator: true });

      this.aiPrompt = ''; // Clear prompt immediately

      const token = this.getActiveToken();
      if (!token) {
        this.aiError = 'Please connect with your AI provider first.';
        this.isAiLoading = false;
        return;
      }

      try {
        const payload = {
          provider: this.aiProvider,
          feature,
          params: {
            ...request,
            inputs: serializedInputs,
            prompt: query,
            expected_output: expected,
            expected_headers: expectedOutputMetadata.headers,
            expected_exchange_properties: expectedOutputMetadata.exchangeProperties,
            output_format: format,
            agent_auto_recover: recover ? 'true' : 'false',
          },
          model: this.selectedModel,
          reasoning_effort: this.selectedReasoningEffort || '',
          enabled_skills: this.enabledSkills || [],
          claude_auth_method: this.claudeAuthMethod,
          claude_bedrock_region: this.claudeBedrockRegion,
          claude_vertex_project: this.claudeVertexProject,
          claude_vertex_region: this.claudeVertexRegion,
          claude_base_url: this.claudeBaseUrl,
          copilot_byok_type: this.copilotByokType,
          copilot_byok_base_url: this.copilotByokBaseUrl,
          copilot_byok_wire_api: this.copilotByokWireApi,
          copilot_byok_api_key: this.copilotByokApiKey,
          codex_api_key: this.codexApiKey,
          codex_auth_method: this.codexAuthMethod,
          codex_bedrock_region: this.codexBedrockRegion,
          codex_ollama_base_url: this.codexOllamaBaseUrl,
          inherit_github_env: this.inheritGithubEnv,
          app_session_key: window.APP_SESSION_KEY,
        };
      const reverse = feature === 'cpi_generate_input_from_transform';
      const body = request.inputs.find(input => input.role === 'payload');
      if (reverse && request.udf && !body) {
        this.aiError = 'Reverse-generating inputs from a script is only supported for Groovy iFlow scripts and XSLT.';
        this.isAiLoading = false;
        return;
      }
      const fence = reverse ? {JSON: 'json', JAVA: 'json', XML: 'xml', TXT: 'text'}[body?.format ?? 'TXT']
        : request.transformation_type === 'xslt' ? 'xml' : 'groovy';
      let nextQuery = query;
      let generated = '';
      let generatedInputs;
      let result;
      const maxAttempts = recover ? 3 : 1;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const text = await this._streamAiResponse(payload, nextQuery, token);
        if (this.aiError) break;
        if (!text.trim()) {
          this.aiError = 'The AI provider did not return a result.';
          break;
        }
        generated = this._extractCodeBlock(text, fence);
        if (!reverse) generatedInputs = this._withDetectedInputs(generated, request.inputs);
        if (!recover) break;

        let attemptUdf = request.udf;
        if (request.udf) {
          const detectedFromGenerated = this._detectGroovyUdfs(generated);
          const matching = detectedFromGenerated.find(u => u.name === request.udf.function) ?? detectedFromGenerated[0];
          if (matching) {
            const outputNames = matching.params.filter(p => p.isOutput).map(p => p.name);
            attemptUdf = {
              function: matching.name,
              args: request.udf.args,
              ...(outputNames.length > 1 ? { output_names: outputNames } : {}),
            };
          }
          payload.params.udf = attemptUdf;
        }
        payload.params.transform_script = generated;
        payload.params.inputs = this._serializeInputs(generatedInputs);
        result = await this.runTransform({
          ...request,
          transform_script: generated,
          inputs: generatedInputs,
          ...(attemptUdf ? { udf: attemptUdf } : {}),
        });
          const matches = !result.error && this._matchesExpectedOutput(result.output, expected, format) &&
            this._matchesExpectedOutputMetadata(result, expectedOutputMetadata);
          let detail;
          let diffReport = null;
          if (result.error) {
            detail = result.error;
            this.lastOutputDiff = null;
          } else if (matches) {
            detail = 'Output matches the expected result.';
            this.lastOutputDiff = null;
          } else {
            const outputDiff = this._matchesExpectedOutput(result.output, expected, format)
              ? { matches: true, total: 0, items: [] }
              : this._summarizeOutputDiff(result.output, expected, format);
            const metaItems = this._summarizeMetadataDiff(result, expectedOutputMetadata);
            const allItems = [...outputDiff.items, ...metaItems].slice(0, 10);
            const total = outputDiff.total + metaItems.length;
            diffReport = { matches: false, total, items: allItems };
            this.lastOutputDiff = diffReport;
            const summaryLines = allItems.map(item => `${item.path}: expected ${item.expected}, got ${item.actual}`);
            if (total > allItems.length) summaryLines.push(`...and ${total - allItems.length} more difference(s)`);
            detail = `Output differs from the expected result (${total} mismatch${total === 1 ? '' : 'es'}):\n${summaryLines.join('\n')}`;
          }
          this.thinkingSteps.push({ content: `Attempt ${attempt}/${maxAttempts}: ${detail}`, role: 'system' });
          this._scrollToBottom();
          if (matches || result.unavailable) break;

          const diffSection = diffReport?.items?.length
            ? `\nMismatches:\n${diffReport.items.map(i => `- ${i.path}: expected ${i.expected}, got ${i.actual}`).join('\n')}`
            : '';
          const feedback = result.error ? `Execution error: ${result.error}` :
            `Actual output:\n${result.output.slice(0, 8000)}${diffSection}\nActual headers:\n${JSON.stringify(result.headers ?? {})}` +
            `\nActual exchange properties:\n${JSON.stringify(result.exchangeProperties ?? {})}`;
          nextQuery = `${query}\n\nThe previous script did not match the expected output. Revise it using this execution feedback:\n${feedback}`;
        }

        if (generated) {
          if (reverse) {
            body.content = generated;
            this.switchInputTab(body.id);
            window.cmEditors.inputEditor.setValue(generated);
          } else {
            window.cmEditors.transformEditor.setValue(generated);
            this._syncDetectedInputs(generated);
          }
          if (!this.aiError) {
            this.thinkingSteps.push({ content: 'Generation complete!', role: 'system' });
            this._scrollToBottom();
            if (this.autoRunTransform) {
              this.showTransformResult(result ?? await this.runTransform({
                ...request,
                transform_script: reverse ? request.transform_script : generated,
                inputs: reverse ? request.inputs : generatedInputs,
              }));
            }
          }
        }
      } catch (err) {
        this.aiError = 'Network error: ' + err.message;
      } finally {
        this.isAiLoading = false;
      }
    },

    async _streamAiResponse(payload, query, token) {
      const sessionId = this.currentSessionId;
      const reader = await openStream(sessionId ? 'api/followup' : 'api/run', {
        ...payload,
        query,
        session_id: sessionId,
        params: { ...payload.params, prompt: query },
      }, token);
      let text = '';
      // Do not append a new attempt to the prior attempt's assistant message.
      const start = this.thinkingSteps.length;
      for await (const event of iterateSSE(reader)) {
        if (event.type === 'session_id' || event.type === 'done') {
          if (event.session_id) this.currentSessionId = event.session_id;
        } else if (event.type === 'delta' || event.type === 'reasoning_delta' || event.type === 'reasoning') {
          const content = event.content || '';
          const role = event.type === 'delta' ? 'assistant' : 'reasoning';
          if (role === 'assistant') text += content;
          else this.aiReasoning += content;
          const last = this.thinkingSteps.at(-1);
          if (this.thinkingSteps.length > start && last?.role === role) last.content += content;
          else this.thinkingSteps.push({ content, role });
        } else if (['status', 'execution_error', 'error'].includes(event.type)) {
          if (event.type === 'error') this.aiError = event.message;
          this.thinkingSteps.push({ content: `[${event.type}] ${event.message}`, role: 'system' });
        }
        this._scrollToBottom();
      }
      return text;
    },

    _matchesExpectedOutput(output, expected, format) {
      const normalize = value => value.replace(/\r\n/g, '\n').trim();
      if (format === 'JSON' || format === 'JAVA') {
        const stable = value => {
          if (Array.isArray(value)) return value.map(stable);
          if (value && typeof value === 'object') {
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
          }
          return value;
        };
        try {
          return JSON.stringify(stable(JSON.parse(output))) === JSON.stringify(stable(JSON.parse(expected)));
        } catch { return false; }
      }
      if (format === 'XML') {
        const parser = new DOMParser();
        const canonical = (element, inheritedSpace = false) => {
          const attrs = Array.from(element.attributes)
            .filter(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
            .map(attr => [attr.namespaceURI, attr.localName, attr.value]).sort();
          const nodes = Array.from(element.childNodes);
          const isText = node => node.nodeType === 3 || node.nodeType === 4;
          const space = element.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space');
          const preserveSpace = space ? space === 'preserve' : inheritedSpace;
          const ignoreIndent = !preserveSpace && element.children.length && !nodes.some(node => isText(node) && node.data.trim());
          const children = [];
          for (const node of nodes) {
            if (node.nodeType === 1) children.push(canonical(node, preserveSpace));
            else if (isText(node) && (!ignoreIndent || node.data.trim())) {
              if (typeof children.at(-1) === 'string') children[children.length - 1] += node.data;
              else children.push(node.data);
            }
          }
          return [element.namespaceURI, element.localName, attrs, children];
        };
        const docs = [output, expected].map(value => parser.parseFromString(normalize(value), 'application/xml'));
        if (docs.some(doc => doc.doctype || doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length)) return false;
        try {
          return JSON.stringify(canonical(docs[0].documentElement)) === JSON.stringify(canonical(docs[1].documentElement));
        } catch { return false; }
      }
      return normalize(output) === normalize(expected);
    },

    _matchesExpectedOutputMetadata(result, expected) {
      return ['headers', 'exchangeProperties'].every(role => {
        const actual = result[role] ?? {};
        return Object.entries(expected[role] ?? {}).every(([name, value]) => {
          if (!Object.prototype.hasOwnProperty.call(actual, name)) return false;
          if (this.outputMetadataFormats[role]?.[name] === 'JSON') {
            return typeof actual[name] === 'string' && this._matchesExpectedOutput(actual[name], value, 'JSON');
          }
          return this._sameOutputValue(actual[name], value);
        });
      });
    },

    _extractCodeBlock(text, language) {
      if (!text) return '';
      
      // Use Marked.js lexer for bulletproof code block extraction
      if (typeof marked !== 'undefined') {
        try {
          const tokens = marked.lexer(text);
          let genericFallback = null;
          let specificMatch = null;
          
          const isTargetLang = (lang) => {
            if (!lang) return false;
            const fence = lang.toLowerCase().trim();
            return fence === language || (language === 'xml' && (fence === 'xslt' || fence === 'xsl'));
          };

          for (const token of tokens) {
            if (token.type === 'code') {
              genericFallback = token.text; 
              if (isTargetLang(token.lang)) {
                specificMatch = token.text; 
              }
            }
          }
          
          if (specificMatch) return specificMatch.trim();
          if (genericFallback) return genericFallback.trim();
        } catch (e) {
          console.warn("Markdown parsing failed", e);
        }
      }

      // No regex fallback. If no code block found, or marked is missing, return raw text.
      return text.trim();
    },

    _scrollToBottom() {
      setTimeout(() => {
        const container = document.getElementById('chatScrollContainer');
        if (container) {
          container.scrollTop = container.scrollHeight;
        }
      }, 10);
    },

    getProviderToken() {
      if (this.aiProvider === 'copilot') {
        const user = JSON.parse(localStorage.getItem('oauth_user') || 'null');
        return localStorage.getItem('gh_pat') || (user && user.access_token) || '';
      }
      if (this.aiProvider === 'antigravity') return localStorage.getItem('antigravity_key') || '';
      if (this.aiProvider === 'claude') return localStorage.getItem('claude_key') || '';
      if (this.aiProvider === 'codex') return localStorage.getItem('codex_key') || '';
      return '';
    }
  };
}

// Global attach for appStore init
window.transformationMixin = transformationMixin;
