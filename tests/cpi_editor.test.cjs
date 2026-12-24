const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { deflateRawSync } = require('node:zlib');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'static', 'js', 'mixins', 'transformation.js'), 'utf8');
const examplesSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'static', 'js', 'lib', 'examples.js'), 'utf8');
const legacySource = fs.readFileSync(path.join(__dirname, '..', 'app', 'static', 'js', 'lib', 'legacy-trace-import.js'), 'utf8');

test('starter scripts provide executable pass-through examples in both modes', () => {
  const context = { window: {} };
  const mixin = vm.runInNewContext(source + '\ntransformationMixin()', context);
  const groovy = mixin.getTransformationPlaceholder('groovy');
  const xslt = mixin.getTransformationPlaceholder('xslt');
  assert.match(groovy, /def Message processData\(Message message\)/);
  assert.match(groovy, /message\.setBody\(body\)/);
  assert.match(xslt, /<xsl:template match="@\* \| node\(\)">/);
  assert.match(xslt, /<xsl:apply-templates select="@\* \| node\(\)"/);
  assert.doesNotMatch(groovy, /placeholder/i);
  assert.doesNotMatch(xslt, /placeholder/i);
});

const transferId = '12345678-1234-4234-8234-123456789abc';

function setup({ responses = [], generations = [], domParser, hash = '', legacyToken, basePath = '/' } = {}) {
  const cpiCalls = [], aiCalls = [];
  const bridgeMessages = [];
  let messageListener = null;
  const windowObject = {
    cmEditors: null,
    location: { origin: 'http://localhost:8080', hostname: 'localhost', pathname: basePath + (legacyToken ?? ''), search: '', hash },
    history: {
      replaceState(_state, _title, url) {
        const { pathname, search, hash } = new URL(url, windowObject.location.origin + windowObject.location.pathname);
        Object.assign(windowObject.location, { pathname, search, hash });
      },
    },
    crypto: { randomUUID: () => transferId },
    addEventListener(name, listener) {
      if (name === 'message') messageListener = listener;
    },
    removeEventListener(name, listener) {
      if (name === 'message' && messageListener === listener) messageListener = null;
    },
    dispatchMessage(data, origin = this.location.origin) {
      messageListener?.({ source: windowObject, origin, data });
    },
    postMessage(message, targetOrigin) {
      bridgeMessages.push(message);
      if (targetOrigin === this.location.origin) this.dispatchMessage(message);
    },
  };
  const editor = () => ({
    value: '',
    getValue() { return this.value; },
    setValue(value) { this.value = value; },
    setOption() {},
  });
  const inputEditor = editor(), transformEditor = editor(), outputEditor = editor();
  windowObject.cmEditors = { inputEditor, transformEditor, outputEditor };
  const context = {
    window: windowObject,
    document: { baseURI: windowObject.location.origin + basePath },
    URL, Blob, DecompressionStream, TextDecoder, atob,
    confirm: () => true,
    DOMParser: domParser ?? class {
      parseFromString() { return { documentElement: null }; }
    },
    async fetch(url, options) {
      cpiCalls.push({ url, body: JSON.parse(options.body) });
      const {status = 200, ...result} = responses.shift();
      return { ok: status === 200, status, json: async () => result };
    },
    async openStream(url, payload) {
      aiCalls.push({ url, payload: JSON.parse(JSON.stringify(payload)) });
      return generations.shift();
    },
    async *iterateSSE(text) {
      yield { type: 'delta', content: text };
      yield { type: 'done', session_id: 'fixture-session' };
    },
  };
  if (legacyToken !== undefined) vm.runInNewContext(legacySource, context);
  vm.runInNewContext(examplesSource, context);
  const mixin = vm.runInNewContext(source + '\ntransformationMixin()', context);
  mixin.getActiveToken = () => 'fixture-token';
  mixin._scrollToBottom = () => {};
  return {
    mixin, inputEditor, transformEditor, outputEditor, aiCalls, cpiCalls,
    windowObject, bridgeMessages,
  };
}

test('legacy path imports use the same Groovy inputs as Trace Bridge', async () => {
  const script = 'def processData(message) { message }';
  const json = '{"city":"Montréal"}';
  const xml = '<city>Montréal</city>';
  const text = 'city,country\nMontreal,CA\n' + 'x'.repeat(52_000);
  const collection = '{Engineering=[Alice, Charlie], Design=[{Name=Bob, Id=00123}]}';
  const captured = {
    body: collection,
    headers: { Record: json, Envelope: xml },
    properties: {
      Record: json, Envelope: xml, Rows: text, Collection: collection,
      Literal: '{Engineering=[Alice, Charlie]', Native: [{ name: 'Alice' }],
    },
  };
  const legacyToken = deflateRawSync(JSON.stringify({ input: captured, script: { code: script, function: 'processData' } }), { level: 0 })
    .toString('base64url');
  assert.ok(legacyToken.length > 64 * 1024);
  const basePath = '/agents/cpi-playground/';
  const { mixin, inputEditor, transformEditor, windowObject, cpiCalls, aiCalls, bridgeMessages } = setup({ legacyToken, basePath });
  assert.equal(windowObject.location.pathname, basePath);
  mixin.initCpiPlaygroundImportBridge();
  await mixin._importLegacyTrace();
  assert.equal(mixin.importNoticeIsError, false);
  assert.equal(transformEditor.getValue(), script);
  assert.deepEqual(JSON.parse(inputEditor.getValue()), {
    Engineering: ['Alice', 'Charlie'], Design: [{ Name: 'Bob', Id: '00123' }],
  });
  const request = mixin.getTransformRequest();
  const [payload, headers, properties] = mixin._serializeInputs(request.inputs);
  assert.equal(payload.format, 'JAVA');
  assert.deepEqual({ ...headers.formats }, { Record: 'JSON', Envelope: 'XML' });
  assert.deepEqual({ ...properties.formats }, {
    Record: 'JSON', Envelope: 'XML', Rows: 'TXT', Collection: 'JAVA', Literal: 'TXT', Native: 'JAVA',
  });
  assert.deepEqual(JSON.parse(properties.content), {
    Record: json, Envelope: xml, Rows: text,
    Collection: JSON.parse(payload.content), Literal: captured.properties.Literal, Native: [{ name: 'Alice' }],
  });
  assert.deepEqual([cpiCalls.length, aiCalls.length, bridgeMessages.length], [0, 0, 0]);
  inputEditor.setValue('edited');
  await mixin._importLegacyTrace();
  assert.equal(inputEditor.getValue(), 'edited');
});

test('legacy path imports preserve text payloads and warn about custom entry points', async () => {
  for (const [body, format] of [['[1,2]', 'JSON'], ['<body/>', 'XML'], ['a,b\n1,2', 'TXT']]) {
    const legacyToken = deflateRawSync(JSON.stringify({
      input: { body, headers: {}, properties: {} },
      script: { code: 'def transform(message) { message }', function: 'transform' },
    })).toString('base64url');
    const { mixin, inputEditor, windowObject } = setup({ legacyToken });
    await mixin._importLegacyTrace();
    assert.equal(windowObject.location.pathname, '/');
    assert.equal(mixin.inputs[0].format, format);
    assert.equal(inputEditor.getValue(), body);
    assert.match(mixin.importNotice, /runner calls processData/);
  }
});

test('invalid or oversized legacy tokens do not replace the editor inputs', async () => {
  const oversized = deflateRawSync(JSON.stringify('x'.repeat(5_000_000))).toString('base64url');
  const invalidShape = deflateRawSync(JSON.stringify({ input: { body: 'some text' }, script: 'not a record' })).toString('base64url');
  for (const [legacyToken, error] of [['A'.repeat(64), /invalid/i], [invalidShape, /invalid/i], [oversized, /5 MB/]]) {
    const { mixin, inputEditor } = setup({ legacyToken });
    mixin._refreshInputEditor();
    const original = inputEditor.getValue();
    await mixin._importLegacyTrace();
    assert.equal(mixin.importNoticeIsError, true);
    assert.match(mixin.importNotice, error);
    assert.equal(inputEditor.getValue(), original);
  }
});

test('Groovy detects literal names without overwriting payload or the selected value', () => {
  const { mixin, inputEditor, transformEditor } = setup();
  mixin.inputs.push({ id: 'headers', role: 'headers', entries: [
    { name: 'Destination', format: 'TXT', content: 'existing' },
    { name: 'manual', format: 'JSON', content: 'false' },
  ] });
  mixin.switchInputTab('headers');
  inputEditor.setValue('keep this edit');
  transformEditor.setValue(`
    def Message processData(Message msg) {
      msg.getHeader("Destination", String)
      msg.getHeader("X-Region", String.class)
      msg.getHeaders().get('X-Region')
      msg.getHeaders()['FromMap']
      msg.getProperty('CorrelationId')
      msg.properties.tenant
      msg.getProperties().get("sap.region")
      // msg.getHeader("Comment", String)
      /* msg.getProperty("Comment") */
      def note = "msg.getProperty('Example')"
      msg.getHeader(dynamicName, String)
      msg.getProperty("tenant-\${dynamicName}")
      msg.headers.written = "not an input"
      return msg
    }
  `);

  const { inputs } = mixin.getTransformRequest();
  assert.equal(mixin.activeInputId, 'headers');
  assert.equal(inputs.find(input => input.role === 'payload').content, '{\n  "message": "Hello World"\n}');
  assert.equal(inputEditor.getValue(), 'keep this edit');
  const serialized = mixin._serializeInputs(inputs);
  assert.deepEqual(JSON.parse(serialized.find(input => input.role === 'headers').content),
    { Destination: 'keep this edit', manual: 'false', 'X-Region': 'sample-X-Region', FromMap: 'sample-FromMap' });
  assert.deepEqual(JSON.parse(serialized.find(input => input.role === 'exchangeProperties').content),
    { CorrelationId: 'sample-CorrelationId', tenant: 'sample-tenant', 'sap.region': 'sample-sap.region' });
});

