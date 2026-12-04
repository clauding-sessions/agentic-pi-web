// An action node: adds a greeting to every item. `name` may be an expression ("={{ $json.name }}").
/** @type {import("../../../src/types").NodeType} */
const greet = {
  apiVersion: 1,
  name: "greet",
  displayName: "Greet",
  description: "Adds a greeting to every item",
  icon: "builtin:bolt",
  group: ["transform"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "name", displayName: "Name", type: "string", default: "={{ $json.name }}" },
    { name: "greeting", displayName: "Greeting", type: "options", default: "Hello", options: [{ name: "Hello", value: "Hello" }, { name: "Hi", value: "Hi" }] },
  ],
  credentials: [{ name: "hello.helloApi", required: false }],
  async execute(ctx) {
    return [ctx.getInputData().map((item, itemIndex) => ({
      json: { ...item.json, message: `${ctx.getNodeParameter("greeting", itemIndex, "Hello")}, ${ctx.getNodeParameter("name", itemIndex, "world")}!` },
      pairedItem: { item: itemIndex },
    }))];
  },
};

export default greet;
