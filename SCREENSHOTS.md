# CPI Playground Screenshots

Visual walkthrough of **Groovy**, **Groovy (UDF)**, **XSLT**, **Examples**, **Execution Console**, **Diff**, and **AI Generation** features in CPI Playground.

Back to [README.md](README.md).

## Examples Menu

Grouped built-in fictional examples for **Groovy**, **Groovy (UDF)** (`Scalar`, `Single Output`, `Multi-Output`), and **XSLT** — click any row to load its script and sample inputs into the workspace.

![Examples dropdown menu](screenshots/Examples_Dropdown.png)

## Groovy

### Payload, Headers & Exchange Properties

*Cart Summary & Totals* — JSON transformation reading a header and exchange property, with Input and Output metadata counts.

![Groovy transformation with headers and exchange properties](screenshots/Groovy_Transform_With_Metadata.png)

### Execution Console Logs

*Weather Reading & Console Log* — XML enrichment with captured `println` and `messageLogFactory` entries displayed in the collapsible **Console** row.

![Groovy transformation with Console logs](screenshots/Groovy_Transform_With_Console.png)

## Groovy (UDF)

### Scalar UDF

*Format Ticket Code* — auto-detected inside **Groovy** mode with the `ARGUMENTS` tab, `UDF` badge, `MappingContext` header/property inputs, and `RESULT` output tab.

![Scalar Groovy UDF](screenshots/Groovy_UDF_Scalar.png)

### Single-Output Queue UDF

*Filter Scores by Threshold* — default split **Code | Queue** view displaying pretty-printed JSON above the visual queue table with colored `SUPPRESS` and `CONTEXT_CHANGE` pills.

![Single-Output Groovy UDF queue view](screenshots/Groovy_UDF_Single_Queue.png)

### Multi-Output Queue UDF

*Split Badges into Two Queues* — `QUEUES` tab with side-by-side `ZONEOUT` and `NUMBEROUT` columns alongside the keyed JSON object output.

![Multi-Output Groovy UDF queues view](screenshots/Groovy_UDF_Multi_Queue.png)

## XSLT

### Parameterized Stylesheet & `xsl:message` Console

*Parameterized Filter & Message* — XSLT 3.0 transformation with String and XML document parameters (`XSLT PARAMS 2`) and `xsl:message` output captured in the **Console**.

![XSLT transformation with parameters and Console logs](screenshots/XSLT_Transform_With_Params_And_Console.png)

## Expected Output Diff & Console Indicator

Compact **Expected vs Actual** mismatch banner highlighting exact queue indices and missing headers/properties, together with the pulsing **Console** unread indicator dot when Console is hidden.

![Expected output diff banner and Console unread indicator](screenshots/Output_Diff_And_Console_Indicator.png)

## AI Generation Engine (Auto Recover)

AI sidebar configured for **Groovy for UDF** generation using `GPT-6 Luna`, showing task targets, Auto-run and Auto Recover options, and a simulated retry-to-match reasoning trace.

![AI Generation Engine sidebar with Auto Recover diff trace](screenshots/AI_UDF_Sidebar_And_Diff.png)
