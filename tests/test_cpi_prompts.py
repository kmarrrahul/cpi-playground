import pytest

from app.core.prompts import (
    cpi_generate_input_from_transform,
    cpi_generate_transform_from_expected,
    cpi_generate_transform_from_input,
)


@pytest.mark.parametrize("build_prompt", [cpi_generate_transform_from_input, cpi_generate_transform_from_expected])
def test_groovy_generation_keeps_tenant_apis_and_explains_runner_limits(build_prompt):
    prompt = build_prompt({
        "transformation_type": "groovy",
        "prompt": "Read the configured Secure Store alias from a property and process an XML attachment.",
    })

    assert "message.getHeader(name, Type)" in prompt
    assert "message.getProperty(name)" in prompt
    assert "groovy.json.JsonSlurper" in prompt
    assert "groovy.xml.XmlSlurper" in prompt
    assert "message.getAttachmentWrapperObjects()" in prompt
    assert "The playground does not supply or return message attachments." in prompt
    assert "ITApiFactory.getService(SecureStoreService.class, null)" in prompt
    assert "Secure Store returns fixed, non-empty mock credentials and tokens" in prompt
    assert "Keep requested tenant dependencies" in prompt
    assert "Do not rely on external services or files." not in prompt
    assert "Return only the complete script in a fenced `groovy` code block." in prompt


def test_groovy_input_generation_does_not_include_script_generation_rules():
    prompt = cpi_generate_input_from_transform({"transformation_type": "groovy"})

    assert "## SAP Integration Suite Groovy rules" not in prompt
    assert "Return only the JSON payload in a fenced `json` code block." in prompt


def test_expected_output_prompt_includes_groovy_headers_and_exchange_properties():
    prompt = cpi_generate_transform_from_expected({
        "transformation_type": "groovy",
        "inputs": [
            {
                "id": "headers",
                "role": "headers",
                "format": "JSON",
                "content": '{"X-Source":"CPI"}',
            },
            {
                "id": "exchangeProperties",
                "role": "exchangeProperties",
                "format": "JSON",
                "content": '{"OrderID":"ORD-1"}',
            },
        ],
        "expected_output": '{"processed":true}',
        "expected_headers": {"X-Processed": True},
        "expected_exchange_properties": {"ProcessingRegion": "EMEA"},
    })

    assert "Headers (headers, JSON)" in prompt
    assert "Exchange Properties (exchangeProperties, JSON)" in prompt
    assert '"X-Processed": true' in prompt
    assert '"ProcessingRegion": "EMEA"' in prompt
    assert "message.setHeader(name, value)" in prompt
    assert "message.setProperty(name, value)" in prompt


def test_expected_output_prompt_derives_metadata_dynamically_from_input_samples():
    prompt = cpi_generate_transform_from_expected({
        "transformation_type": "groovy",
        "inputs": [
            {
                "id": "exchangeProperties",
                "role": "exchangeProperties",
                "format": "JSON",
                "content": '{"OrderID":"sample-OrderID"}',
            },
        ],
        "expected_output": '{"message":"Hello World"}',
        "expected_exchange_properties": {"OrderStatus": "Processed_sample-OrderID"},
    })

    assert "do not hard-code sample input values" in prompt
    assert "message.getProperty('OrderID')" in prompt
    assert "do not set it to the literal `Processed_sample-OrderID`" in prompt


def test_java_payload_and_output_prompts_explain_json_representation_and_native_types():
    prompt = cpi_generate_transform_from_expected({
        "transformation_type": "groovy",
        "inputs": [
            {"id": "payload", "role": "payload", "format": "JAVA",
             "content": '{"items":[{"sku":"A"}]}'},
        ],
        "expected_output": '{"firstSku":"A"}',
        "output_format": "JAVA",
    })

    assert "Java object (JSON representation)" in prompt
    assert "JSON-format payloads, headers, and exchange properties are Strings. Use JsonSlurper.parseText" in prompt
    assert "native Java values (Maps, Lists, and nested combinations)" in prompt
    assert "## Expected JAVA output" in prompt
    assert "set the message body to the required Map, List, or nested combination" in prompt


def test_expected_output_prompt_includes_xslt_input_and_expected_xml():
    prompt = cpi_generate_transform_from_expected({
        "transformation_type": "xslt",
        "inputs": [
            {"id": "payload", "role": "payload", "format": "XML", "content": "<order><id>ORD-1</id></order>"},
        ],
        "expected_output": "<result><id>ORD-1</id></result>",
        "output_format": "XML",
    })

    assert "SAP Integration Suite XSLT expert" in prompt
    assert "## SAP Integration Suite Groovy rules" not in prompt
    assert "Payload (payload, XML)" in prompt
    assert "<order><id>ORD-1</id></order>" in prompt
    assert "<result><id>ORD-1</id></result>" in prompt
    assert "Write a XSLT transformation that produces XML output." in prompt


def test_groovy_sap_integration_suite_prompt_is_explicit_and_avoids_non_udf_term():
    prompt = cpi_generate_transform_from_input({
        "transformation_type": "groovy",
        "prompt": "Format message body as JSON.",
    })
    assert "Groovy for SAP Integration Suite" in prompt
    assert "non-udf" not in prompt.lower()
    assert "## SAP Integration Suite Message Mapping Groovy UDF rules" not in prompt


@pytest.mark.parametrize("build_prompt", [cpi_generate_transform_from_input, cpi_generate_transform_from_expected])
def test_groovy_udf_prompt_targets_udf_rules_and_excludes_process_data_boilerplate(build_prompt):
    prompt = build_prompt({
        "transformation_type": "groovy",
        "inputs": [
            {"id": "headers", "role": "headers", "format": "JSON", "content": '{"Region":"NA"}'},
        ],
        "udf": {
            "function": "splitTagPairs",
            "args": [["EAST:101", "WEST:202"], ":"],
            "output_names": ["groupOut", "codeOut"],
        },
        "expected_output": '{"groupOut":["EAST","WEST"],"codeOut":["101","202"]}',
        "expected_headers": {"TagCount": 2},
        "output_format": "JSON",
        "prompt": "Split each tag on separator.",
    })

    assert "Groovy for UDF" in prompt
    assert "non-udf" not in prompt.lower()
    assert "## SAP Integration Suite Message Mapping Groovy UDF rules" in prompt
    assert "## SAP Integration Suite Groovy rules" not in prompt
    assert "Do NOT define `processData(Message message)`" in prompt
    assert "Function name: `splitTagPairs`" in prompt
    assert 'Output queue parameters (multi-Output, JSON object keys): `["groupOut", "codeOut"]`' in prompt
    assert "message.getBody()" not in prompt
    assert "context.setHeader(name, value)" in prompt or "setHeader" in prompt


def test_groovy_udf_reverse_prompt_requests_json_args_array():
    prompt = cpi_generate_input_from_transform({
        "transformation_type": "groovy",
        "udf": {"function": "sampleFn", "args": ["x"]},
        "expected_output": "OUT",
    })
    assert "Groovy for UDF" in prompt
    assert "JSON array of sample UDF arguments" in prompt
    assert "non-udf" not in prompt.lower()
