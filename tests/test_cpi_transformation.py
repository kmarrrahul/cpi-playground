import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import transformation


GROOVY = """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) {
    def body = message.getBody(String)
    def source = message.getHeader('Source', String)
    def count = message.getProperty('Count')
    message.setBody(source + ':' + (count + 1) + ':' + body)
    return message
}
"""

XSLT = """<!-- Stylesheet with two parameter types -->
<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
                xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:p="urn:params"
                exclude-result-prefixes="#all">
  <xsl:param name="p:label" as="xs:string"/>
  <xsl:param name="extra" as="document-node()"/>
  <xsl:template match="/">
    <out><xsl:value-of select="string-join(($p:label, /in, $extra/n/item), ':')"/></out>
  </xsl:template>
</xsl:stylesheet>"""
GROOVY_STARTER = """import com.sap.gateway.ip.core.customdev.util.Message;

def Message processData(Message message) {
    // Get the body content
    def body = message.getBody(String.class);

    // Your code here

    // Set the body back
    message.setBody(body);

    return message;
}
"""
XSLT_STARTER = """<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0"
    xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="@* | node()">
    <xsl:copy>
      <xsl:apply-templates select="@* | node()"/>
    </xsl:copy>
  </xsl:template>
</xsl:stylesheet>"""

GROOVY_REQUEST = {
    "transform_script": GROOVY,
    "inputs": [
        {"id": "request", "role": "payload", "format": "TXT", "content": "a,b\n1,2"},
        {"id": "metadata", "role": "headers", "format": "JSON", "content": '{"Source":"CPI"}'},
        {"id": "props", "role": "exchangeProperties", "format": "JSON", "content": '{"Count":2}'},
    ],
}
XSLT_REQUEST = {
    "transformation_type": "xslt",
    "transform_script": XSLT,
    "inputs": [
        {"id": "payload", "role": "payload", "format": "XML", "content": "<in>é</in>"},
        {"id": "p:label", "role": "xsltParam", "format": "TXT", "content": "<label>literal</label>"},
        {"id": "extra", "role": "xsltParam", "format": "XML", "content": "<n><item>tree</item></n>"},
    ],
}
ENDPOINT = "/api/cpi/transform"
EXPECTED_GROOVY = "CPI:3:a,b\n1,2"
EXPECTED_XML = "<label>literal</label>:é:tree"


def build_job(request):
    return transformation._build_job(transformation.TransformRequest.model_validate(request))


def test_legacy_trace_path_serves_playground_without_echoing_token(monkeypatch):
    import base64
    import zlib

    from app import main

    envelope = {
        "input": {"body": "text" * 2500, "headers": {}, "properties": {}},
        "script": {"code": "def processData(message) { message }", "function": "processData"},
    }
    token = base64.urlsafe_b64encode(zlib.compress(json.dumps(envelope).encode(), level=0, wbits=-15)).decode().rstrip("=")
    assert len(token) > 10_420
    with TestClient(main.app) as client:
        root = client.get("/")
        legacy = client.get(f"/{token}")
        assert root.status_code == legacy.status_code == 200
        assert "legacy-trace-import.js" not in root.text
        assert 'src="static/js/lib/legacy-trace-import.js"' in legacy.text
        assert legacy.headers["cache-control"] == "no-store"
        assert legacy.headers["referrer-policy"] == "no-referrer"
        assert token not in legacy.text
        assert client.get("/static/js/lib/legacy-trace-import.js").status_code == 200
        assert client.get("/not-a-token").status_code == 404
        assert client.get(f"/{token}.html").status_code == 404

        # The ingress strips the deployment prefix before forwarding the token path.
        monkeypatch.setattr(main, "_BASE_PATH", "/agents/cpi-playground/")
        assert '<base href="/agents/cpi-playground/"' in client.get(f"/{token}").text


def test_xslt_share_route_serves_playground_with_base_path_and_cache_headers(monkeypatch):
    from app import main

    with TestClient(main.app) as client:
        for path in ("/share", "/share/"):
            response = client.get(path)
            assert response.status_code == 200
            assert "legacy-trace-import.js" not in response.text
            assert response.headers["cache-control"] == "no-store"
            assert response.headers["referrer-policy"] == "no-referrer"

        monkeypatch.setattr(main, "_BASE_PATH", "/agents/cpi-playground/")
        assert '<base href="/agents/cpi-playground/"' in client.get("/share/").text


