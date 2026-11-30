import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// A4.1 (13-testing.md): the data nodes of 05 P4, each in a real run of the engine with the binary
// store of the service (workflow-data/).
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-data-"));
const agentDir = join(root, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rmSync(root, { recursive: true, force: true }));
const { createWorkflowService } = await jiti.import("../service.ts");
const { parseCsv, toCsv } = await jiti.import("./files.ts");
const spreadsheet = await jiti.import("./spreadsheet.ts");
const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
test.after(() => service.close());

/** Runs Start → nodes[0] → nodes[1] … and returns the last node's output per port. */
async function chain(input, ...nodes) {
  const all = [{ id: "start", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    ...nodes.map(([type, parameters], index) => ({ id: `n${index}`, name: `N${index}`, type, typeVersion: 1, position: [200 * (index + 1), 0], parameters }))];
  const connections = {};
  all.slice(0, -1).forEach((entry, index) => {
    connections[entry.name] = { main: [[{ node: all[index + 1].name, type: "main", index: 0 }]] };
  });
  const workflow = service.store.create({ name: `chain ${nodes.map(([type]) => type).join(" ")}`, nodes: all, connections });
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start", triggerItems: input.map((json) => ({ json })) });
  const [summary, result] = await Promise.all([run.done, run.result]);
  assert.equal(summary.status, "success", summary.errorMessage);
  const runs = result.runData[all[all.length - 1].name];
  return { output: runs[runs.length - 1].data.main, executionId: run.executionId, result };
}
const json = (output, port = 0) => (output[port] ?? []).map((item) => item.json);

test("Sort, Limit, Rename Keys", async () => {
  const people = [{ name: "b", age: 30 }, { name: "a", age: 40 }, { name: "c", age: 30 }];
  let { output } = await chain(people, ["core.sort", { type: "simple", sortFieldsUi: { sortField: [{ fieldName: "age", order: "ascending" }, { fieldName: "name", order: "descending" }] } }]);
  assert.deepEqual(json(output).map((row) => row.name), ["c", "b", "a"]);
  ({ output } = await chain(people, ["core.sort", { type: "code", code: "return b.json.age - a.json.age || a.json.name.localeCompare(b.json.name);" }]));
  assert.deepEqual(json(output).map((row) => row.name), ["a", "b", "c"]);
  assert.deepEqual(output[0].map((item) => item.pairedItem), [{ item: 1 }, { item: 0 }, { item: 2 }]);
  ({ output } = await chain(people, ["core.limit", { maxItems: 2, keep: "lastItems" }]));
  assert.deepEqual(json(output).map((row) => row.name), ["a", "c"]);
  ({ output } = await chain([{ a: 1, x_1: 2, x_2: 3 }], ["core.renameKeys", { keys: { key: [{ currentKey: "a", newKey: "nested.b" }] }, regex: { replacement: [{ searchRegex: "^x_", replaceRegex: "y_" }] } }]));
  assert.deepEqual(json(output), [{ nested: { b: 1 }, y_1: 2, y_2: 3 }]);
});

test("Aggregate and Split Out are inverses; Summarize groups", async () => {
  let { output } = await chain([{ tag: "a", n: 1 }, { tag: "b", n: 2 }, { n: 3 }], ["core.aggregate", { aggregate: "individualFields", fieldsToAggregate: { fieldToAggregate: [{ fieldToAggregate: "tag" }, { fieldToAggregate: "n", renameField: true, outputFieldName: "numbers" }] } }]);
  assert.deepEqual(json(output), [{ tag: ["a", "b"], numbers: [1, 2, 3] }]);
  ({ output } = await chain([{ id: 1, list: [{ v: "x" }, { v: "y" }] }], ["core.splitOut", { fieldToSplitOut: "list", include: "allOtherFields" }]));
  assert.deepEqual(json(output), [{ id: 1, list: { v: "x" } }, { id: 1, list: { v: "y" } }]);
  ({ output } = await chain([{ id: 1, list: [{ v: "x" }, { v: "y" }] }], ["core.splitOut", { fieldToSplitOut: "list" }]));
  assert.deepEqual(json(output), [{ v: "x" }, { v: "y" }]);
  ({ output } = await chain([{ c: "de", n: 1 }, { c: "de", n: 3 }, { c: "fr", n: 5 }], ["core.summarize", { fieldsToSummarize: { values: [{ aggregation: "count", field: "" }, { aggregation: "sum", field: "n" }, { aggregation: "average", field: "n" }] }, fieldsToSplitBy: "c" }]));
  assert.deepEqual(json(output), [{ c: "de", count_items: 2, sum_n: 4, average_n: 2 }, { c: "fr", count_items: 1, sum_n: 5, average_n: 5 }]);
});

test("Remove Duplicates within items and across executions", async () => {
  let { output } = await chain([{ id: 1, x: 1 }, { id: 1, x: 2 }, { id: 1, x: 1 }], ["core.removeDuplicates", { operation: "removeWithinItems", compare: "allFields" }]);
  assert.equal(json(output).length, 2);
  ({ output } = await chain([{ id: 1, x: 1 }, { id: 1, x: 2 }], ["core.removeDuplicates", { operation: "removeWithinItems", compare: "selectedFields", fieldsToCompare: "id" }]));
  assert.equal(json(output).length, 1);
});

test("Date & Time, Crypto", async () => {
  let { output } = await chain([{ date: "2026-01-31T10:00:00Z" }], ["core.dateTime", { operation: "addToDate", date: "={{ $json.date }}", duration: 1, timeUnit: "months", outputFieldName: "next" }]);
  assert.match(json(output)[0].next, /^2026-02-28T10:00:00/);
  ({ output } = await chain([{ date: "2026-03-05T10:00:00Z" }], ["core.dateTime", { operation: "formatDate", date: "={{ $json.date }}", format: "custom", customFormat: "dd.MM.yyyy" }]));
  assert.equal(json(output)[0].result, "05.03.2026");
  ({ output } = await chain([{}], ["core.dateTime", { operation: "getTimeBetweenDates", startDate: "2026-01-01", endDate: "2026-01-11", units: ["days"] }]));
  assert.deepEqual(json(output)[0].result, { days: 10 });
  ({ output } = await chain([{ v: "abc" }], ["core.crypto", { action: "hash", type: "SHA256", value: "={{ $json.v }}" }]));
  assert.equal(json(output)[0].data, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  ({ output } = await chain([{}], ["core.crypto", { action: "generate", encodingType: "uuid" }]));
  assert.match(json(output)[0].data, /^[0-9a-f-]{36}$/);
});

test("Compare Datasets sorts A and B into four outputs", async () => {
  const workflow = service.store.create({
    name: "compare",
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "A", type: "core.set", typeVersion: 1, position: [200, 0], parameters: { mode: "raw", jsonOutput: "={{ $json.a }}" } },
      { id: "b", name: "B", type: "core.set", typeVersion: 1, position: [200, 200], parameters: { mode: "raw", jsonOutput: "={{ $json.b }}" } },
      { id: "c", name: "Compare", type: "core.compareDatasets", typeVersion: 1, position: [400, 0], parameters: { mergeByFields: { values: [{ field1: "id", field2: "id" }] } } },
    ],
    connections: {
      Start: { main: [[{ node: "A", type: "main", index: 0 }, { node: "B", type: "main", index: 0 }]] },
      A: { main: [[{ node: "Compare", type: "main", index: 0 }]] },
      B: { main: [[{ node: "Compare", type: "main", index: 1 }]] },
    },
  });
  const items = [{ a: { id: 1, v: "x" }, b: { id: 1, v: "x" } }, { a: { id: 2, v: "x" }, b: { id: 2, v: "y" } }, { a: { id: 3 }, b: { id: 4 } }];
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start", triggerItems: items.map((entry) => ({ json: entry })) });
  const [summary, result] = await Promise.all([run.done, run.result]);
  assert.equal(summary.status, "success", summary.errorMessage);
  const out = result.runData.Compare[0].data.main;
  assert.deepEqual(json(out, 0).map((row) => row.id), [3]);
  assert.deepEqual(json(out, 1).map((row) => row.id), [1]);
  assert.deepEqual(json(out, 2), [{ keys: { id: 2 }, different: { v: { inputA: "x", inputB: "y" } } }]);
  assert.deepEqual(json(out, 3).map((row) => row.id), [4]);
});

