// Built-in fictional examples for Groovy, Groovy (UDF), and XSLT.

const CPI_PLAYGROUND_EXAMPLES = [
  // ── Groovy ──────────────────────────────────────────────────────────────
  {
    id: 'groovy-json-cart-summary',
    group: 'groovy',
    transformationType: 'groovy',
    badge: 'JSON',
    title: 'Cart Summary & Totals',
    description: 'Calculates subtotal from JSON items using Currency header and TaxRate property.',
    outputFormat: 'JSON',
    payload: {
      format: 'JSON',
      content: JSON.stringify({
        cartId: 'CART-701',
        items: [
          { title: 'Notebook', qty: 2, unitPrice: 12.5 },
          { title: 'Pen Set', qty: 1, unitPrice: 8.0 },
        ],
      }, null, 2),
    },
    headers: [
      { name: 'Currency', format: 'TXT', content: 'EUR' },
    ],
    exchangeProperties: [
      { name: 'TaxRate', format: 'JAVA', content: '0.1' },
    ],
    script: `import com.sap.gateway.ip.core.customdev.util.Message
import groovy.json.JsonOutput
import groovy.json.JsonSlurper

def Message processData(Message message) {
    def data = new JsonSlurper().parseText(message.getBody(String))
    def currency = message.getHeader('Currency', String) ?: 'USD'
    def taxRate = (message.getProperty('TaxRate') ?: 0) as BigDecimal

    BigDecimal subtotal = data.items.inject(BigDecimal.ZERO) { acc, item ->
        acc + ((item.qty as BigDecimal) * (item.unitPrice as BigDecimal))
    }
    BigDecimal tax = (subtotal * taxRate).setScale(2, BigDecimal.ROUND_HALF_UP)
    BigDecimal total = subtotal + tax

    message.setHeader('ItemCount', data.items.size())
    message.setBody(JsonOutput.prettyPrint(JsonOutput.toJson([
        cartId: data.cartId,
        currency: currency,
        subtotal: subtotal,
        tax: tax,
        total: total,
    ])))
    return message
}
`,
  },
  {
    id: 'groovy-xml-weather-log',
    group: 'groovy',
    transformationType: 'groovy',
    badge: 'XML + Logs',
    title: 'Weather Reading & Console Log',
    description: 'Enriches XML payload, emits println/messageLog entries, and sets an alert property.',
    outputFormat: 'XML',
    payload: {
      format: 'XML',
      content: `<reading>
  <station>ALP-04</station>
  <tempC>38</tempC>
</reading>`,
    },
    headers: [],
    exchangeProperties: [
      { name: 'MaxTempC', format: 'JAVA', content: '35' },
    ],
    script: `import com.sap.gateway.ip.core.customdev.util.Message
import groovy.xml.XmlUtil

def Message processData(Message message) {
    def xml = new XmlSlurper().parseText(message.getBody(String))
    def limit = (message.getProperty('MaxTempC') ?: 30) as int
    def temp = (xml.tempC.text() ?: '0') as int
    def status = temp > limit ? 'HEAT_ALERT' : 'NORMAL'

    println "Station \${xml.station.text()} measured \${temp}C (limit \${limit}C) -> \${status}"
    def msgLog = messageLogFactory.getMessageLog(message)
    msgLog?.setStringProperty('AlertStatus', status)
    msgLog?.addAttachmentAsString('Summary', "Status=\${status}", 'text/plain')

    message.setProperty('AlertStatus', status)
    def outXml = "<reading><station>\${xml.station.text()}</station><tempC>\${temp}</tempC><status>\${status}</status></reading>"
    message.setBody(XmlUtil.serialize(outXml))
    return message
}
`,
  },
  {
    id: 'groovy-csv-to-json',
    group: 'groovy',
    transformationType: 'groovy',
    badge: 'TXT -> JSON',
    title: 'Sensor CSV to JSON',
    description: 'Parses plain-text comma-separated rows into a structured JSON list.',
    outputFormat: 'JSON',
    payload: {
      format: 'TXT',
      content: `sensor,reading
lobby-a,21.4
roof-b,18.9
garage-c,14.2`,
    },
    headers: [],
    exchangeProperties: [],
    script: `import com.sap.gateway.ip.core.customdev.util.Message
import groovy.json.JsonOutput

def Message processData(Message message) {
    def lines = message.getBody(String).readLines().findAll { it.trim() }
    def rows = lines.drop(1).collect { line ->
        def cols = line.split(',')*.trim()
        [sensor: cols[0], reading: (cols[1] as BigDecimal)]
    }
    message.setHeader('RowCount', rows.size())
    message.setBody(JsonOutput.prettyPrint(JsonOutput.toJson(rows)))
    return message
}
`,
  },

  // ── Groovy (UDF) ────────────────────────────────────────────────────────
  {
    id: 'udf-scalar-ticket-code',
    group: 'groovy-udf',
    transformationType: 'groovy',
    badge: 'Scalar',
    title: 'Format Ticket Code',
    description: 'Single-value UDF combining scalar arguments with MappingContext header/property.',
    outputFormat: 'TXT',
    headers: [
      { name: 'Region', format: 'TXT', content: 'EU' },
    ],
    exchangeProperties: [
      { name: 'Stage', format: 'TXT', content: 'DEV' },
    ],
    udf: {
      function: 'formatTicketCode',
      args: [
        { name: 'prefix', format: 'TXT', content: 'INC' },
        { name: 'sequence', format: 'JSON', content: '42' },
        { name: 'width', format: 'JSON', content: '5' },
      ],
    },
    script: `import com.sap.it.api.mapping.*

def String formatTicketCode(String prefix, int sequence, int width, MappingContext context) {
    def region = context.getHeader('Region') ?: 'GLOBAL'
    def stage = context.getProperty('Stage') ?: 'LOCAL'
    def padded = String.valueOf(sequence).padLeft(width, '0')
    context.setProperty('LastPrefix', prefix)
    return "\${region}-\${stage}-\${prefix}-\${padded}"
}
`,
  },
  {
    id: 'udf-single-queue-scores',
    group: 'groovy-udf',
    transformationType: 'groovy',
    badge: 'Single Output',
    title: 'Filter Scores by Threshold',
    description: 'Queue UDF using one Output parameter with addValue, addSuppress, and addContextChange.',
    outputFormat: 'JSON',
    headers: [],
    exchangeProperties: [],
    udf: {
      function: 'filterScores',
      args: [
        { name: 'labels', format: 'JSON', content: '["math","SUPPRESS","art","music"]' },
        { name: 'scores', format: 'JSON', content: '[91,85,48,76]' },
        { name: 'minScore', format: 'JSON', content: '[60]' },
      ],
    },
    script: `import com.sap.it.api.mapping.*

public void filterScores(String[] labels, int[] scores, int[] minScore, Output resultOut) {
    int threshold = minScore.length > 0 ? minScore[0] : 0
    for (int i = 0; i < labels.length; i++) {
        if (resultOut.isSuppress(labels[i]) || scores[i] < threshold) {
            resultOut.addSuppress()
        } else {
            resultOut.addValue("\${labels[i]}:\${scores[i]}")
        }
        if (i == 1) {
            resultOut.addContextChange()
        }
    }
}
`,
  },
  {
    id: 'udf-multi-queue-badges',
    group: 'groovy-udf',
    transformationType: 'groovy',
    badge: 'Multi-Output',
    title: 'Split Badges into Two Queues',
    description: 'Multi-Output UDF with Output queues in the middle of the parameter list.',
    outputFormat: 'JSON',
    headers: [],
    exchangeProperties: [],
    udf: {
      function: 'splitBadgeCodes',
      args: [
        { name: 'badges', format: 'JSON', content: '["NORTH#104","SOUTH#209","WEST#315"]' },
        { name: 'separator', format: 'TXT', content: '#' },
      ],
    },
    script: `import com.sap.it.api.mapping.*

public void splitBadgeCodes(String[] badges, Output zoneOut, Output numberOut, String separator, MappingContext context) {
    int count = 0
    for (String badge : badges) {
        def parts = badge.split(java.util.regex.Pattern.quote(separator), 2)
        zoneOut.addValue(parts[0])
        numberOut.addValue(parts.length > 1 ? parts[1] : '')
        count++
    }
    context.setHeader('BadgeCount', count)
}
`,
  },

  // ── XSLT ────────────────────────────────────────────────────────────────
  {
    id: 'xslt-catalog-reshape',
    group: 'xslt',
    transformationType: 'xslt',
    badge: 'XSLT 3.0',
    title: 'Catalog Reshape & Total',
    description: 'Transforms book entries into a compact summary XML with total value.',
    outputFormat: 'XML',
    payload: {
      format: 'XML',
      content: `<catalog>
  <book id="B1">
    <title>Cloud Patterns</title>
    <price>29.50</price>
  </book>
  <book id="B2">
    <title>XML Essentials</title>
    <price>19.00</price>
  </book>
</catalog>`,
    },
    xsltParams: [],
    script: `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:output method="xml" indent="yes"/>
  <xsl:template match="/catalog">
    <summary count="{count(book)}" total="{format-number(sum(book/price), '0.00')}">
      <xsl:for-each select="book">
        <entry code="{@id}" title="{title}" price="{price}"/>
      </xsl:for-each>
    </summary>
  </xsl:template>
</xsl:stylesheet>
`,
  },
  {
    id: 'xslt-params-filter-log',
    group: 'xslt',
    transformationType: 'xslt',
    badge: 'Params + Log',
    title: 'Parameterized Filter & Message',
    description: 'Filters records using a String param, an XML doc param, and xsl:message console output.',
    outputFormat: 'XML',
    payload: {
      format: 'XML',
      content: `<archive>
  <record year="2021" code="R1">Alpha</record>
  <record year="2024" code="R2">Beta</record>
  <record year="2025" code="R3">Gamma</record>
</archive>`,
    },
    xsltParams: [
      { id: 'minYear', role: 'xsltParam', format: 'TXT', content: '2024' },
      { id: 'featured', role: 'xsltParam', format: 'XML', content: '<featured><code>R2</code></featured>' },
    ],
    script: `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="3.0"
    xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
    xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xsl:output method="xml" indent="yes"/>
  <xsl:param name="minYear" as="xs:string" select="'2020'"/>
  <xsl:param name="featured" as="document-node()"/>

  <xsl:template match="/archive">
    <xsl:variable name="threshold" select="xs:integer($minYear)"/>
    <xsl:message>Filtering archive records from year <xsl:value-of select="$threshold"/> onward</xsl:message>
    <filtered minYear="{$threshold}">
      <xsl:for-each select="record[xs:integer(@year) &gt;= $threshold]">
        <item code="{@code}" year="{@year}" featured="{@code = $featured/featured/code}">
          <xsl:value-of select="."/>
        </item>
      </xsl:for-each>
    </filtered>
  </xsl:template>
</xsl:stylesheet>
`,
  },
];

window.CPI_PLAYGROUND_EXAMPLES = CPI_PLAYGROUND_EXAMPLES;