test('Groovy detects metadata reads through arbitrarily named header and property maps', () => {
  const { mixin, transformEditor } = setup();
  transformEditor.setValue(`
    def Message processData(Message message) {
      def headers = message.getHeaders()
      def senderSystem = headers.get("SenderSystem") ?: "UNKNOWN_SENDER"

      def properties = message.getProperties()
      def transactionId = properties.get("TransactionID") ?: "NO_TXN_ID"

      message.setBody(senderSystem + ":" + transactionId)
      return message
    }
  `);

  const { inputs } = mixin.getTransformRequest();
  assert.deepEqual(JSON.parse(mixin._serializeInputs(inputs)
    .find(input => input.role === 'headers').content), { SenderSystem: 'sample-SenderSystem' });
  assert.deepEqual(JSON.parse(mixin._serializeInputs(inputs)
    .find(input => input.role === 'exchangeProperties').content), { TransactionID: 'sample-TransactionID' });
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.equal(mixin.getInputCount('exchangeProperties'), 1);
});

test('Groovy replaces stale detected names and keeps manual values and edits to surviving names', () => {
  const { mixin, inputEditor, transformEditor } = setup();
  mixin.newInputType = 'headers';
  mixin.newInputIdentifier = 'manual';
  mixin.confirmAddInput();
  inputEditor.setValue('manual value');
  mixin._saveInputEditor();
  transformEditor.setValue(`message.getHeader('old', String)
    message.getHeader('count', Integer)
    message.getProperty('OrderID')`);
  mixin.getTransformRequest();
  mixin.selectMetadataEntry('old');
  inputEditor.setValue('old edit');
  mixin._saveInputEditor();
  mixin.selectMetadataEntry('count');
  assert.equal(inputEditor.getValue(), '1');
  assert.equal(mixin.activeMetadataEntry().format, 'JAVA');
  inputEditor.setValue('7');
  mixin._saveInputEditor();
  mixin.selectMetadataEntry('old');

  transformEditor.setValue(`message.getHeader('new', String)
    message.getHeader('count', Integer)`);
  const { inputs } = mixin.getTransformRequest();

  assert.deepEqual(inputs.map(input => input.role).join(','), 'payload,headers');
  assert.deepEqual(JSON.parse(mixin._serializeInputs(inputs)[1].content),
    { manual: 'manual value', count: 7, new: 'sample-new' });
  assert.equal(mixin.activeMetadataEntry().name, 'manual');
  assert.equal(inputEditor.getValue(), 'manual value');

  transformEditor.setValue(`message.getProperty('CustomerID')`);
  mixin.getTransformRequest();
  mixin.switchInputTab('exchangeProperties');
  assert.equal(inputEditor.getValue(), 'sample-CustomerID');
  transformEditor.setValue('');
  mixin.getTransformRequest();
  assert.equal(mixin.activeInputId, 'payload');
});

test('Input tabs count all configured metadata, including manual entries', () => {
  const { mixin, transformEditor } = setup();
  mixin.switchInputRole('headers');
  assert.equal(mixin.activeInput().role, 'headers');
  assert.equal(mixin.activeInput().entries.length, 0);

  mixin.switchInputRole('exchangeProperties');
  assert.equal(mixin.activeInput().role, 'exchangeProperties');
  transformEditor.setValue(`message.getHeader('X-Region', String)
    message.getHeader('X-Source', String)
    message.getProperty('OrderID')`);
  mixin.getTransformRequest();

  assert.equal(mixin.getInputCount('headers'), 2);
  assert.equal(mixin.getInputCount('exchangeProperties'), 1);
  transformEditor.setValue(`message.getHeader('X-Region', String)`);
  mixin.getTransformRequest();
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.equal(mixin.getInputCount('exchangeProperties'), 0);
});

test('Manual metadata is counted, sent to AI, and retained after script edits', async () => {
  const { mixin, inputEditor, transformEditor, aiCalls } = setup({
    generations: ['def Message processData(Message message) { return message }'],
  });
  mixin.newInputType = 'headers';
  mixin.newInputIdentifier = 'ManualHeader';
  mixin.confirmAddInput();
  inputEditor.setValue('manual-header-value');
  mixin._saveInputEditor();
  mixin.newInputType = 'exchangeProperties';
  mixin.newInputIdentifier = 'ManualProperty';
  mixin.confirmAddInput();
  inputEditor.setValue('manual-property-value');
  mixin._saveInputEditor();

  transformEditor.setValue(`
    message.getHeader('DetectedHeader', String)
    message.getProperty('DetectedProperty')
  `);
  mixin.aiPrompt = 'Use the supplied message metadata';
  mixin.autoRunTransform = false;
  mixin.getTransformRequest();
  assert.equal(mixin.getInputCount('headers'), 2);
  assert.equal(mixin.getInputCount('exchangeProperties'), 2);

  await mixin.submitAiPrompt();

  const params = aiCalls[0].payload.params;
  assert.deepEqual(JSON.parse(params.inputs.find(input => input.role === 'headers').content), {
    ManualHeader: 'manual-header-value',
    DetectedHeader: 'sample-DetectedHeader',
  });
  assert.deepEqual(JSON.parse(params.inputs.find(input => input.role === 'exchangeProperties').content), {
    ManualProperty: 'manual-property-value',
    DetectedProperty: 'sample-DetectedProperty',
  });
  assert.deepEqual(JSON.parse(mixin._serializeInputs(mixin.inputs)
    .find(input => input.role === 'headers').content), { ManualHeader: 'manual-header-value' });
  assert.deepEqual(JSON.parse(mixin._serializeInputs(mixin.inputs)
    .find(input => input.role === 'exchangeProperties').content), { ManualProperty: 'manual-property-value' });
});

test('Groovy output metadata tabs count configured header and exchange property values', () => {
  const { mixin } = setup();
  mixin.outputResult.headers = { Processed: true, 'X-Region': 'EMEA' };
  mixin.outputResult.exchangeProperties = { TransactionID: 'TX-1' };

  assert.equal(mixin.getOutputMetadataCount('headers'), 2);
  assert.equal(mixin.getOutputMetadataCount('exchangeProperties'), 1);
  const template = fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'index.html'), 'utf8');
  assert.match(template, /aria-label="Output headers">[\s\S]*?getOutputMetadataCount\('headers'\)/);
  assert.match(template, /aria-label="Output exchange properties">[\s\S]*?getOutputMetadataCount\('exchangeProperties'\)/);
});

test('XSLT parameters are grouped under one tab and all configured params are counted', () => {
  const { mixin, inputEditor } = setup();
  mixin.setTransformationType('xslt');
  mixin.inputs.push(
    { id: 'region', role: 'xsltParam', format: 'TXT', content: 'EMEA', detected: true },
    { id: 'currency', role: 'xsltParam', format: 'TXT', content: 'EUR', detected: true },
    { id: 'manual', role: 'xsltParam', format: 'TXT', content: 'custom' },
  );

  assert.equal(mixin.getInputCount('xsltParam'), 3);
  mixin.switchInputRole('xsltParam');
  assert.equal(mixin.activeInputId, 'region');
  mixin.switchInputTab('currency');
  assert.equal(inputEditor.getValue(), 'EUR');
});

test('the local import simulator sends Groovy context through the validated message bridge', () => {
  const { mixin, inputEditor, transformEditor, windowObject, bridgeMessages } = setup();
  mixin.initCpiPlaygroundImportBridge();
  assert.equal(bridgeMessages.length, 0);
  assert.equal(typeof windowObject.cpiPlaygroundTestImport, 'function');

  windowObject.cpiPlaygroundTestImport();
  assert.equal(bridgeMessages[0].type, 'ready');
  assert.equal(bridgeMessages[0].transferId, transferId);

  const expectedScript = `def Message processData(Message message) {
    message.getHeader('OrderID', String)
    message.getProperty('Region')
    return message
}`;
  assert.equal(mixin.transformationType, 'groovy');
  assert.equal(transformEditor.getValue(), expectedScript);
  assert.equal(inputEditor.getValue(), '{"order":{"id":"ORD-1001"}}');
  assert.equal(mixin.importNoticeIsError, false);
  assert.match(mixin.importNotice, /Review the script and inputs/);
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.equal(mixin.getInputCount('exchangeProperties'), 1);
  assert.equal(bridgeMessages.at(-1).type, 'import-result');
  assert.equal(bridgeMessages.at(-1).ok, true);
  assert.equal(windowObject.location.hash, '');

  mixin.switchInputRole('headers');
  assert.equal(inputEditor.getValue(), 'ORD-1001');
  mixin.switchInputRole('exchangeProperties');
  assert.equal(inputEditor.getValue(), 'EMEA');
});