test("HTML extracts with CSS selectors; Markdown and XML convert both ways", async () => {
  let { output } = await chain([{ page: "<ul><li><a href='/1'>One</a></li><li><a href='/2'>Two</a></li></ul><h1> Title </h1>" }], ["core.html", { operation: "extractHtmlContent", sourceData: "json", dataPropertyName: "page", extractionValues: { values: [
    { key: "title", cssSelector: "h1", returnValue: "text" },
    { key: "links", cssSelector: "a", returnValue: "attribute", attribute: "href", returnArray: true },
  ] } }]);
  assert.deepEqual(json(output), [{ title: "Title", links: ["/1", "/2"] }]);
  ({ output } = await chain([{ text: "# Hi\n\n**bold**" }], ["core.markdown", { mode: "markdownToHtml", input: "={{ $json.text }}" }]));
  assert.match(json(output)[0].data, /<h1>Hi<\/h1>[\s\S]*<strong>bold<\/strong>/);
  ({ output } = await chain([{ text: "<h2>Sub</h2><p><em>x</em></p>" }], ["core.markdown", { mode: "htmlToMarkdown", input: "={{ $json.text }}" }]));
  assert.equal(json(output)[0].data, "## Sub\n\n_x_");
  ({ output } = await chain([{ data: "<root><item id=\"1\">a</item><item id=\"2\">b</item></root>" }], ["core.xml", { mode: "xmlToJson", dataPropertyName: "data" }]));
  assert.deepEqual(json(output)[0].root.item.map((entry) => entry["@_id"]), ["1", "2"]);
  ({ output } = await chain([{ a: 1 }], ["core.xml", { mode: "jsonToXml", dataPropertyName: "xml" }]));
  assert.match(json(output)[0].xml, /<root>\s*<a>1<\/a>\s*<\/root>/);
});

