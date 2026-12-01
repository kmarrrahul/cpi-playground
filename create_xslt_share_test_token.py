import base64
import json
import zlib


def create_xslt_share_test_token():
    stylesheet = """<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="3.0"
    xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
    xmlns:xs="http://www.w3.org/2001/XMLSchema"
    xmlns:p="urn:cpi:params"
    exclude-result-prefixes="xs p">
  <xsl:param name="region" select="'DEFAULT'"/>
  <xsl:param name="label" as="xs:string"/>
  <xsl:param name="p:sourceSystem" as="xs:string"/>
  <xsl:param name="taxTable" as="document-node()"/>
  <xsl:param name="payload" as="xs:string"/>

  <xsl:template match="/order">
    <xsl:message select="concat('Processing order ', @id, ' in region ', $region)"/>
    <enrichedOrder id="{@id}" region="{$region}" source="{$p:sourceSystem}" paramPayload="{$payload}">
      <labelLiteral><xsl:value-of select="$label"/></labelLiteral>
      <taxRate><xsl:value-of select="$taxTable/rates/rate[@region = $region]"/></taxRate>
      <totalQty><xsl:value-of select="sum(item/@qty)"/></totalQty>
    </enrichedOrder>
  </xsl:template>
</xsl:stylesheet>
"""

    envelope = {
        "xml": '<order id="ORD-1001"><item sku="SKU-1" qty="2"/><item sku="SKU-2" qty="3"/></order>',
        "xslt": stylesheet,
        "headers": [
            {"name": "region", "value": "EMEA"},
            {"name": "label", "value": "<tag>literal-string</tag>"},
            {"name": "p:sourceSystem", "value": "S4HANA"},
            {"name": "payload", "value": "header-named-payload"},
            {"name": "x-correlation-id", "value": "manual-xslt-test-001"},
        ],
        "properties": [
            {"name": "region", "value": "APAC"},
            {
                "name": "taxTable",
                "value": '<rates><rate region="EMEA">0.20</rate><rate region="APAC">0.10</rate></rates>',
            },
            {"name": "extraXmlProperty", "value": '<config mode="strict"/>'},
            {"name": "noteProperty", "value": "Plain text exchange property"},
        ],
    }

    raw_json = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    compressor = zlib.compressobj(level=9, wbits=-15)
    compressed = compressor.compress(raw_json) + compressor.flush()
    return base64.urlsafe_b64encode(compressed).decode("ascii").rstrip("=")


if __name__ == "__main__":
    token = create_xslt_share_test_token()
    print(f"#share/{token}")
    print(f"\nhttp://127.0.0.1:8080/#share/{token}")