test('imported Java-style Maps and Lists become JSON editor values and native Groovy inputs', () => {
  const { mixin, inputEditor, windowObject } = setup();
  mixin.initCpiPlaygroundImportBridge();
  const quoteObj = new Map([
    ['Id', 'Q-100'],
    ['Bill_To_Name__r', new Map([['Name', 'Example Account']])],
    ['LineItems', [
      new Map([['Product', 'A'], ['Quantity', 2]]),
      new Map([['Product', 'B'], ['Quantity', 1]]),
    ]],
  ]);
  windowObject.cpiPlaygroundTestImport({
    transformationType: 'groovy',
    script: 'def Message processData(Message message) { return message }',
    payload: { format: 'JSON', content: '{"order":"Q-100"}' },
    exchangeProperties: [{ name: 'quoteObj', content: quoteObj }],
    headers: [{ name: 'X-Context', value: { flags: ['ready', 'quoted'] } }],
  });

  assert.equal(mixin.importNoticeIsError, false);
  mixin.switchInputRole('exchangeProperties');
  assert.deepEqual(JSON.parse(inputEditor.getValue()), {
    Id: 'Q-100',
    Bill_To_Name__r: { Name: 'Example Account' },
    LineItems: [
      { Product: 'A', Quantity: 2 },
      { Product: 'B', Quantity: 1 },
    ],
  });
  const serialized = mixin._serializeInputs(mixin.inputs);
  assert.equal(serialized.find(input => input.role === 'exchangeProperties').formats.quoteObj, 'JAVA');
  assert.deepEqual(JSON.parse(serialized.find(input => input.role === 'exchangeProperties').content), {
    quoteObj: {
      Id: 'Q-100',
      Bill_To_Name__r: { Name: 'Example Account' },
      LineItems: [
        { Product: 'A', Quantity: 2 },
        { Product: 'B', Quantity: 1 },
      ],
    },
  });
  assert.deepEqual(JSON.parse(serialized.find(input => input.role === 'headers').content), {
    'X-Context': '{"flags":["ready","quoted"]}',
  });
});

test('XSLT context imports the XML payload, stylesheet, and trace parameters', () => {
  let stylesheetDefault = 'default';
  const namespace = 'http://www.w3.org/1999/XSL/Transform';
  const domParser = class {
    parseFromString() {
      const param = {
        namespaceURI: namespace,
        localName: 'param',
        children: [],
        textContent: '',
        getAttribute(name) {
          return name === 'name' ? 'region' :
            name === 'select' ? `'${stylesheetDefault}'` : '';
        },
      };
      return {
        documentElement: {
          namespaceURI: namespace,
          localName: 'stylesheet',
          children: [param],
          lookupNamespaceURI: () => null,
        },
        getElementsByTagNameNS: () => [],
      };
    }
  };
  const { mixin, inputEditor, transformEditor, windowObject } = setup({ domParser });
  mixin.initCpiPlaygroundImportBridge();
  const script = '<xsl:stylesheet version="1.0"/>';
  windowObject.cpiPlaygroundTestImport({
    transformationType: 'xslt',
    script,
    payload: { format: 'XML', content: '<order><id>ORD-7</id></order>' },
    xsltParams: [
      { name: 'region', format: 'TXT', content: 'APAC' },
      { name: 'context', format: 'XML', content: '<region>APAC</region>' },
    ],
  });

  assert.equal(mixin.transformationType, 'xslt');
  assert.equal(transformEditor.getValue(), script);
  assert.equal(inputEditor.getValue(), '<order><id>ORD-7</id></order>');
  assert.equal(mixin.getInputCount('xsltParam'), 2);
  assert.equal(JSON.stringify(mixin.inputs.filter(input => input.role === 'xsltParam').map(input =>
    [input.id, input.format, input.content, input.source])),
  JSON.stringify([['region', 'TXT', 'APAC', 'trace'], ['context', 'XML', '<region>APAC</region>', 'trace']]));
  mixin.switchInputRole('xsltParam');
  assert.equal(inputEditor.getValue(), 'APAC');
  mixin.switchInputTab('context');
  assert.equal(inputEditor.getValue(), '<region>APAC</region>');
  const request = mixin.getTransformRequest();
  assert.equal(mixin._serializeInputs(request.inputs).find(input => input.id === 'region').content, 'APAC');

  stylesheetDefault = 'changed-default';
  mixin.inputs = mixin._withDetectedInputs(`${script} `, mixin.inputs);
  assert.equal(mixin.inputs.find(input => input.id === 'region').content, 'APAC');
});

test('only the matching import tab accepts the trace, and only once', () => {
  const { mixin, inputEditor, windowObject, bridgeMessages } = setup({ hash: `#cpi-import=${transferId}` });
  const normalTab = setup();
  normalTab.mixin.initCpiPlaygroundImportBridge();
  mixin._refreshInputEditor();
  mixin.initCpiPlaygroundImportBridge();
  const message = {
    channel: 'cpi-playground',
    type: 'import-context',
    version: 1,
    transferId,
    context: {
      transformationType: 'groovy',
      script: '',
      payload: { format: 'JSON', content: '{"safe":true}' },
    },
  };
  normalTab.windowObject.dispatchMessage(message);
  assert.equal(normalTab.mixin.importNotice, '');
  windowObject.dispatchMessage(message, 'https://untrusted.example');
  windowObject.dispatchMessage({ ...message, transferId: 'wrong-id' });
  assert.equal(inputEditor.getValue(), '{\n  "message": "Hello World"\n}');
  assert.equal(mixin.importNotice, '');
  assert.equal(bridgeMessages.length, 1);

  windowObject.dispatchMessage({ ...message, type: 'ready-request' });
  assert.equal(bridgeMessages.at(-1).type, 'ready');
  assert.equal(bridgeMessages.at(-1).transferId, transferId);
  windowObject.dispatchMessage({ ...message, context: {
      ...message.context,
      payload: { format: 'HTML', content: '<script/>' },
  } });
  assert.equal(inputEditor.getValue(), '{\n  "message": "Hello World"\n}');
  assert.equal(mixin.importNoticeIsError, true);
  assert.match(mixin.importNotice, /Unsupported GROOVY payload format/);
  windowObject.dispatchMessage(message);
  assert.equal(inputEditor.getValue(), '{"safe":true}');
  assert.equal(bridgeMessages.at(-1).ok, true);
  inputEditor.setValue('edited after import');
  windowObject.dispatchMessage(message);
  assert.equal(inputEditor.getValue(), 'edited after import');
});

test('Invalid JSON identifies the specific entry and does not send a transformation request', async () => {
  const { mixin, inputEditor, transformEditor, outputEditor, cpiCalls } = setup();
  mixin.inputs.push({ id: 'headers', role: 'headers', entries: [
    { name: 'Details', format: 'JSON', content: '' },
  ] });
  mixin.switchInputTab('headers');
  inputEditor.setValue('{ "inProgress":');
  transformEditor.setValue(`message.getHeader('Region', String)`);

  await mixin.executeTransform();

  assert.equal(cpiCalls.length, 0);
  assert.match(outputEditor.getValue(), /Invalid JSON for header "Details"/);
  assert.equal(inputEditor.getValue(), '{ "inProgress":');
  assert.equal(mixin.activeInput().entries[1].name, 'Region');
});

test('Groovy sends independently formatted values over the existing metadata API contract', async () => {
  const { mixin, inputEditor, transformEditor, cpiCalls } = setup({ responses: [{ output: 'ok' }] });
  mixin.newInputType = 'exchangeProperties';
  mixin.newInputIdentifier = 'Details';
  mixin.confirmAddInput();
  mixin.changeActiveFormat('JSON');
  inputEditor.setValue('{"count":3}');
  mixin.getTransformRequest();
  mixin.newInputIdentifier = 'Rows';
  mixin.confirmAddInput();
  mixin.changeActiveFormat('CSV');
  assert.equal(mixin.activeMetadataEntry().format, 'TXT');
  inputEditor.setValue('a,b\n1,2');
  transformEditor.setValue(`message.getHeader('OrderID', String)`);
  mixin.getTransformRequest();
  mixin.switchInputTab('headers');
  inputEditor.setValue('00123');

  await mixin.executeTransform();

  const { inputs } = cpiCalls[0].body;
  assert.deepEqual(JSON.parse(inputs.find(input => input.role === 'exchangeProperties').content),
    { Details: '{"count":3}', Rows: 'a,b\n1,2' });
  assert.deepEqual(JSON.parse(inputs.find(input => input.role === 'headers').content), { OrderID: '00123' });
  mixin.switchInputTab('exchangeProperties');
  assert.equal(inputEditor.getValue(), 'a,b\n1,2');
  assert.equal(mixin.inputFilename(), 'Rows.txt');
  mixin.selectMetadataEntry('Details');
  assert.equal(inputEditor.getValue(), '{"count":3}');
  assert.equal(mixin.activeMetadataEntry().format, 'JSON');
  assert.equal(mixin.detectFormat('sku,count\nA,1'), 'TXT');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'index.html'), 'utf8'),
    /<option value="CSV">CSV<\/option>/);
  mixin.removeMetadataEntry();
  assert.equal(mixin.activeMetadataEntry().name, 'Rows');
  assert.equal(inputEditor.getValue(), 'a,b\n1,2');
});