class TransformApiTest(unittest.TestCase):
    def setUp(self):
        config = patch.dict(os.environ, {"CPI_RUNNER_MODE": ""})
        config.start()
        self.addCleanup(config.stop)
        app = FastAPI()
        app.include_router(transformation.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_api_passes_typed_inputs_to_the_runner(self):
        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": EXPECTED_GROOVY, "headers": {"Source": "CPI"},
                "exchangeProperties": {"Count": 2},
            }, 200)) as run,
        ):
            response = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "output": EXPECTED_GROOVY, "outputFormat": "TXT",
            "headers": {"Source": "CPI"}, "headerFormats": {"Source": "TXT"},
            "exchangeProperties": {"Count": 2}, "exchangePropertyFormats": {"Count": "JAVA"},
        })
        payload, _, image = run.call_args.args
        job = json.loads(payload)
        self.assertEqual(image, "test-runner")
        self.assertEqual(job["headers"], {"Source": "CPI"})
        self.assertEqual(job["properties"], {"Count": 2})
        self.assertEqual(job["body"], "a,b\n1,2")

    def test_api_forwards_non_empty_logs_and_omits_empty_logs(self):
        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": EXPECTED_GROOVY, "headers": {}, "exchangeProperties": {},
                "logs": "step 1\nstep 2\n",
            }, 200)),
        ):
            with_logs = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(with_logs.status_code, 200)
        self.assertEqual(with_logs.json()["logs"], "step 1\nstep 2\n")

        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": EXPECTED_GROOVY, "headers": {}, "exchangeProperties": {},
                "logs": "",
            }, 200)),
        ):
            without_logs = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(without_logs.status_code, 200)
        self.assertNotIn("logs", without_logs.json())

        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "error": "Failed halfway", "logs": "partial log\n",
            }, 422)),
        ):
            errored = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(errored.status_code, 422)
        self.assertEqual(errored.json(), {"error": "Failed halfway", "logs": "partial log\n"})

        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": EXPECTED_GROOVY, "headers": {}, "exchangeProperties": {},
                "logs": 123,
            }, 200)),
        ):
            invalid_logs = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(invalid_logs.status_code, 422)

    def test_index_renders_hidden_console_panel_and_view_toggle(self):
        from app import main as app_main

        with TestClient(app_main.app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client:
            response = client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn("showConsolePane", response.text)
        self.assertIn('aria-label="Execution Console"', response.text)
        self.assertIn('id="workspaceRow"', response.text)

    def test_api_preserves_java_payload_output_format(self):
        java_output = '{"id":"Q-100"}'
        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": java_output, "outputFormat": "JAVA",
                "headers": {}, "exchangeProperties": {},
            }, 200)),
        ):
            response = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "output": java_output, "outputFormat": "JAVA",
            "headers": {}, "headerFormats": {}, "exchangeProperties": {}, "exchangePropertyFormats": {},
        })

    def test_api_detects_changed_values_and_treats_delimited_text_as_txt(self):
        returned_properties = {
            "Changed": "<after/>", "Number": 1, "JsonText": '{"total":2}',
            "Rows": "item,quantity\nA,2", "Note": "Hello, world", "Malformed": "{not JSON}",
        }
        request = {
            **GROOVY_REQUEST,
            "inputs": [*GROOVY_REQUEST["inputs"][:2], {
                "id": "props", "role": "exchangeProperties", "format": "JSON",
                "content": '{"Changed":{"id":1},"Number":"true","Removed":"old"}',
                "formats": {"Changed": "JAVA", "Number": "JSON", "Removed": "TXT"},
            }],
        }
        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": "<after/>", "outputFormat": "CSV",
                "exchangeProperties": returned_properties,
                "exchangePropertyFormats": {"Rows": "CSV"},
            }, 200)),
        ):
            response = self.client.post(ENDPOINT, json=request)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["outputFormat"], "XML")
        self.assertEqual(response.json()["exchangeProperties"], returned_properties)
        self.assertEqual(response.json()["exchangePropertyFormats"], {
            "Changed": "XML", "Number": "JAVA", "JsonText": "JSON",
            "Rows": "TXT", "Note": "TXT", "Malformed": "TXT",
        })

    def test_csv_is_not_accepted_as_payload_or_metadata_format(self):
        requests = [
            {
                **GROOVY_REQUEST,
                "inputs": [{**GROOVY_REQUEST["inputs"][0], "format": "CSV"}, *GROOVY_REQUEST["inputs"][1:]],
            },
            {
                **GROOVY_REQUEST,
                "inputs": [GROOVY_REQUEST["inputs"][0], {
                    **GROOVY_REQUEST["inputs"][1], "formats": {"Source": "CSV"},
                }, GROOVY_REQUEST["inputs"][2]],
            },
            {
                **GROOVY_REQUEST,
                "inputs": [*GROOVY_REQUEST["inputs"][:2], {
                    **GROOVY_REQUEST["inputs"][2], "formats": {"Count": "CSV"},
                }],
            },
            {**GROOVY_REQUEST, "output_format": "CSV"},
        ]
        for request in requests:
            with self.subTest(request=request):
                response = self.client.post(ENDPOINT, json=request)
                self.assertEqual(response.status_code, 400)

    def test_java_payload_is_decoded_and_java_output_mode_is_passed_to_runner(self):
        job = build_job({
            "transform_script": GROOVY,
            "output_format": "JAVA",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "JAVA",
                 "content": '{"id":"Q-100","items":[{"sku":"A"}]}'},
            ],
        })
        self.assertEqual(job["body"], {"id": "Q-100", "items": [{"sku": "A"}]})
        self.assertEqual(job["output_format"], "JAVA")

    def test_java_payload_requires_a_json_representation(self):
        with self.assertRaisesRegex(ValueError, "valid JSON representation"):
            build_job({
                "transform_script": GROOVY,
                "inputs": [
                    {"id": "payload", "role": "payload", "format": "JAVA", "content": "{id=Q-100}"},
                ],
            })

    def test_api_rejects_non_json_text_for_explicit_json_metadata(self):
        for value in ({"id": 1}, "not JSON"):
            with self.subTest(value=value):
                response = self.client.post(ENDPOINT, json={
                    **GROOVY_REQUEST,
                    "inputs": [*GROOVY_REQUEST["inputs"][:2], {
                        "id": "props", "role": "exchangeProperties",
                        "content": json.dumps({"Doc": value}), "formats": {"Doc": "JSON"},
                    }],
                })
                self.assertEqual(response.status_code, 400)
                self.assertIn("labeled JSON", response.json()["error"])

    def test_xslt_rejects_json_parameters_and_non_xml_payloads(self):
        for index in (0, 1):
            with self.subTest(index=index):
                inputs = [item.copy() for item in XSLT_REQUEST["inputs"]]
                inputs[index]["format"] = "JSON"
                response = self.client.post(ENDPOINT, json={**XSLT_REQUEST, "inputs": inputs})
                self.assertEqual(response.status_code, 400)
                self.assertIn("XML", response.json()["error"])

    def test_script_execution_is_disabled_without_an_isolated_runner(self):
        with patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "", "CPI_RUNNER_URL": ""}):
            response = self.client.post(ENDPOINT, json={
                "transformation_type": "xslt",
                "transform_script": XSLT,
                "input_payload": "<in/>",
            })
        self.assertEqual(response.status_code, 503)
        self.assertIn("Isolated execution", response.json()["error"])

    def test_runner_timeout_is_returned_as_an_api_error(self):
        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({"error": "Transformation timed out."}, 504)),
        ):
            response = self.client.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(response.status_code, 504)
        self.assertEqual(response.json(), {"error": "Transformation timed out."})

    def test_relay_requires_its_own_token(self):
        with (
            TestClient(transformation.runner_app) as relay,
            patch.dict(os.environ, {"CPI_RUNNER_TOKEN": "fixture-token", "CPI_RUNNER_IMAGE": ""}),
        ):
            self.assertEqual(relay.post(ENDPOINT, json=XSLT_REQUEST).status_code, 401)
            authenticated = relay.post(
                ENDPOINT, json=XSLT_REQUEST, headers={"Authorization": "Bearer fixture-token"},
            )
            self.assertEqual(authenticated.status_code, 503)  # Authenticated, but no runner configured.

    def test_authenticated_loopback_runner_uses_local_jdk_execution(self):
        with (
            TestClient(
                transformation.runner_app,
                base_url="http://127.0.0.1",
                client=("127.0.0.1", 50000),
            ) as relay,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local", "CPI_RUNNER_TOKEN": "fixture-token"}),
            patch.object(transformation, "_run_local", return_value=({"output": "ok"}, 200)) as run,
        ):
            response = relay.post(
                ENDPOINT,
                json=GROOVY_REQUEST,
                headers={"Authorization": "Bearer fixture-token"},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "output": "ok", "outputFormat": "TXT", "headerFormats": {}, "exchangePropertyFormats": {},
        })
        run.assert_called_once()

    def test_web_app_relays_to_the_isolated_runner_with_service_credentials(self):
        create_client = httpx.AsyncClient
        transport = httpx.ASGITransport(app=transformation.runner_app)

        with (
            patch.dict(os.environ, {"CPI_RUNNER_URL": "https://runner.test" + ENDPOINT,
                                    "CPI_RUNNER_TOKEN": "fixture-token", "CPI_RUNNER_IMAGE": "test-runner"}),
            patch.object(httpx, "AsyncClient", side_effect=lambda **kwargs: create_client(transport=transport, **kwargs)),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", side_effect=[
                ({"output": "<out/>"}, 200),
                ({"output": "<result/>", "exchangeProperties": {"Retained": '{"id": 1}'}}, 200),
            ]) as run,
        ):
            response = self.client.post(ENDPOINT, json=XSLT_REQUEST, headers={"Authorization": "Bearer browser-token"})
            groovy = self.client.post(ENDPOINT, json={
                **GROOVY_REQUEST,
                "inputs": [*GROOVY_REQUEST["inputs"][:2], {
                    "id": "props", "role": "exchangeProperties", "format": "JSON",
                    "content": json.dumps({"Retained": '{"id": 1}'}), "formats": {"Retained": "JSON"},
                }],
            })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"output": "<out/>", "outputFormat": "XML"})
        self.assertEqual(json.loads(run.call_args_list[0].args[0])["parameters"]["extra"],
                         {"format": "XML", "value": "<n><item>tree</item></n>"})
        self.assertEqual(groovy.status_code, 200)
        self.assertEqual(groovy.json()["exchangePropertyFormats"], {"Retained": "JSON"})

    def test_local_execution_rejects_remote_or_proxied_requests(self):
        with (
            TestClient(self.client.app, base_url="http://localhost", client=("127.0.0.1", 50000)) as loopback,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local"}),
            patch.object(transformation, "_run_local") as run,
        ):
            remote = self.client.post(ENDPOINT, json=GROOVY_REQUEST, headers={"Host": "localhost"})
            rebinding = loopback.post(ENDPOINT, json=GROOVY_REQUEST, headers={"Host": "example.test"})
            proxied = loopback.post(ENDPOINT, json=GROOVY_REQUEST, headers={"X-Forwarded-For": "127.0.0.1"})
        self.assertEqual([remote.status_code, rebinding.status_code, proxied.status_code], [403, 403, 403])
        run.assert_not_called()

    def test_local_mode_reports_missing_java(self):
        with (
            TestClient(self.client.app, base_url="http://localhost", client=("127.0.0.1", 50000)) as loopback,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local"}),
            patch.object(transformation.shutil, "which", return_value=None) as which,
        ):
            response = loopback.post(ENDPOINT, json=GROOVY_REQUEST)
        self.assertEqual(response.status_code, 503)
        self.assertIn("JDK 17", response.json()["error"])
        which.assert_called_once_with("java")

    def test_udf_is_rejected_for_xslt_mode(self):
        response = self.client.post(ENDPOINT, json={
            "transformation_type": "xslt",
            "transform_script": XSLT,
            "inputs": [{"id": "payload", "role": "payload", "format": "XML", "content": "<in/>"}],
            "udf": {"function": "sample", "args": ["abc"]},
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn("Groovy", response.json()["error"])

    def test_udf_allows_omitted_payload_and_builds_udf_job(self):
        job = build_job({
            "transformation_type": "groovy",
            "transform_script": "import com.sap.it.api.mapping.*\ndef String greet(String name, MappingContext context) { return 'hi ' + name }",
            "inputs": [
                {"id": "headers", "role": "headers", "format": "JSON", "content": '{"Lang":"en"}'},
            ],
            "udf": {"function": "greet", "args": ["world"]},
        })
        self.assertEqual(job["body"], "")
        self.assertIsNone(job["body_format"])
        self.assertEqual(job["headers"], {"Lang": "en"})
        self.assertEqual(job["udf"], {"function": "greet", "args": ["world"]})

        with (
            patch.dict(os.environ, {"CPI_RUNNER_IMAGE": "test-runner", "CPI_RUNNER_URL": ""}),
            patch.object(transformation.shutil, "which", return_value="docker"),
            patch.object(transformation, "_run_isolated", return_value=({
                "output": "hi world", "headers": {"Lang": "en"}, "exchangeProperties": {},
            }, 200)) as run,
        ):
            response = self.client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": "import com.sap.it.api.mapping.*\ndef String greet(String name, MappingContext context) { return 'hi ' + name }",
                "udf": {"function": "greet", "args": ["world"]},
            })
        self.assertEqual(response.status_code, 200)
        sent_job = json.loads(run.call_args.args[0])
        self.assertEqual(sent_job["udf"], {"function": "greet", "args": ["world"]})
        self.assertEqual(response.json()["output"], "hi world")


