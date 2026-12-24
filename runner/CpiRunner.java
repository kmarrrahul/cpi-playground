import com.sap.gateway.ip.core.customdev.util.Message;
import cpi.playground.runner.CamelExchangeMock;
import cpi.playground.runner.MockMessageLogFactory;
import cpi.playground.runner.SimpleMessage;
import cpi.playground.runner.UdfSupport;
import groovy.json.JsonOutput;
import groovy.json.JsonSlurper;
import groovy.lang.Binding;
import groovy.lang.GroovyShell;
import net.sf.saxon.lib.Feature;
import net.sf.saxon.lib.FeatureKeys;
import net.sf.saxon.s9api.Processor;
import net.sf.saxon.s9api.QName;
import net.sf.saxon.s9api.Serializer;
import net.sf.saxon.s9api.XdmAtomicValue;
import net.sf.saxon.s9api.XdmNode;
import net.sf.saxon.s9api.XdmNodeKind;
import net.sf.saxon.s9api.XdmValue;
import net.sf.saxon.trans.XPathException;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;

import javax.xml.XMLConstants;
import javax.xml.parsers.SAXParserFactory;
import javax.xml.transform.TransformerException;
import javax.xml.transform.sax.SAXSource;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.io.StringReader;
import java.io.StringWriter;
import java.lang.reflect.Array;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class CpiRunner {
    private static final String NO_DTD = "http://apache.org/xml/features/disallow-doctype-decl";
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_LOG_BYTES = 64 * 1024;

    private static final class BoundedLogBuffer extends OutputStream {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();
        private final int limit;
        private boolean truncated;

        BoundedLogBuffer(int limit) {
            this.limit = limit;
        }

        @Override
        public synchronized void write(int b) {
            if (out.size() < limit) {
                out.write(b);
            } else {
                truncated = true;
            }
        }

        @Override
        public synchronized void write(byte[] b, int off, int len) {
            if (b == null) {
                throw new NullPointerException();
            }
            if (off < 0 || len < 0 || off + len > b.length) {
                throw new IndexOutOfBoundsException();
            }
            int remaining = limit - out.size();
            if (remaining <= 0) {
                if (len > 0) {
                    truncated = true;
                }
                return;
            }
            int toWrite = Math.min(len, remaining);
            out.write(b, off, toWrite);
            if (toWrite < len) {
                truncated = true;
            }
        }

        synchronized String text() {
            String value = out.toString(StandardCharsets.UTF_8);
            if (truncated) {
                return value + "\n...[logs truncated after " + (limit / 1024) + " KiB]";
            }
            return value;
        }
    }

    public static void main(String[] args) {
        PrintStream result = System.out;
        PrintStream originalErr = System.err;
        BoundedLogBuffer logBuffer = new BoundedLogBuffer(MAX_LOG_BYTES);
        PrintStream logStream = new PrintStream(logBuffer, true, StandardCharsets.UTF_8);
        System.setOut(logStream);
        System.setErr(logStream);
        try {
            byte[] data = System.in.readNBytes(MAX_BYTES + 1);
            if (data.length > MAX_BYTES) {
                throw new IllegalArgumentException("Transformation request exceeds the runner limit.");
            }
            Map<?, ?> job = (Map<?, ?>) new JsonSlurper().setCheckDates(false)
                    .parseText(new String(data, StandardCharsets.UTF_8));
            Map<String, Object> output = new LinkedHashMap<>("xslt".equals(job.get("language"))
                    ? Map.of("output", xslt(job, logStream)) : groovy(job, logStream));
            logStream.flush();
            String logs = logBuffer.text();
            if (!logs.isEmpty()) {
                output.put("logs", logs);
            }
            String response = JsonOutput.toJson(output);
            if (response.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
                throw new IllegalArgumentException("Transformation output exceeded the size limit.");
            }
            result.print(response);
        } catch (Exception e) {
            logStream.flush();
            String message = e.getMessage();
            if (message == null || message.isBlank()) {
                message = e.getClass().getSimpleName();
            }
            Map<String, Object> errorPayload = new LinkedHashMap<>();
            errorPayload.put("error", message.substring(0, Math.min(8000, message.length())));
            String logs = logBuffer.text();
            if (!logs.isEmpty()) {
                errorPayload.put("logs", logs);
            }
            result.print(JsonOutput.toJson(errorPayload));
        } finally {
            System.setOut(result);
            System.setErr(originalErr);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> groovy(Map<?, ?> job, PrintStream logStream) throws Exception {
        Object udfSpecObj = job.get("udf");
        if (udfSpecObj instanceof Map<?, ?> udfSpec) {
            return groovyUdf(job, udfSpec, logStream);
        }

        SimpleMessage message = new SimpleMessage();
        message.setBody(job.get("body"));
        message.setHeaders((Map<String, Object>) job.get("headers"));
        message.setProperties((Map<String, Object>) job.get("properties"));
        CamelExchangeMock exchange = new CamelExchangeMock(message);
        message.setExchange(exchange);

        Binding binding = new Binding();
        binding.setVariable("inputMessage", message);
        binding.setVariable("messageLogFactory", new MockMessageLogFactory());
        binding.setVariable("exchange", exchange);
        binding.setVariable("out", logStream);
        Object transformed = new GroovyShell(binding).evaluate(
                job.get("script") + "\n\nreturn processData(inputMessage)", "Transformation.groovy");
        if (!(transformed instanceof Message)) {
            throw new IllegalArgumentException("processData must return a CPI Message.");
        }
        Message outputMessage = (Message) transformed;
        Object bodyValue = outputMessage.getBody();
        boolean javaBody = bodyValue != null
                && !(bodyValue instanceof CharSequence || bodyValue instanceof Character);
        String body;
        if (javaBody) {
            body = JsonOutput.toJson(jsonSafe(bodyValue, new IdentityHashMap<>(), 0));
        } else {
            body = bodyValue == null ? "" : bodyValue.toString();
        }
        Map<String, Object> headers = outputMessage.getHeaders();
        Map<String, Object> properties = outputMessage.getProperties();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("output", body);
        if (javaBody || (bodyValue == null && "JAVA".equals(job.get("body_format")) && job.get("body") == null)) {
            result.put("outputFormat", "JAVA");
        }
        result.put("headers", jsonSafe(headers == null ? Map.of() : headers, new IdentityHashMap<>(), 0));
        result.put("exchangeProperties", jsonSafe(properties == null ? Map.of() : properties,
                new IdentityHashMap<>(), 0));
        return result;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> groovyUdf(Map<?, ?> job, Map<?, ?> udfSpec, PrintStream logStream) throws Exception {
        Object fnObj = udfSpec.get("function");
        String functionName = fnObj == null ? null : fnObj.toString();
        Object argsObj = udfSpec.get("args");
        List<?> args = argsObj instanceof List<?> list ? list : List.of();
        Object outputNamesObj = udfSpec.get("output_names");
        List<String> outputNames = new ArrayList<>();
        if (outputNamesObj instanceof List<?> list) {
            for (Object item : list) {
                outputNames.add(item == null ? null : item.toString());
            }
        }
        Map<String, Object> headers = (Map<String, Object>) job.get("headers");
        Map<String, Object> properties = (Map<String, Object>) job.get("properties");

        UdfSupport.UdfExecutionResult exec = UdfSupport.invokeUdf(
                (String) job.get("script"), functionName, args, outputNames, headers, properties, logStream);

        Map<String, Object> result = new LinkedHashMap<>();
        if (exec.outputCount > 1) {
            result.put("output", JsonOutput.toJson(jsonSafe(exec.outputs, new IdentityHashMap<>(), 0)));
            result.put("outputFormat", "JSON");
        } else if (exec.hasOutput) {
            result.put("output", JsonOutput.toJson(jsonSafe(exec.outputValues, new IdentityHashMap<>(), 0)));
            result.put("outputFormat", "JSON");
        } else {
            Object ret = exec.returnValue;
            boolean javaValue = ret != null && !(ret instanceof CharSequence || ret instanceof Character);
            String body = javaValue
                    ? JsonOutput.toJson(jsonSafe(ret, new IdentityHashMap<>(), 0))
                    : (ret == null ? "" : ret.toString());
            result.put("output", body);
            if (javaValue) {
                result.put("outputFormat", "JAVA");
            }
        }
        result.put("headers", jsonSafe(exec.headers == null ? Map.of() : exec.headers, new IdentityHashMap<>(), 0));
        result.put("exchangeProperties", jsonSafe(exec.properties == null ? Map.of() : exec.properties,
                new IdentityHashMap<>(), 0));
        return result;
    }

    private static Object jsonSafe(Object value, IdentityHashMap<Object, Boolean> active, int depth) {
        if (value == null || value instanceof String || value instanceof Number || value instanceof Boolean) {
            return value;
        }
        if (depth >= 32) {
            throw new IllegalArgumentException("Groovy output metadata is nested too deeply.");
        }
        if (active.put(value, Boolean.TRUE) != null) {
            throw new IllegalArgumentException("Groovy output metadata cannot contain circular values.");
        }
        try {
            if (value instanceof Map<?, ?> map) {
                Map<String, Object> result = new LinkedHashMap<>();
                for (var entry : map.entrySet()) {
                    result.put(String.valueOf(entry.getKey()), jsonSafe(entry.getValue(), active, depth + 1));
                }
                return result;
            }
            if (value instanceof Iterable<?> iterable) {
                var result = new ArrayList<>();
                for (Object item : iterable) {
                    result.add(jsonSafe(item, active, depth + 1));
                }
                return result;
            }
            if (value.getClass().isArray()) {
                var result = new ArrayList<>();
                for (int i = 0; i < Array.getLength(value); i++) {
                    result.add(jsonSafe(Array.get(value, i), active, depth + 1));
                }
                return result;
            }
            return String.valueOf(value);
        } finally {
            active.remove(value);
        }
    }

    private static String xslt(Map<?, ?> job, PrintStream logStream) throws Exception {
        Processor processor = new Processor(false);
        processor.setConfigurationProperty(Feature.ALLOW_EXTERNAL_FUNCTIONS, false);
        processor.setConfigurationProperty(Feature.ALLOWED_PROTOCOLS, "");
        var config = processor.getUnderlyingConfiguration();
        config.setConfigurationProperty(FeatureKeys.XML_PARSER_FEATURE + NO_DTD, true);
        config.setUnparsedTextURIResolver((uri, encoding, configuration) -> {
            throw new XPathException("External text resources are disabled.");
        });
        config.setCollectionFinder((context, uri) -> {
            throw new XPathException("External collections are disabled.");
        });

        var stylesheet = processor.newDocumentBuilder().build(xml((String) job.get("script")));
        var compiler = processor.newXsltCompiler();
        compiler.setURIResolver((href, base) -> {
            throw new TransformerException("External stylesheet resources are disabled.");
        });
        var transformer = compiler.compile(stylesheet.asSource()).load30();
        transformer.setURIResolver((href, base) -> {
            throw new TransformerException("External XML resources are disabled.");
        });
        transformer.setResultDocumentHandler(uri -> {
            throw new IllegalArgumentException("Secondary result documents are disabled.");
        });
        transformer.setMessageListener((content, terminate, locator) -> {
            String text = content == null ? "" : content.getStringValue();
            if (!text.isEmpty()) {
                logStream.println(text);
            }
        });

        Map<QName, XdmValue> parameters = new LinkedHashMap<>();
        for (var entry : ((Map<?, ?>) job.get("parameters")).entrySet()) {
            String name = (String) entry.getKey();
            QName qname = parameterName(name, stylesheet, processor);
            var param = (Map<?, ?>) entry.getValue();
            String value = (String) param.get("value");
            if (parameters.put(qname, "XML".equals(param.get("format"))
                    ? processor.newDocumentBuilder().build(xml(value)) : new XdmAtomicValue(value)) != null) {
                throw new IllegalArgumentException("Duplicate XSLT parameter: " + name);
            }
        }
        transformer.setStylesheetParameters(parameters);

        StringWriter output = new StringWriter();
        Serializer serializer = processor.newSerializer(output);
        serializer.setOutputProperty(Serializer.Property.METHOD, "xml");
        transformer.transform(xml((String) job.get("body")), serializer);
        String result = output.toString();
        try {
            var source = xml(result);
            source.getXMLReader().parse(source.getInputSource());
        } catch (SAXException e) {
            throw new IllegalArgumentException("XSLT must produce a well-formed XML document: " + e.getMessage());
        }
        return result;
    }

    private static QName parameterName(String name, XdmNode stylesheet, Processor processor) {
        QName qname;
        try {
            if (name.startsWith("Q{")) {
                qname = QName.fromEQName(name);
            } else if (name.startsWith("{") || !name.contains(":")) {
                qname = QName.fromClarkName(name);
            } else {
                qname = null;
                for (var node : stylesheet.children()) {
                    if (node.getNodeKind() == XdmNodeKind.ELEMENT) {
                        qname = new QName(name, node);
                        break;
                    }
                }
            }
            if (qname != null && qname.isValid(processor)) {
                return qname;
            }
        } catch (IllegalArgumentException ignored) {
        }
        throw new IllegalArgumentException("Invalid XSLT parameter name: " + name);
    }

    private static SAXSource xml(String value) throws Exception {
        SAXParserFactory factory = SAXParserFactory.newDefaultInstance();
        factory.setNamespaceAware(true);
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature(NO_DTD, true);
        var parser = factory.newSAXParser();
        parser.setProperty(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        parser.setProperty(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        return new SAXSource(parser.getXMLReader(), new InputSource(new StringReader(value)));
    }
}