test('Java format keeps JSON in the editor and serializes native Groovy payload and metadata values', () => {
  const { mixin, outputEditor } = setup();
  mixin.inputs[0].format = 'JAVA';
  mixin.inputs[0].content = '{"id":"Q-100"}';
  mixin.inputs.push({
    id: 'exchangeProperties',
    role: 'exchangeProperties',
    entries: [{
      name: 'quoteObj',
      format: 'JAVA',
      content: '{"LineItems":[{"Product":"A"}]}',
    }],
  });
  mixin.outputFormat = 'JAVA';

  const request = mixin.getTransformRequest();
  assert.equal(request.output_format, 'JAVA');
  assert.equal(request.inputs.find(input => input.role === 'payload').format, 'JAVA');
  assert.deepEqual(JSON.parse(mixin._serializeInputs(request.inputs)
    .find(input => input.role === 'exchangeProperties').content), {
    quoteObj: { LineItems: [{ Product: 'A' }] },
  });

  mixin.showTransformResult({
    output: '{"LineItems":[{"Product":"A"}]}',
    outputFormat: 'JAVA',
    headers: {},
    exchangeProperties: { quoteObj: { LineItems: [{ Product: 'A' }] } },
  });
  assert.equal(mixin.outputFormat, 'JAVA');
  assert.deepEqual(JSON.parse(outputEditor.getValue()), { LineItems: [{ Product: 'A' }] });
  const template = fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'index.html'), 'utf8');
  assert.match(template, /title="Select Input Format">[\s\S]*?<option value="JAVA">Java<\/option>/);
  assert.match(template, /aria-label="Value format"[\s\S]*?<option value="JAVA">Java<\/option>/);
  assert.match(template, /title="Output Format">[\s\S]*?<option value="JAVA">Java<\/option>/);
  assert.match(template, /aria-label="Expected output metadata format"[\s\S]*?<option value="JAVA">Java<\/option>/);

  mixin.activeOutputTab = 'exchangeProperties';
  mixin.activeOutputEntry.exchangeProperties = 'quoteObj';
  mixin.outputMetadataFormats.exchangeProperties.quoteObj = 'JAVA';
  mixin._renderOutputTab();
  assert.equal(mixin.outputMetadataFormat(), 'JAVA');
  assert.deepEqual(mixin._serializeExpectedOutputMetadata().exchangeProperties.quoteObj, {
    LineItems: [{ Product: 'A' }],
  });
});

test('Groovy output formats follow the returned payload and metadata values', async () => {
  const { mixin, outputEditor } = setup({
    responses: [{
      output: '<result/>',
      headers: { 'X-Result': { accepted: true } },
      exchangeProperties: {
        quoteObj: { LineItems: [{ Product: 'A' }] },
        jsonObj: '{"status":"ok"}',
        javaText: 'hello',
        xmlResult: '<item/>',
        delimitedText: 'sku,count\nA,1',
        textResult: 'plain text',
      },
    }],
  });
  mixin.inputs.push({
    id: 'exchangeProperties',
    role: 'exchangeProperties',
    entries: [
      { name: 'quoteObj', format: 'JAVA', content: '{"LineItems":[]}' },
      { name: 'jsonObj', format: 'JSON', content: '{"status":"ok"}' },
      { name: 'javaText', format: 'JAVA', content: '"hello"' },
      { name: 'xmlResult', format: 'XML', content: '<item/>' },
      { name: 'delimitedText', format: 'TXT', content: 'sku,count\nA,1' },
      { name: 'textResult', format: 'TXT', content: 'plain text' },
    ],
  });

  mixin.showTransformResult(await mixin.runTransform(mixin.getTransformRequest()));
  assert.equal(mixin.outputFormat, 'XML');
  assert.equal(outputEditor.getValue(), '<result/>');
  assert.equal(mixin.groovyOutputFormat, 'XML');

  mixin.selectOutputTab('headers');
  assert.equal(mixin.outputMetadataFormat(), 'JAVA');
  assert.equal(outputEditor.getValue(), '{\n  "accepted": true\n}');
  mixin.selectOutputTab('exchangeProperties');
  assert.equal(mixin.outputMetadataFormat(), 'JAVA');
  mixin.selectOutputEntry('jsonObj');
  assert.equal(mixin.outputMetadataFormat(), 'JSON');
  assert.equal(outputEditor.getValue(), '{"status":"ok"}');
  mixin.selectOutputEntry('javaText');
  assert.equal(mixin.outputMetadataFormat(), 'JAVA');
  assert.equal(outputEditor.getValue(), '"hello"');
  mixin.selectOutputEntry('xmlResult');
  assert.equal(mixin.outputMetadataFormat(), 'XML');
  assert.equal(outputEditor.getValue(), '<item/>');
  mixin.selectOutputEntry('delimitedText');
  assert.equal(mixin.outputMetadataFormat(), 'TXT');
  assert.equal(outputEditor.getValue(), 'sku,count\nA,1');
  mixin.selectOutputEntry('textResult');
  assert.equal(mixin.outputMetadataFormat(), 'TXT');
  assert.equal(outputEditor.getValue(), 'plain text');

  for (const [format, output] of [
    ['JSON', '{"id":1}'],
    ['XML', '<item/>'],
    ['TXT', 'sku,count\nA,1'],
    ['TXT', 'plain text'],
  ]) {
    mixin.showTransformResult({ output, headers: {}, exchangeProperties: {} });
    assert.equal(mixin.outputFormat, format);
  }
  mixin.showTransformResult({ output: '{"id":1}', outputFormat: 'JAVA', headers: {}, exchangeProperties: {} });
  assert.equal(mixin.outputFormat, 'JAVA');
  const payload = mixin.inputs.find(input => input.role === 'payload');
  payload.format = 'TXT';
  payload.content = '<literal text>';
  mixin.showTransformResult({ output: '<literal text>', headers: {}, exchangeProperties: {} });
  assert.equal(mixin.outputFormat, 'TXT');
  mixin.showTransformResult({ output: '<actualXml/>', headers: {}, exchangeProperties: {} });
  assert.equal(mixin.outputFormat, 'XML');
});

test('Groovy sends per-entry labels and uses the API formats without re-detecting them', async () => {
  const { mixin, cpiCalls, outputEditor } = setup({
    responses: [{
      output: '<literal/>',
      outputFormat: 'TXT',
      headers: { Note: 'Hello, world' },
      headerFormats: { Note: 'TXT' },
      exchangeProperties: { Object: '{"a":1}', JsonText: '{"b":2}', Scalar: 'hello' },
      exchangePropertyFormats: { Object: 'JSON', JsonText: 'JSON', Scalar: 'JAVA' },
    }],
  });
  mixin.inputs.push({
    id: 'exchangeProperties', role: 'exchangeProperties',
    entries: [
      { name: 'Object', format: 'JSON', content: '{"a":1}' },
      { name: 'Scalar', format: 'JAVA', content: '"hello"' },
    ],
  });

  await mixin.executeTransform();
  const properties = cpiCalls[0].body.inputs.find(input => input.role === 'exchangeProperties');
  assert.deepEqual(properties.formats, { Object: 'JSON', Scalar: 'JAVA' });
  assert.deepEqual(JSON.parse(properties.content), { Object: '{"a":1}', Scalar: 'hello' });
  assert.equal(mixin.outputFormat, 'TXT');
  mixin.selectOutputTab('headers');
  assert.equal(mixin.outputMetadataFormat(), 'TXT');
  mixin.selectOutputTab('exchangeProperties');
  assert.equal(mixin.outputMetadataFormat(), 'JSON');
  mixin.selectOutputEntry('JsonText');
  assert.equal(outputEditor.getValue(), '{"b":2}');
  mixin.selectOutputEntry('Scalar');
  assert.equal(mixin.outputMetadataFormat(), 'JAVA');
  assert.equal(outputEditor.getValue(), '"hello"');
  mixin.selectOutputEntry('Object');
  mixin.selectOutputEntry('Scalar');
  assert.equal(outputEditor.getValue(), '"hello"');
});

test('Groovy output selects individual headers and exchange properties from dropdown data', async () => {
  const { mixin, outputEditor, aiCalls } = setup({
    responses: [{
      output: '{"id":"ORD-1"}',
      headers: { 'X-Processed': true, 'X-Region': 'EMEA' },
      exchangeProperties: { Region: 'EMEA', OrderID: 'ORD-1' },
    }],
    generations: ['def Message processData(Message message) { return message }'],
  });

  await mixin.executeTransform();
  assert.equal(outputEditor.getValue(), '{"id":"ORD-1"}');

  mixin.selectOutputTab('headers');
  assert.equal(mixin.activeOutputEntry.headers, 'X-Processed');
  assert.equal(outputEditor.getValue(), 'true');
  mixin.selectOutputEntry('X-Region');
  assert.equal(outputEditor.getValue(), 'EMEA');
  mixin.selectOutputTab('exchangeProperties');
  assert.equal(mixin.activeOutputEntry.exchangeProperties, 'Region');
  assert.equal(outputEditor.getValue(), 'EMEA');
  mixin.selectOutputEntry('OrderID');
  assert.equal(outputEditor.getValue(), 'ORD-1');
  assert.equal(mixin.outputFilename(), 'OrderID.txt');

  mixin.aiPrompt = 'Keep the expected payload';
  mixin.agentAutoRecover = false;
  mixin.autoRunTransform = false;
  await mixin.submitAiPrompt();
  assert.equal(aiCalls[0].payload.params.expected_output, '{"id":"ORD-1"}');

  mixin.selectOutputTab('payload');
  assert.equal(outputEditor.getValue(), '{"id":"ORD-1"}');
});

