import base64
import json
import zlib


def create_legacy_test_token():
    envelope = {
        "input": {
            "body": json.dumps(
                {"orderId": "ORD-1001", "status": "NEW", "items": [{"sku": "SKU-1", "quantity": 2}]},
                separators=(",", ":"),
            ),
            "headers": {
                "content-type": "application/json",
                "x-correlation-id": "manual-test-001",
                "x-source": "browser-token-generator",
            },
            "properties": {
                "xmlProperty": "<order><id>ORD-1001</id><status>NEW</status></order>",
                "jsonProperty": '{"region":"EMEA","priority":2}',
                "textProperty": "Plain text exchange property",
                "javaObjectProperty": "{Engineering=[Alice, Charlie], Design=[Bob, Diana]}",
            },
        },
        "script": {
            "code": "def processData(message) { message }",
            "function": "processData",
        },
    }

    raw_json = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    compressor = zlib.compressobj(level=9, wbits=-15)
    compressed = compressor.compress(raw_json) + compressor.flush()
    return base64.urlsafe_b64encode(compressed).decode("ascii").rstrip("=")


if __name__ == "__main__":
    print(create_legacy_test_token())