@unittest.skipUnless(
    shutil.which("javac") and (Path(__file__).resolve().parents[1] / "runner" / "groovy-runner.jar").is_file(),
    "Local integration requires a JDK and runner/groovy-runner.jar.",
)
class LocalRunnerTest(unittest.TestCase):
    def test_rest_api_executes_both_languages_without_docker(self):
        app = FastAPI()
        app.include_router(transformation.router)
        with (
            TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local", "CPI_RUNNER_IMAGE": "", "CPI_RUNNER_URL": ""}),
        ):
            groovy = client.post(ENDPOINT, json=GROOVY_REQUEST)
            self.assertEqual(groovy.json(), {
                "output": EXPECTED_GROOVY, "outputFormat": "TXT",
                "headers": {"Source": "CPI"}, "headerFormats": {"Source": "TXT"},
                "exchangeProperties": {"Count": 2}, "exchangePropertyFormats": {"Count": "JAVA"},
            })
            xslt = client.post(ENDPOINT, json=XSLT_REQUEST)
            self.assertEqual(ElementTree.fromstring(xslt.json()["output"]).text, EXPECTED_XML)
            self.assertEqual(xslt.json()["outputFormat"], "XML")

    def test_local_runner_captures_logs_for_groovy_and_xslt(self):
        app = FastAPI()
        app.include_router(transformation.router)
        groovy_script = """
import com.sap.gateway.ip.core.customdev.util.Message
import org.slf4j.LoggerFactory

def Message processData(Message message) {
    def logger = LoggerFactory.getLogger('cpi.test.logger')
    println 'stdout line'
    System.err.println 'stderr line'
    logger.info('slf4j info line')
    def log = messageLogFactory.getMessageLog(message)
    log?.setStringProperty('Step', 'one')
    log?.addAttachmentAsString('Trace', 'hello attachment', 'text/plain')
    message.setBody('clean-body')
    return message
}
"""
        xslt_script = """<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
    <xsl:template match="/">
        <xsl:message>xslt trace line</xsl:message>
        <out><xsl:value-of select="/root/text()"/></out>
    </xsl:template>
</xsl:stylesheet>
"""
        with (
            TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local", "CPI_RUNNER_IMAGE": "", "CPI_RUNNER_URL": ""}),
        ):
            groovy_res = client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": groovy_script,
                "input_payload": "input",
            })
            self.assertEqual(groovy_res.status_code, 200)
            groovy_body = groovy_res.json()
            self.assertEqual(groovy_body["output"], "clean-body")
            self.assertIn("stdout line", groovy_body["logs"])
            self.assertIn("stderr line", groovy_body["logs"])
            self.assertIn("slf4j info line", groovy_body["logs"])
            self.assertIn("[MessageLog.prop] Step=one", groovy_body["logs"])
            self.assertIn("[MessageLog] Trace: hello attachment", groovy_body["logs"])

            xslt_res = client.post(ENDPOINT, json={
                "transformation_type": "xslt",
                "transform_script": xslt_script,
                "input_payload": "<root>ok</root>",
            })
            self.assertEqual(xslt_res.status_code, 200)
            xslt_body = xslt_res.json()
            self.assertEqual(ElementTree.fromstring(xslt_body["output"]).text, "ok")
            self.assertIn("xslt trace line", xslt_body["logs"])

    def test_local_runner_truncates_excessive_logs_and_preserves_error_logs(self):
        app = FastAPI()
        app.include_router(transformation.router)
        noisy_script = """
import com.sap.gateway.ip.core.customdev.util.Message

def Message processData(Message message) {
    def chunk = 'X' * 1024
    80.times { println chunk }
    message.setBody('done')
    return message
}
"""
        failing_script = """
import com.sap.gateway.ip.core.customdev.util.Message

def Message processData(Message message) {
    println 'before failure'
    throw new RuntimeException('boom from script')
}
"""
        with (
            TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local", "CPI_RUNNER_IMAGE": "", "CPI_RUNNER_URL": ""}),
        ):
            noisy = client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": noisy_script,
                "input_payload": "in",
            })
            self.assertEqual(noisy.status_code, 200)
            self.assertEqual(noisy.json()["output"], "done")
            self.assertIn("...[logs truncated after 64 KiB]", noisy.json()["logs"])

            failed = client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": failing_script,
                "input_payload": "in",
            })
            self.assertEqual(failed.status_code, 422)
            failed_body = failed.json()
            self.assertIn("boom from script", failed_body["error"])
            self.assertIn("before failure", failed_body["logs"])

    def test_pass_through_retains_payload_and_per_property_formats(self):
        app = FastAPI()
        app.include_router(transformation.router)
        java_value = {"items": [{"id": 1}]}
        json_text = '{"items": [{"id": 1}]}'
        properties = {"JsonDoc": json_text, "JavaMap": java_value, "XmlText": "<item/>"}
        formats = {"JsonDoc": "JSON", "JavaMap": "JAVA", "XmlText": "XML"}
        script = """
import groovy.json.JsonSlurper
def processData(message) {
    def slurper = new JsonSlurper()
    def body = message.getBody()
    %s
    for (def metadata : [message.getHeaders(), message.getProperties()]) {
        assert metadata.JsonDoc instanceof String
        assert slurper.parseText(metadata.JsonDoc).items[0].id == 1
        assert metadata.JavaMap instanceof Map
        assert metadata.JavaMap.items instanceof List
        assert metadata.JavaMap.items[0].id == 1
    }
    return message
}
"""
        with (
            TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local"}),
        ):
            for fmt, body, assertion in (
                ("JSON", json_text, "assert body instanceof String && slurper.parseText(body).items[0].id == 1"),
                ("JAVA", '{"items":[{"id":1}]}', "assert body instanceof Map && body.items instanceof List"),
                ("XML", "<body/>", ""),
                ("TXT", "a,b", ""),
                ("TXT", "<literal/>", ""),
            ):
                with self.subTest(format=fmt):
                    response = client.post(ENDPOINT, json={
                        "transform_script": script % assertion,
                        "inputs": [
                            {"id": "payload", "format": fmt, "content": body},
                            {"id": "headers", "role": "headers", "content": json.dumps(properties), "formats": formats},
                            {"id": "props", "role": "exchangeProperties", "format": "JSON",
                             "content": json.dumps(properties), "formats": formats},
                        ],
                    })
                    self.assertEqual(response.status_code, 200, response.text)
                    result = response.json()
                    self.assertEqual(result["outputFormat"], fmt)
                    self.assertEqual(result["output"], body)
                    self.assertEqual(result["headers"], properties)
                    self.assertEqual(result["headerFormats"], formats)
                    self.assertEqual(result["exchangeProperties"], properties)
                    self.assertEqual(result["exchangePropertyFormats"], formats)

    def test_local_runner_executes_single_value_and_queue_udfs(self):
        app = FastAPI()
        app.include_router(transformation.router)
        single_udf = """
import com.sap.it.api.mapping.*

def String combine(String val, MappingContext context) {
    def prefix = context.getHeader('Prefix') ?: 'EMPTY'
    def tag = context.getProperty('Tag') ?: 'DEFAULT'
    context.setProperty('Visited', 'yes')
    return "${prefix}:${tag}:${val}"
}
"""
        queue_udf = """
import com.sap.it.api.mapping.*

public void filterPositive(String[] labels, int[] counts, Output output) {
    for (int i = 0; i < labels.length; i++) {
        if (output.isSuppress(labels[i]) || counts[i] <= 0) {
            output.addSuppress()
        } else {
            output.addValue("${labels[i]}=${counts[i]}")
        }
        if (i == 1) {
            output.addContextChange()
        }
    }
    output.addValue(true)
}
"""
        with (
            TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "local", "CPI_RUNNER_IMAGE": "", "CPI_RUNNER_URL": ""}),
        ):
            single = client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": single_udf,
                "inputs": [
                    {"id": "headers", "role": "headers", "format": "JSON", "content": '{"Prefix":"HDR"}'},
                    {"id": "exchangeProperties", "role": "exchangeProperties", "format": "JSON", "content": '{"Tag":"PROP"}'},
                ],
                "udf": {"function": "combine", "args": ["abc"]},
            })
            self.assertEqual(single.status_code, 200, single.text)
            self.assertEqual(single.json()["output"], "HDR:PROP:abc")
            self.assertEqual(single.json()["exchangeProperties"]["Visited"], "yes")

            queue = client.post(ENDPOINT, json={
                "transformation_type": "groovy",
                "transform_script": queue_udf,
                "udf": {"function": "filterPositive", "args": [["alpha", "SUPPRESS", "beta"], [2, 5, 0]]},
            })
            self.assertEqual(queue.status_code, 200, queue.text)
            self.assertEqual(queue.json()["outputFormat"], "JSON")
            self.assertEqual(
                json.loads(queue.json()["output"]),
                ["alpha=2", "SUPPRESS", "CONTEXT_CHANGE", "SUPPRESS", True],
            )