test('AI expected-output generation sends input and expected output metadata as JSON', async () => {
  const { mixin, inputEditor, outputEditor, aiCalls } = setup({
    generations: ['def Message processData(Message message) { return message }'],
  });
  mixin.inputs[0].content = '{"id":"ORD-1"}';
  mixin.inputs.push(
    { id: 'headers', role: 'headers', entries: [
      { name: 'X-Source', format: 'TXT', content: 'CPI' },
    ] },
    { id: 'exchangeProperties', role: 'exchangeProperties', entries: [
      { name: 'OrderID', format: 'JSON', content: '"ORD-1"' },
    ] },
  );
  mixin._refreshInputEditor();
  outputEditor.setValue('{"processed":true}');
  mixin.selectOutputTab('headers');
  mixin.newOutputMetadataName = 'X-Processed';
  mixin.addOutputMetadata();
  mixin.changeOutputMetadataFormat('JSON');
  outputEditor.setValue('true');
  mixin.selectOutputTab('exchangeProperties');
  mixin.newOutputMetadataName = 'ProcessingRegion';
  mixin.addOutputMetadata();
  outputEditor.setValue('EMEA');
  mixin.selectOutputEntry('ProcessingRegion');

  mixin.aiPrompt = 'Map the order and retain the metadata';
  mixin.agentAutoRecover = false;
  mixin.autoRunTransform = false;
  mixin.selectedModel = 'gpt-6-luna';
  mixin.selectedReasoningEffort = 'medium';

  await mixin.submitAiPrompt();

  const params = aiCalls[0].payload.params;
  assert.equal(aiCalls[0].payload.model, 'gpt-6-luna');
  assert.equal(aiCalls[0].payload.reasoning_effort, 'medium');
  assert.equal(params.expected_output, '{"processed":true}');
  assert.deepEqual(JSON.parse(params.inputs.find(input => input.role === 'headers').content),
    { 'X-Source': 'CPI' });
  assert.deepEqual(JSON.parse(params.inputs.find(input => input.role === 'exchangeProperties').content),
    { OrderID: '"ORD-1"' });
  assert.deepEqual(params.expected_headers, { 'X-Processed': 'true' });
  assert.deepEqual(params.expected_exchange_properties, { ProcessingRegion: 'EMEA' });
  assert.equal(params.expected_output, '{"processed":true}');
  assert.equal(mixin._matchesExpectedOutputMetadata({
    headers: { 'X-Processed': ' true ' },
    exchangeProperties: { ProcessingRegion: 'EMEA' },
  }, {
    headers: { 'X-Processed': 'true' },
    exchangeProperties: { ProcessingRegion: 'EMEA' },
  }), true);
  assert.equal(mixin._matchesExpectedOutputMetadata({
    headers: { 'X-Processed': true },
    exchangeProperties: { ProcessingRegion: 'EMEA' },
  }, {
    headers: { 'X-Processed': 'true' },
    exchangeProperties: { ProcessingRegion: 'EMEA' },
  }), false);
});

test('XSLT expected-output generation sends XML context with GPT-6 Luna and medium reasoning', async () => {
  const { mixin, inputEditor, outputEditor, aiCalls } = setup({
    generations: ['<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"/>'],
  });
  mixin.setTransformationType('xslt');
  inputEditor.setValue('<order><id>ORD-1</id></order>');
  outputEditor.setValue('<result><id>ORD-1</id></result>');
  mixin.aiPrompt = 'Transform the order XML';
  mixin.autoRunTransform = false;
  mixin.selectedModel = 'gpt-6-luna';
  mixin.selectedReasoningEffort = 'medium';

  await mixin.submitAiPrompt();

  const request = aiCalls[0].payload;
  assert.equal(request.model, 'gpt-6-luna');
  assert.equal(request.reasoning_effort, 'medium');
  assert.equal(request.feature, 'cpi_generate_transform_from_expected');
  assert.equal(request.params.transformation_type, 'xslt');
  assert.equal(request.params.inputs[0].format, 'XML');
  assert.equal(request.params.inputs[0].content, '<order><id>ORD-1</id></order>');
  assert.equal(request.params.expected_output, '<result><id>ORD-1</id></result>');
  assert.equal(request.params.output_format, 'XML');
});

test('Auto Recover compares expected Groovy output metadata as well as payload', async () => {
  const { mixin, outputEditor, aiCalls, cpiCalls } = setup({
    responses: [
      { output: '{"processed":true}', headers: { 'X-Processed': { ok: true } } },
      { output: '{"processed":true}', headers: { 'X-Processed': '{ "ok": true }' } },
    ],
    generations: [
      "message.setHeader('X-Processed', [ok: true])",
      `message.setHeader('X-Processed', '{"ok":true}')`,
    ],
  });
  outputEditor.setValue('{"processed":true}');
  mixin.selectOutputTab('headers');
  mixin.newOutputMetadataName = 'X-Processed';
  mixin.addOutputMetadata();
  mixin.changeOutputMetadataFormat('JSON');
  outputEditor.setValue('{"ok":true}');
  mixin.aiPrompt = 'Set the processed header';
  mixin.autoRunTransform = true;

  await mixin.submitAiPrompt();

  assert.equal(aiCalls.length, 2);
  assert.match(aiCalls[1].payload.query, /Actual headers:\n\{"X-Processed":\{"ok":true\}\}/);
  assert.equal(cpiCalls.length, 2);
  assert.equal(outputEditor.getValue(), '{"processed":true}');
  assert.equal(mixin.outputResult.headers['X-Processed'], '{ "ok": true }');
});

test('Transform sends current XSLT XML parameter and uses the API output', async () => {
  const { mixin, inputEditor, transformEditor, outputEditor, cpiCalls } = setup({
    responses: [{ output: '<out/>' }],
  });
  mixin.setTransformationType('xslt');
  mixin.inputs.push({ id: 'extra', role: 'xsltParam', format: 'XML', content: '<old/>' });
  mixin.switchInputTab('extra');
  inputEditor.setValue('<new/>');
  transformEditor.setValue('<xsl:stylesheet/>');

  await mixin.executeTransform();

  assert.equal(cpiCalls[0].url, 'api/cpi/transform');
  assert.equal(cpiCalls[0].body.transformation_type, 'xslt');
  assert.deepEqual(cpiCalls[0].body.inputs[1], { id: 'extra', role: 'xsltParam', format: 'XML', content: '<new/>' });
  assert.equal(outputEditor.getValue(), '<out/>');
});

test('Auto Recover retries a mismatch in the same AI session and reuses the successful output', async () => {
  const corrected = "message.getProperty('TargetRegion')";
  const { mixin, inputEditor, transformEditor, outputEditor, aiCalls, cpiCalls } = setup({
    responses: [{ output: '{"id":0}' }, { output: '{"name":"CPI", "id":1}' }],
    generations: ["message.getHeader('OldHeader', String)", corrected],
  });
  mixin.aiPrompt = 'Map this payload';
  inputEditor.setValue('{"data":1}');
  outputEditor.setValue('{"id":1,"name":"CPI"}');

  await mixin.submitAiPrompt();

  assert.deepEqual(aiCalls.map(call => call.url), ['api/run', 'api/followup']);
  assert.equal(aiCalls[1].payload.session_id, 'fixture-session');
  assert.equal(aiCalls[1].payload.params.transformation_type, 'groovy');
  assert.match(aiCalls[1].payload.query, /Actual output:\n\{"id":0\}/);
  assert.equal(cpiCalls.length, 2);
  assert.deepEqual(JSON.parse(cpiCalls[0].body.inputs[1].content), {OldHeader: 'sample-OldHeader'});
  assert.deepEqual(JSON.parse(cpiCalls[1].body.inputs[1].content), {TargetRegion: 'sample-TargetRegion'});
  assert.equal(cpiCalls[1].body.transform_script, corrected);
  assert.equal(transformEditor.getValue(), corrected);
  assert.equal(mixin.inputs.some(input => input.role === 'headers'), false);
  assert.equal(mixin.inputs.find(input => input.role === 'exchangeProperties').entries[0].name, 'TargetRegion');
  assert.deepEqual(JSON.parse(aiCalls[1].payload.params.inputs[1].content), {OldHeader: 'sample-OldHeader'});
  assert.equal(outputEditor.getValue(), '{"name":"CPI", "id":1}');
  assert.equal(mixin.aiError, '');
});

test('Reverse engineering updates the payload, not the selected Groovy headers', async () => {
  const { mixin, inputEditor, transformEditor, cpiCalls } = setup({
    responses: [{ output: 'ok' }],
    generations: ['generated text'],
  });
  mixin.aiTaskType = 'cpi_generate_input_from_transform';
  mixin.aiPrompt = 'Infer the payload';
  mixin.inputs[0].format = 'TXT';
  mixin.inputs.push({ id: 'headers', role: 'headers', entries: [
    { name: 'id', format: 'JSON', content: '1' },
  ] });
  mixin.switchInputTab('headers');
  transformEditor.setValue('original Groovy script');

  await mixin.submitAiPrompt();

  assert.equal(mixin.activeInputId, 'payload');
  assert.equal(inputEditor.getValue(), 'generated text');
  assert.equal(cpiCalls[0].body.transform_script, 'original Groovy script');
  assert.deepEqual(cpiCalls[0].body.inputs.map(input => input.content), ['generated text', '{"id":"1"}']);
});