test("Convert to File and Extract from File round-trip CSV, JSON and ICS; Compression zips and unzips", async () => {
  const rows = [{ name: "Ann", note: "a, \"quoted\"\nline" }, { name: "Bo", note: "" }];
  assert.deepEqual(parseCsv(toCsv(rows, ","), ","), [["name", "note"], ["Ann", "a, \"quoted\"\nline"], ["Bo", ""]]);
  let { output, executionId } = await chain(rows, ["core.convertToFile", { operation: "csv" }], ["core.extractFromFile", { operation: "csv" }]);
  assert.deepEqual(json(output), rows);
  ({ output } = await chain(rows, ["core.convertToFile", { operation: "json", mode: "allItems" }], ["core.extractFromFile", { operation: "json" }]));
  assert.deepEqual(json(output), rows);
  ({ output } = await chain([{ title: "Review, weekly", start: "2026-12-07T08:00:00Z", end: "2026-12-07T09:00:00Z" }], ["core.convertToFile", { operation: "ics" }], ["core.extractFromFile", { operation: "ics" }]));
  assert.equal(json(output)[0].title, "Review, weekly");
  assert.equal(json(output)[0].start, "20261207T080000Z");
  // A file over 64 KB lands on disk, is zipped and unzipped again.
  const big = Array.from({ length: 3000 }, (_, index) => ({ index, text: "x".repeat(20) }));
  ({ output, executionId } = await chain(big, ["core.convertToFile", { operation: "csv", options: { fileName: "big.csv" } }], ["core.compression", { operation: "compress", outputFormat: "zip", fileName: "big.zip" }], ["core.compression", { operation: "decompress" }], ["core.extractFromFile", { operation: "csv", binaryPropertyName: "file_0" }]));
  assert.equal(json(output).length, 3000);
  assert.equal(json(output)[2999].index, "2999");
  assert.ok(existsSync(join(agentDir, "workflow-data", executionId)));
});

test("Convert to File and Extract from File round-trip XLSX and ODS", async () => {
  const rows = [{ name: "Ada <&>", n: 1.5, ok: true, nested: { a: 1 } }, { name: "Zeile\nzwei", n: -3, ok: false }];
  for (const operation of ["xlsx", "ods"]) {
    const { output } = await chain(rows, ["core.convertToFile", { operation, options: { sheetName: "Daten" } }], ["core.extractFromFile", { operation, options: { sheetName: "Daten" } }]);
    assert.deepEqual(output[0].map((item) => item.json), [
      { name: "Ada <&>", n: 1.5, ok: true, nested: '{"a":1}' },
      { name: "Zeile\nzwei", n: -3, ok: false, nested: "" },
    ], operation);
  }
});

test("XLSX and ODS from other programs: shared strings, dates, formulas, sheets, repeated cells", async () => {
  const fixture = (name) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url));
  const expected = [
    { name: "Ada", age: 36, joined: "2024-03-01", active: true, note: "first" },
    { name: "Linus", age: 54.5, joined: "2025-01-02T13:30:00", active: false, note: "" },
  ];
  // openpyxl writes no cached formula values; LibreOffice does.
  for (const [name, read] of [["people.xlsx", spreadsheet.readXlsx], ["people-libreoffice.xlsx", spreadsheet.readXlsx], ["people.ods", spreadsheet.readOds]]) {
    const sheet = await read(fixture(name));
    assert.equal(sheet.name, "People", name);
    const items = spreadsheet.itemsFromRows(sheet.rows, true);
    assert.deepEqual(items.slice(0, 2), expected, name);
    assert.equal(items[2].note, "Zeile\nzwei", name);
    assert.equal(items[2].age, name === "people.xlsx" ? "" : 37, name);
    assert.deepEqual((await read(fixture(name), "Other")).rows, [["x", null, "z"], [1, null, 3]], name);
    await assert.rejects(read(fixture(name), "Nope"), /no sheet "Nope"/);
  }
  await assert.rejects(spreadsheet.readXlsx(Buffer.from("not a zip")), /not a spreadsheet/);
  assert.equal(spreadsheet.columnName(0), "A");
  assert.equal(spreadsheet.columnName(27), "AB");
  assert.equal(spreadsheet.columnName(16383), "XFD");
});