@unittest.skipUnless(os.environ.get("CPI_TEST_RUNNER_JAR"), "Set CPI_TEST_RUNNER_JAR to test the Java worker.")
class JavaWorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        jar = Path(os.environ["CPI_TEST_RUNNER_JAR"]).resolve(strict=True)
        source = Path(__file__).resolve().parents[1] / "runner" / "CpiRunner.java"
        compiled = tempfile.TemporaryDirectory()
        cls.addClassCleanup(compiled.cleanup)
        subprocess.run(["javac", "-encoding", "UTF-8", "-cp", str(jar),
                        "-d", compiled.name, str(source)], check=True, timeout=30)
        cls.command = ["java", "-cp", os.pathsep.join((compiled.name, str(jar))), "CpiRunner"]

    def run_fixture(self, request):
        result = subprocess.run(self.command, input=json.dumps(build_job(request)).encode(),
                                capture_output=True, check=True, timeout=10)
        return json.loads(result.stdout)

    def test_groovy_reads_body_headers_and_typed_exchange_properties(self):
        self.assertEqual(self.run_fixture(GROOVY_REQUEST), {
            "output": EXPECTED_GROOVY, "headers": {"Source": "CPI"},
            "exchangeProperties": {"Count": 2},
        })

    def test_groovy_java_payload_and_output_are_native_objects_with_json_display(self):
        result = self.run_fixture({
            "output_format": "JAVA",
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) {
    def input = message.getBody()
    assert input instanceof Map
    assert input.items instanceof List
    assert input.items[0] instanceof Map
    message.setBody([firstSku: input.items[0].sku, count: input.items.size()])
    return message
}
""",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "JAVA",
                 "content": '{"items":[{"sku":"A"},{"sku":"B"}]}'},
            ],
        })
        self.assertEqual(json.loads(result["output"]), {"firstSku": "A", "count": 2})
        self.assertEqual(result["outputFormat"], "JAVA")

    def test_groovy_pass_through_preserves_payload_and_metadata_values(self):
        body = "<root><item>A</item></root>"
        headers = {"Context": {"enabled": True}}
        properties = {
            "javaObj": {"items": [{"sku": "A"}]},
            "jsonObj": {"count": 2},
            "xmlProp": "<item>A</item>",
        }
        result = self.run_fixture({
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) { return message }
""",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "XML", "content": body},
                {"id": "headers", "role": "headers", "format": "JSON", "content": json.dumps(headers)},
                {"id": "exchangeProperties", "role": "exchangeProperties", "format": "JSON",
                 "content": json.dumps(properties)},
            ],
        })
        self.assertEqual(result["output"], body)
        self.assertEqual(result["headers"], headers)
        self.assertEqual(result["exchangeProperties"], properties)

        java_body = {"message": "native object", "items": [{"id": 1}]}
        java_result = self.run_fixture({
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) { return message }
""",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "JAVA", "content": json.dumps(java_body)},
            ],
        })
        self.assertEqual(json.loads(java_result["output"]), java_body)
        self.assertEqual(java_result["outputFormat"], "JAVA")

    def test_groovy_receives_nested_json_metadata_as_native_maps_and_lists(self):
        result = self.run_fixture({
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) {
    def quote = message.getProperty('quoteObj')
    assert quote instanceof Map
    assert quote.Bill_To_Name__r instanceof Map
    assert quote.LineItems instanceof List
    assert quote.LineItems[0] instanceof Map
    assert message.getHeader('X-Context').flags instanceof List
    message.setBody(quote.LineItems[0].Product + ':' + quote.Bill_To_Name__r.Name)
    return message
}
""",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "TXT", "content": "payload"},
                {"id": "headers", "role": "headers", "format": "JSON",
                 "content": '{"X-Context":{"flags":["ready","quoted"]}}'},
                {"id": "exchangeProperties", "role": "exchangeProperties", "format": "JSON",
                 "content": '{"quoteObj":{"Bill_To_Name__r":{"Name":"Example Account"},'
                            '"LineItems":[{"Product":"A","Quantity":2},{"Product":"B","Quantity":1}]}}'},
            ],
        })
        self.assertEqual(result["output"], "A:Example Account")
        self.assertEqual(result["exchangeProperties"]["quoteObj"]["LineItems"][0]["Quantity"], 2)

    def test_groovy_starter_returns_the_input_body_unchanged(self):
        body = '{"message":"Hello World"}'
        result = self.run_fixture({
            "transform_script": GROOVY_STARTER,
            "input_payload": body,
        })
        self.assertEqual(result, {"output": body, "headers": {}, "exchangeProperties": {}})

    def test_groovy_executes_with_mock_secure_store_logging_and_attachments(self):
        result = self.run_fixture({
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.AttachmentWrapper
import com.sap.gateway.ip.core.customdev.util.Message
import com.sap.it.api.ITApiFactory
import com.sap.it.api.securestore.SecureStoreService
import javax.mail.util.ByteArrayDataSource

Message processData(Message message) {
    def store = ITApiFactory.getService(SecureStoreService.class, null)
    def first = store.getUserCredential('one')
    def second = store.getUserCredential('two')
    assert first.username && first.username == second.username
    assert first.password.length > 0 && first.password.toList() == second.password.toList()
    assert store.getAccesTokenForOauth2AuthorizationCodeCredential('one').accessToken

    assert message.getAttachments().isEmpty()
    def text = message.getBody(BufferedReader).readLine()
    def attachment = new AttachmentWrapper(new ByteArrayDataSource(text, 'text/plain'))
    message.addAttachmentObject('result', attachment)
    message.setAttachmentHeader('X-Result', 'ok', attachment)
    message.setAttachments(message.getAttachments())
    def saved = message.getAttachmentWrapperObjects()['result']
    assert message.getAttachmentHeader('x-result', saved) == 'ok'
    assert message.getAttachmentsSize() == 7

    messageLogFactory.getMessageLog(message)?.addAttachmentAsString('result', text, 'text/plain')
    message.setBody(message.getAttachments()['result'].inputStream.getText('UTF-8'))
    return message
}
""",
            "input_payload": "payload\nignored",
        })
        self.assertEqual(result["output"], "payload")
        self.assertEqual(result["headers"], {})
        self.assertEqual(result["exchangeProperties"], {})
        self.assertEqual(result["logs"].splitlines(), ["[MessageLog] result: payload"])

    def test_groovy_returns_updated_headers_and_exchange_properties(self):
        result = self.run_fixture({
            "transform_script": """
import com.sap.gateway.ip.core.customdev.util.Message
Message processData(Message message) {
    message.setHeader('Processed', true)
    message.setProperty('ResultInfo', [count: 2, valid: true])
    return message
}
""",
            "input_payload": "payload",
            "inputs": [
                {"id": "payload", "role": "payload", "format": "TXT", "content": "payload"},
                {"id": "headers", "role": "headers", "format": "JSON", "content": '{"Source":"CPI"}'},
                {"id": "exchangeProperties", "role": "exchangeProperties", "format": "JSON",
                 "content": '{"Region":"EMEA"}'},
            ],
        })
        self.assertEqual(result, {
            "output": "payload",
            "headers": {"Source": "CPI", "Processed": True},
            "exchangeProperties": {"Region": "EMEA", "ResultInfo": {"count": 2, "valid": True}},
        })

    def test_xslt_distinguishes_string_from_xml_document_node(self):
        result = self.run_fixture(XSLT_REQUEST)
        self.assertEqual(ElementTree.fromstring(result["output"]).text, EXPECTED_XML)

    def test_xslt_starter_returns_the_input_document_unchanged(self):
        body = "<root><message>Hello World</message></root>"
        result = self.run_fixture({
            "transformation_type": "xslt",
            "transform_script": XSLT_STARTER,
            "input_payload": body,
        })
        self.assertEqual(
            ElementTree.tostring(ElementTree.fromstring(result["output"])),
            ElementTree.tostring(ElementTree.fromstring(body)),
        )

    def test_xslt_rejects_doctype_in_payload_or_parameter(self):
        for index in (0, 2):
            with self.subTest(index=index):
                inputs = [item.copy() for item in XSLT_REQUEST["inputs"]]
                inputs[index]["content"] = "<!DOCTYPE in><in/>"
                response = self.run_fixture({**XSLT_REQUEST, "inputs": inputs})
                self.assertIn("DOCTYPE", response["error"])

    def test_xslt_requires_well_formed_xml_output(self):
        script = """<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
          <xsl:template match="/">text only</xsl:template>
        </xsl:stylesheet>"""
        result = self.run_fixture({"transformation_type": "xslt", "transform_script": script, "input_payload": "<in/>"})
        self.assertIn("well-formed XML", result["error"])

    def test_xslt_does_not_load_stylesheet_includes(self):
        script = """<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
          <xsl:include href="common.xsl"/>
        </xsl:stylesheet>"""
        result = self.run_fixture({"transformation_type": "xslt", "transform_script": script, "input_payload": "<in/>"})
        self.assertIn("External stylesheet resources are disabled", result["error"])

    def test_groovy_udf_single_value_and_queue_execution(self):
        single = self.run_fixture({
            "transformation_type": "groovy",
            "transform_script": """
import com.sap.it.api.mapping.*

def String resolve(String key, MappingContext context) {
    def h = context.getHeader(key)
    context.setHeader('Echo', h)
    context.setProperty('Seen', key)
    return h == null ? 'MISSING' : h.toString()
}
""",
            "inputs": [
                {"id": "headers", "role": "headers", "format": "JSON", "content": '{"X-Code":"OK"}'},
            ],
            "udf": {"function": "resolve", "args": ["X-Code"]},
        })
        self.assertEqual(single["output"], "OK")
        self.assertEqual(single["headers"]["Echo"], "OK")
        self.assertEqual(single["exchangeProperties"]["Seen"], "X-Code")

        queue = self.run_fixture({
            "transformation_type": "groovy",
            "transform_script": """
import com.sap.it.api.mapping.*

def void mapValues(String[] vals, int[] nums, Output output, MappingContext context) {
    for (int i = 0; i < vals.length; i++) {
        if (nums[i] > 1) {
            output.addValue(vals[i] + ':' + context.getProperty('Stage'))
        } else {
            output.addSuppress()
        }
    }
    output.addContextChange()
    output.addValue(false)
}
""",
            "inputs": [
                {"id": "props", "role": "exchangeProperties", "format": "JSON", "content": '{"Stage":"TEST"}'},
            ],
            "udf": {"function": "mapValues", "args": [["a", "b"], [3, 0]]},
        })
        self.assertEqual(queue["outputFormat"], "JSON")
        self.assertEqual(json.loads(queue["output"]), ["a:TEST", "SUPPRESS", "CONTEXT_CHANGE", False])

    def test_groovy_udf_multi_output_middle_position_and_zero_data_args(self):
        multi = self.run_fixture({
            "transformation_type": "groovy",
            "transform_script": """
import com.sap.it.api.mapping.*

public void partitionTokens(String[] tokens, Output headQueue, Output tailQueue, String sep, MappingContext context) {
    context.setHeader('Count', tokens.length)
    context.setProperty('SepUsed', sep)
    for (String t : tokens) {
        def parts = t.split(sep, 2)
        headQueue.addValue(parts[0])
        tailQueue.addValue(parts.length > 1 ? parts[1] : '')
    }
}
""",
            "udf": {
                "function": "partitionTokens",
                "args": [["k1:v1", "k2:v2"], ":"],
                "output_names": ["headQueue", "tailQueue"],
            },
        })
        self.assertEqual(multi["outputFormat"], "JSON")
        self.assertEqual(json.loads(multi["output"]), {"headQueue": ["k1", "k2"], "tailQueue": ["v1", "v2"]})
        self.assertEqual(multi["headers"]["Count"], 2)
        self.assertEqual(multi["exchangeProperties"]["SepUsed"], ":")

        zero_arg = self.run_fixture({
            "transformation_type": "groovy",
            "transform_script": """
import com.sap.it.api.mapping.*

def String readContextLabel(MappingContext context) {
    return context.getHeader('Label') ?: 'UNSET'
}
""",
            "inputs": [
                {"id": "headers", "role": "headers", "format": "JSON", "content": '{"Label":"DEMO"}'},
            ],
            "udf": {"function": "readContextLabel", "args": []},
        })
        self.assertEqual(zero_arg["output"], "DEMO")


@unittest.skipUnless(os.environ.get("CPI_TEST_RUNNER_IMAGE"), "Set CPI_TEST_RUNNER_IMAGE for Docker integration.")
class IsolatedRunnerTest(unittest.TestCase):
    def test_rest_api_executes_both_languages_in_docker(self):
        app = FastAPI()
        app.include_router(transformation.router)
        with (
            TestClient(app) as client,
            patch.dict(os.environ, {"CPI_RUNNER_MODE": "", "CPI_RUNNER_IMAGE": os.environ["CPI_TEST_RUNNER_IMAGE"], "CPI_RUNNER_URL": ""}),
        ):
            groovy = client.post(ENDPOINT, json=GROOVY_REQUEST)
            self.assertEqual(groovy.json(), {"output": EXPECTED_GROOVY})
            xslt = client.post(ENDPOINT, json=XSLT_REQUEST)
            self.assertEqual(ElementTree.fromstring(xslt.json()["output"]).text, EXPECTED_XML)