test('legacy CSV labels from trace imports are normalized to text', () => {
  const { mixin } = setup();
  const normalized = mixin._normalizeCapturedContext({
    version: 1,
    context: {
      transformationType: 'groovy',
      script: '',
      payload: { format: 'CSV', content: 'sku,count\nA,1' },
      headers: [{ name: 'Rows', format: 'CSV', content: 'sku,count\nA,1' }],
      exchangeProperties: [{ name: 'Rows', format: 'CSV', content: 'sku,count\nA,1' }],
    },
  });
  assert.equal(normalized.context.payload.format, 'TXT');
  assert.equal(normalized.context.headers[0].format, 'TXT');
  assert.equal(normalized.context.exchangeProperties[0].format, 'TXT');
});

test('Console pane starts hidden and displays, counts, and clears execution logs', async () => {
  const { mixin, outputEditor } = setup({
    responses: [
      { output: 'ok-1', headers: {}, exchangeProperties: {}, logs: 'line one\nline two\n' },
      { output: 'ok-2', headers: {}, exchangeProperties: {} },
    ],
  });

  assert.equal(mixin.showConsolePane, false);
  assert.equal(mixin.consoleLogs, '');
  assert.equal(mixin.consoleLogLineCount(), 0);

  await mixin.executeTransform();
  assert.equal(outputEditor.getValue(), 'ok-1');
  assert.equal(mixin.consoleLogs, 'line one\nline two\n');
  assert.equal(mixin.consoleLogLineCount(), 2);

  mixin.clearPane('console');
  assert.equal(mixin.consoleLogs, '');
  assert.equal(mixin.consoleLogLineCount(), 0);

  mixin.showTransformResult({ output: 'manual', headers: {}, exchangeProperties: {}, logs: 'single line' });
  assert.equal(mixin.consoleLogs, 'single line');
  assert.equal(mixin.consoleLogLineCount(), 1);

  await mixin.executeTransform();
  assert.equal(outputEditor.getValue(), 'ok-2');
  assert.equal(mixin.consoleLogs, '');
  assert.equal(mixin.consoleLogLineCount(), 0);

  const template = fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'index.html'), 'utf8');
  assert.match(template, /showConsolePane\s*=\s*!showConsolePane/);
  assert.match(template, /id="workspaceRow"[\s\S]*?<section[^>]*aria-label="Execution Console"/);
});

test('XSLTDebugX #share fragments switch to XSLT mode, map headers and properties, and clean the URL', async () => {
  const xsltNs = 'http://www.w3.org/1999/XSL/Transform';
  const stylesheet = `<xsl:stylesheet version="3.0" xmlns:xsl="${xsltNs}"/>`;
  const domParser = class {
    parseFromString(text) {
      if (text === stylesheet) {
        const makeParam = (name, asValue = '') => ({
          namespaceURI: xsltNs,
          localName: 'param',
          children: [],
          textContent: '',
          lookupNamespaceURI: prefix => (prefix === 'p' ? 'urn:params' : null),
          getAttribute(attr) {
            if (attr === 'name') return name;
            if (attr === 'as') return asValue;
            return '';
          },
        });
        return {
          documentElement: {
            namespaceURI: xsltNs,
            localName: 'stylesheet',
            children: [
              makeParam('p:label', 'xs:string'),
              makeParam('extra', 'document-node()'),
              makeParam('region', ''),
            ],
            lookupNamespaceURI: prefix => (prefix === 'p' ? 'urn:params' : null),
          },
          getElementsByTagNameNS: () => [],
          getElementsByTagName: () => [],
        };
      }
      const validXml = text.trim() === '<n><item>1</item></n>' || text.trim() === '<ctx>ok</ctx>';
      return {
        documentElement: { localName: validXml ? 'root' : 'parsererror' },
        getElementsByTagNameNS: () => (validXml ? [] : [{}]),
        getElementsByTagName: () => [],
      };
    }
  };

  const sharePayload = {
    xml: '<order><id>ORD-42</id></order>',
    xslt: stylesheet,
    headers: [
      { name: 'p:label', value: '<literal>text</literal>' },
      { name: 'region', value: 'EMEA' },
      { name: 'payload', value: 'header-param' },
    ],
    properties: [
      { name: 'region', value: 'APAC' },
      { name: 'extra', value: '<n><item>1</item></n>' },
      { name: 'ctxXml', value: '<ctx>ok</ctx>' },
      { name: 'brokenSnippet', value: '<unclosed' },
    ],
  };
  const encoded = deflateRawSync(JSON.stringify(sharePayload)).toString('base64url');
  const { mixin, inputEditor, transformEditor, windowObject, cpiCalls, aiCalls } = setup({
    domParser,
    hash: `#share/${encoded}`,
    basePath: '/agents/cpi-playground/',
  });
  windowObject.location.pathname = '/agents/cpi-playground/share/';
  mixin.consoleLogs = 'stale console line\n';

  await mixin._importXsltShareFragment();

  assert.equal(windowObject.location.pathname, '/agents/cpi-playground/');
  assert.equal(windowObject.location.hash, '');
  assert.equal(mixin.importNoticeIsError, false);
  assert.match(mixin.importNotice, /Review the script and inputs/);
  assert.equal(mixin.transformationType, 'xslt');
  assert.equal(mixin.consoleLogs, '');
  assert.equal(transformEditor.getValue(), stylesheet);
  assert.equal(inputEditor.getValue(), '<order><id>ORD-42</id></order>');
  assert.equal(mixin.inputs[0].format, 'XML');

  const params = Object.fromEntries(
    mixin.inputs.filter(input => input.role === 'xsltParam').map(input => [input.id, input])
  );
  assert.equal(params['Q{urn:params}label'].label, 'p:label');
  assert.equal(params['Q{urn:params}label'].format, 'TXT');
  assert.equal(params['Q{urn:params}label'].content, '<literal>text</literal>');
  assert.equal(params.extra.format, 'XML');
  assert.equal(params.extra.content, '<n><item>1</item></n>');
  assert.equal(params.region.format, 'TXT');
  assert.equal(params.region.content, 'APAC');
  assert.equal(params['Q{}payload'].content, 'header-param');
  assert.equal(params.ctxXml.format, 'XML');
  assert.equal(params.brokenSnippet.format, 'TXT');

  const req = mixin.getTransformRequest();
  assert.equal(req.transformation_type, 'xslt');
  assert.ok(req.inputs.length <= 65);
  assert.deepEqual([cpiCalls.length, aiCalls.length], [0, 0]);
});

test('XSLTDebugX #share caps trace metadata at 64 parameters and rejects invalid fragments safely', async () => {
  const xsltNs = 'http://www.w3.org/1999/XSL/Transform';
  const stylesheet = `<xsl:stylesheet version="3.0" xmlns:xsl="${xsltNs}"/>`;
  const domParser = class {
    parseFromString(text) {
      if (text !== stylesheet) {
        return { documentElement: null, getElementsByTagNameNS: () => [], getElementsByTagName: () => [] };
      }
      const makeParam = name => ({
        namespaceURI: xsltNs,
        localName: 'param',
        children: [],
        textContent: '',
        getAttribute: attr => (attr === 'name' ? name : ''),
      });
      return {
        documentElement: {
          namespaceURI: xsltNs,
          localName: 'stylesheet',
          children: [makeParam('declaredLast'), makeParam('declaredMissing')],
          lookupNamespaceURI: () => null,
        },
        getElementsByTagNameNS: () => [],
        getElementsByTagName: () => [],
      };
    }
  };

  const manyProperties = Array.from({ length: 70 }, (_, idx) => ({ name: `prop_${idx}`, value: `v${idx}` }));
  manyProperties.push({ name: 'declaredLast', value: 'kept' });
  const encodedCapped = deflateRawSync(JSON.stringify({
    xml: '<in/>',
    xslt: stylesheet,
    headers: [],
    properties: manyProperties,
  })).toString('base64url');
  const capped = setup({ domParser, hash: `#share/${encodedCapped}` });
  await capped.mixin._importXsltShareFragment();
  assert.equal(capped.mixin.importNoticeIsError, false);
  assert.match(capped.mixin.importNotice, /first 64 XSLT parameters/);
  assert.ok(capped.mixin.inputs.length <= 65);
  const cappedParams = capped.mixin.inputs.filter(i => i.role === 'xsltParam');
  assert.equal(cappedParams.find(i => i.label === 'declaredLast')?.content, 'kept');
  assert.ok(cappedParams.some(i => i.label === 'declaredMissing'));

  const omittedBodyEncoded = deflateRawSync(JSON.stringify({
    xml: '',
    xslt: '',
    headers: [],
    properties: [],
  })).toString('base64url');
  const omitted = setup({ hash: `#share/${omittedBodyEncoded}` });
  await omitted.mixin._importXsltShareFragment();
  assert.equal(omitted.mixin.importNoticeIsError, false);
  assert.match(omitted.mixin.importNotice, /XSLT script was omitted/);
  assert.match(omitted.mixin.importNotice, /Message body was omitted/);

  const badShape = deflateRawSync(JSON.stringify({ input: { body: '<x/>' } })).toString('base64url');
  for (const hash of ['#share/bad', `#share/${badShape}`]) {
    const { mixin, inputEditor, windowObject } = setup({ hash });
    mixin._refreshInputEditor();
    const original = inputEditor.getValue();
    await mixin._importXsltShareFragment();
    assert.equal(windowObject.location.hash, '');
    assert.equal(mixin.importNoticeIsError, true);
    assert.match(mixin.importNotice, /Invalid or incomplete XSLT share link/);
    assert.equal(inputEditor.getValue(), original);
  }
});

test('Groovy mode auto-detects single-value and queue UDFs while ignoring comments and respecting processData', () => {
  const { mixin, inputEditor, transformEditor } = setup();

  const singleValueUdf = `
/*
def String ignoredExample(String a, String b, MappingContext context) {
    return a + b
}
*/
import com.sap.it.api.mapping.*

def String formatCode(String value, int width, MappingContext context) {
    def prefix = context.getHeader('X-Prefix')
    def env = context.getProperty('Env')
    return prefix + env + value.padLeft(width, '0')
}
`;
  transformEditor.setValue(singleValueUdf);
  const req1 = mixin.getTransformRequest();
  assert.equal(mixin.isUdfMode(), true);
  assert.deepEqual(Array.from(mixin.detectedUdfs.map(u => u.name)), ['formatCode']);
  assert.equal(mixin.activeInputId, 'udfArgs');
  assert.equal(mixin.getInputCount('udfArgs'), 2);
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.equal(mixin.getInputCount('exchangeProperties'), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(req1.udf)), { function: 'formatCode', args: ['sample-value', 1] });
  assert.equal(req1.inputs.some(i => i.role === 'payload'), false);

  // Edit argument values and ensure they serialize accurately.
  inputEditor.setValue('42');
  mixin._saveInputEditor();
  mixin.selectUdfArg('width');
  inputEditor.setValue('5');
  mixin._saveInputEditor();
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf)), { function: 'formatCode', args: ['42', 5] });

  // processData always takes precedence over any UDF-like helper in the same script.
  transformEditor.setValue(`
import com.sap.it.api.mapping.*
def Message processData(Message message) {
    return message
}
def String helper(String v, MappingContext context) {
    return v
}
`);
  const normalReq = mixin.getTransformRequest();
  assert.equal(mixin.isUdfMode(), false);
  assert.equal(normalReq.udf, undefined);
  assert.equal(mixin.activeInputId, 'payload');
  assert.equal(normalReq.inputs.some(i => i.role === 'payload'), true);
});

test('Groovy UDF detector supports public void, trailing imports, multi-function files, and UI stays Groovy/XSLT only', async () => {
  const { mixin, inputEditor, transformEditor, cpiCalls } = setup({
    responses: [{ output: '["A","B"]', outputFormat: 'JSON', headers: {}, exchangeProperties: {} }],
  });

  const multiUdf = `
public void firstQueue(String[] items, int[] counts, Output output) {
    output.addValue(items[0])
}

def String secondScalar(String code, MappingContext context) {
    return code
}

import com.sap.it.api.mapping.*
`;
  transformEditor.setValue(multiUdf);
  const firstReq = mixin.getTransformRequest();
  assert.deepEqual(Array.from(mixin.detectedUdfs.map(u => u.name)), ['firstQueue', 'secondScalar']);
  assert.deepEqual(JSON.parse(JSON.stringify(firstReq.udf)), {
    function: 'firstQueue',
    args: [['sample-items'], [1]],
  });

  // Switch selected UDF in multi-function file.
  mixin.selectUdf('secondScalar');
  assert.equal(mixin.selectedUdfName, 'secondScalar');
  assert.equal(mixin.udfArgs.length, 1);
  inputEditor.setValue('CODE-9');
  mixin._saveInputEditor();
  const secondReq = mixin.getTransformRequest();
  assert.deepEqual(JSON.parse(JSON.stringify(secondReq.udf)), { function: 'secondScalar', args: ['CODE-9'] });

  // Switch back to firstQueue and verify prior array argument preserved.
  mixin.selectUdf('firstQueue');
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf.args)), [['sample-items'], [1]]);

  const result = await mixin.runTransform(mixin.getTransformRequest());
  assert.equal(result.output, '["A","B"]');
  assert.deepEqual(JSON.parse(JSON.stringify(cpiCalls[0].body.udf)), { function: 'firstQueue', args: [['sample-items'], [1]] });

  // Ensure template keeps only Groovy | XSLT mode toggle and exposes UDF Arguments controls.
  const template = fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'index.html'), 'utf8');
  assert.match(template, /aria-label="UDF arguments"/);
  assert.match(template, /aria-label="Select UDF function"/);
  assert.match(template, /transformation\.js\?v=20/);
  assert.match(template, /examples\.js\?v=2/);
  assert.match(template, /x-text="outputPrimaryTabLabel\(\)"/);
  assert.doesNotMatch(template, /aria-label="Output split view"/);
  assert.match(template, /aria-label="Output queue view"/);
  assert.match(template, /aria-label="Expected output differences"/);
  assert.match(template, /consoleUnread && !showConsolePane/);
  assert.doesNotMatch(template, /id="outputEditorWrap"[^>]*x-show=/);
  assert.match(template, /whitespace-nowrap[\s\S]*?Exchange Properties/);
  const header = fs.readFileSync(path.join(__dirname, '..', 'app', 'templates', 'partials', 'header.html'), 'utf8');
  assert.doesNotMatch(header, /setTransformationType\('udf'\)/);
  assert.match(header, /aria-label="Load an example"/);
  assert.doesNotMatch(header, /Non-UDF/i);
  assert.match(header, />Groovy<\/div>/);
  assert.match(header, />Groovy \(UDF\)<\/div>/);
  assert.match(header, />XSLT<\/div>/);
});

test('Examples catalog covers Groovy, Groovy UDF (Scalar/Single/Multi), and XSLT and injects cleanly', () => {
  const { mixin, inputEditor, transformEditor } = setup();
  const nonUdf = mixin.getExamplesByGroup('groovy');
  const udfs = mixin.getExamplesByGroup('groovy-udf');
  const xslts = mixin.getExamplesByGroup('xslt');

  assert.ok(nonUdf.length >= 2);
  assert.deepEqual(Array.from(udfs.map(e => e.badge)), ['Scalar', 'Single Output', 'Multi-Output']);
  assert.ok(xslts.length >= 2);

  // Load Groovy Non-UDF example
  mixin.outputResult.output = 'stale';
  mixin.consoleLogs = 'stale log\n';
  mixin.loadExample('groovy-json-cart-summary');
  assert.equal(mixin.transformationType, 'groovy');
  assert.equal(mixin.isUdfMode(), false);
  assert.equal(mixin.outputResult.output, '');
  assert.equal(mixin.consoleLogs, '');
  assert.equal(mixin.activeInputId, 'payload');
  assert.equal(mixin.outputPrimaryTabLabel(), 'Payload');
  assert.match(inputEditor.getValue(), /CART-701/);
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.equal(mixin.getInputCount('exchangeProperties'), 1);

  // Load Groovy UDF Scalar example
  mixin.loadExample('udf-scalar-ticket-code');
  assert.equal(mixin.isUdfMode(), true);
  assert.equal(mixin.activeInputId, 'udfArgs');
  assert.equal(mixin.outputPrimaryTabLabel(), 'Result');
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf)), {
    function: 'formatTicketCode',
    args: ['INC', 42, 5],
  });

  // Load Groovy UDF Single Output example
  mixin.loadExample('udf-single-queue-scores');
  assert.equal(mixin.outputPrimaryTabLabel(), 'Queue');
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf)), {
    function: 'filterScores',
    args: [['math', 'SUPPRESS', 'art', 'music'], [91, 85, 48, 76], [60]],
  });

  // Load Groovy UDF Multi-Output example
  mixin.loadExample('udf-multi-queue-badges');
  assert.equal(mixin.outputPrimaryTabLabel(), 'Queues');
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf)), {
    function: 'splitBadgeCodes',
    args: [['NORTH#104', 'SOUTH#209', 'WEST#315'], '#'],
    output_names: ['zoneOut', 'numberOut'],
  });

  // Load XSLT example (switches mode cleanly from Groovy)
  mixin.loadExample('xslt-params-filter-log');
  assert.equal(mixin.transformationType, 'xslt');
  assert.equal(mixin.isUdfMode(), false);
  assert.equal(mixin.outputPrimaryTabLabel(), 'Payload');
  assert.match(transformEditor.getValue(), /xsl:stylesheet/);
  assert.equal(mixin.getInputCount('xsltParam'), 2);
});

test('Output pane label adapts for UDFs and pretty-prints UDF JSON without impacting Groovy or XSLT', () => {
  const { mixin, transformEditor } = setup();

  // Standard Groovy keeps Payload label and raw JSON formatting.
  transformEditor.setValue('def Message processData(Message message) { return message }');
  mixin.getTransformRequest();
  mixin.outputFormat = 'JSON';
  mixin.outputResult.output = '["a","b"]';
  assert.equal(mixin.outputPrimaryTabLabel(), 'Payload');
  assert.equal(mixin._getOutputContent(), '["a","b"]');

  // Single-Output UDF shows Queue and pretty-prints JSON.
  transformEditor.setValue('import com.sap.it.api.mapping.*\ndef void emit(String[] vals, Output out) { out.addValue(vals[0]) }');
  mixin.getTransformRequest();
  assert.equal(mixin.outputPrimaryTabLabel(), 'Queue');
  assert.equal(mixin._getOutputContent(), '[\n  "a",\n  "b"\n]');

  // Multi-Output UDF shows Queues and pretty-prints keyed JSON object.
  transformEditor.setValue('import com.sap.it.api.mapping.*\ndef void split(String[] vals, Output q1, Output q2) { q1.addValue(vals[0]); q2.addValue(vals[0]) }');
  mixin.getTransformRequest();
  mixin.outputResult.output = '{"q1":["a"],"q2":["b"]}';
  assert.equal(mixin.outputPrimaryTabLabel(), 'Queues');
  assert.equal(mixin._getOutputContent(), '{\n  "q1": [\n    "a"\n  ],\n  "q2": [\n    "b"\n  ]\n}');

  // Scalar UDF shows Result.
  transformEditor.setValue('import com.sap.it.api.mapping.*\ndef String wrap(String val, MappingContext ctx) { return val }');
  mixin.getTransformRequest();
  mixin.outputFormat = 'TXT';
  mixin.outputResult.output = 'plain';
  assert.equal(mixin.outputPrimaryTabLabel(), 'Result');
  assert.equal(mixin._getOutputContent(), 'plain');

  // XSLT remains Payload / raw XML untouched.
  mixin.setTransformationType('xslt');
  mixin.outputResult.output = '<root/>';
  assert.equal(mixin.outputPrimaryTabLabel(), 'Payload');
  assert.equal(mixin._getOutputContent(), '<root/>');
});

test('submitAiPrompt sends UDF metadata and runs Auto Recover without requiring a payload input', async () => {
  const generatedUdf = `
import com.sap.it.api.mapping.*

public void splitPairCodes(String[] items, Output leftQueue, Output rightQueue, String sep, MappingContext context) {
    for (String item : items) {
        def parts = item.split(sep, 2)
        leftQueue.addValue(parts[0])
        rightQueue.addValue(parts[1])
    }
}
`;
  const { mixin, outputEditor, aiCalls, cpiCalls } = setup({
    generations: ['```groovy\n' + generatedUdf + '\n```'],
    responses: [{
      output: '{"leftQueue":["A"],"rightQueue":["1"]}',
      outputFormat: 'JSON',
      headers: {},
      exchangeProperties: {},
    }],
  });

  mixin.loadExample('udf-multi-queue-badges');
  mixin.aiTaskType = 'cpi_generate_transform_from_expected';
  mixin.agentAutoRecover = true;
  mixin.autoRunTransform = true;
  mixin.aiPrompt = 'Split each item by separator into two queues.';
  outputEditor.setValue('{"leftQueue":["A"],"rightQueue":["1"]}');
  mixin.outputResult.output = '{"leftQueue":["A"],"rightQueue":["1"]}';
  mixin.outputFormat = 'JSON';

  await mixin.submitAiPrompt();

  assert.equal(mixin.aiError, '');
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].payload.params.udf.function, 'splitBadgeCodes');
  assert.deepEqual(Array.from(aiCalls[0].payload.params.udf.output_names), ['zoneOut', 'numberOut']);
  assert.equal(cpiCalls.length, 1);
  assert.equal(cpiCalls[0].body.udf.function, 'splitPairCodes');
  assert.deepEqual(Array.from(cpiCalls[0].body.udf.output_names), ['leftQueue', 'rightQueue']);
  assert.equal(mixin.thinkingSteps.some(s => s.content.includes('Output matches the expected result.')), true);
});

test('UDF Visual Queue view parses single and multi-Output queues and styles special markers', () => {
  const { mixin, transformEditor } = setup();

  transformEditor.setValue('import com.sap.it.api.mapping.*\ndef void emit(String[] a, Output q) { q.addValue(a[0]) }');
  mixin.getTransformRequest();
  mixin.outputFormat = 'JSON';
  mixin.outputResult.output = '["ok","SUPPRESS","CONTEXT_CHANGE","XSI_NIL",null,""]';
  const single = mixin.parsedQueueOutput();
  assert.equal(single.kind, 'single');
  assert.equal(single.columns[0].name, 'q');
  assert.equal(mixin.queueRowCount(single), 6);
  assert.equal(mixin.queueCellBadge('SUPPRESS').label, 'SUPPRESS');
  assert.equal(mixin.queueCellBadge('CONTEXT_CHANGE').label, 'CONTEXT_CHANGE');
  assert.equal(mixin.queueCellBadge('XSI_NIL').label, 'XSI_NIL');
  assert.equal(mixin.queueCellBadge(null).label, 'null');
  assert.equal(mixin.queueCellBadge('').label, '"" (empty)');

  transformEditor.setValue('import com.sap.it.api.mapping.*\ndef void split(String[] a, Output left, Output right) { left.addValue(a[0]) }');
  mixin.getTransformRequest();
  mixin.outputResult.output = '{"left":["A","B"],"right":["1"]}';
  const multi = mixin.parsedQueueOutput();
  assert.equal(mixin.outputViewMode, 'queue');
  assert.equal(multi.kind, 'multi');
  assert.deepEqual(Array.from(multi.columns.map(c => c.name)), ['left', 'right']);
  assert.equal(mixin.queueRowCount(multi), 2);
  assert.equal(mixin.queueCellBadge(undefined).label, '—');
});

test('Console unread/error indicators and Expected vs Actual diff summary report exact mismatches', async () => {
  const { mixin, outputEditor } = setup({
    generations: ['```groovy\nimport com.sap.it.api.mapping.*\ndef void split(String[] a, Output p1, Output p2) { p1.addValue(a[0]); p2.addValue("WRONG") }\n```'],
    responses: [{
      output: '{"p1":["X"],"p2":["WRONG"]}',
      outputFormat: 'JSON',
      headers: {},
      exchangeProperties: {},
    }],
  });

  // Console unread indicator lights up when hidden and clears on clear/open.
  mixin.showConsolePane = false;
  mixin.showTransformResult({ output: 'ok', logs: 'hello log\n', headers: {}, exchangeProperties: {} });
  assert.equal(mixin.consoleUnread, true);
  assert.equal(mixin.consoleHasError, false);
  mixin.showTransformResult({ error: 'boom', logs: '', headers: {}, exchangeProperties: {} });
  assert.equal(mixin.consoleUnread, true);
  assert.equal(mixin.consoleHasError, true);
  mixin.clearPane('console');
  assert.equal(mixin.consoleUnread, false);
  assert.equal(mixin.consoleHasError, false);

  // Diff summary highlights multi-Output key + index mismatches.
  const diff = mixin._summarizeOutputDiff('{"a":["1","2"],"b":["x"]}', '{"a":["1","9"],"b":["x","y"]}', 'JSON');
  assert.equal(diff.matches, false);
  assert.equal(diff.total, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(diff.items)), [
    { path: 'a[1]', expected: '"9"', actual: '"2"' },
    { path: 'b[1]', expected: '"y"', actual: '(missing)' },
  ]);

  // Auto Recover surfaces mismatch paths in thinkingSteps and lastOutputDiff.
  mixin.loadExample('udf-multi-queue-badges');
  mixin.aiTaskType = 'cpi_generate_transform_from_expected';
  mixin.agentAutoRecover = true;
  mixin.aiPrompt = 'Split items';
  outputEditor.setValue('{"p1":["X"],"p2":["RIGHT"]}');
  mixin.outputResult.output = '{"p1":["X"],"p2":["RIGHT"]}';
  mixin.outputFormat = 'JSON';
  await mixin.submitAiPrompt();
  assert.equal(mixin.lastOutputDiff.matches, false);
  assert.equal(mixin.lastOutputDiff.items[0].path, 'p2[0]');
  assert.equal(mixin.thinkingSteps.some(s => s.content.includes('p2[0]: expected "RIGHT", got "WRONG"')), true);
});

test('Groovy UDF detector emits output_names for multi-Output UDFs with middle Output and zero data args', () => {
  const { mixin, transformEditor } = setup();
  transformEditor.setValue(`
import com.sap.it.api.mapping.*

public void routeOutputs(String[] keys, Output firstOut, Output secondOut, String delimiter, MappingContext context) {
    firstOut.addValue(keys[0])
    secondOut.addValue(delimiter)
}

def String onlyContext(MappingContext context) {
    return context.getHeader('Tenant')
}
`);
  const req = mixin.getTransformRequest();
  assert.deepEqual(Array.from(mixin.detectedUdfs.map(u => u.name)), ['routeOutputs', 'onlyContext']);
  assert.deepEqual(JSON.parse(JSON.stringify(req.udf)), {
    function: 'routeOutputs',
    args: [['sample-keys'], 'sample-delimiter'],
    output_names: ['firstOut', 'secondOut'],
  });

  mixin.selectUdf('onlyContext');
  assert.equal(mixin.getInputCount('udfArgs'), 0);
  assert.equal(mixin.getInputCount('headers'), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(mixin.getTransformRequest().udf)), {
    function: 'onlyContext',
    args: [],
  });
});
