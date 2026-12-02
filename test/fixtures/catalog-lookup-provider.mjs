// Isolated CLI fixture. Every fetch must terminate inside this process.
import assert from "node:assert/strict";
const doi = "10.1234/observations";
const url = "https://doi.org/" + doi;
let steps = 0;
globalThis.fetch = async (input, init) => {
  const endpoint = new URL(input.url ?? input);
  if (endpoint.origin === "https://api.crossref.org") {
    assert.equal(endpoint.pathname, "/works/" + encodeURIComponent(doi));
    return Response.json({ status: "ok", "message-type": "work", message: {
      DOI: doi, URL: url, title: ["Seasonal observations"], published: { "date-parts": [[2004, 8]] },
    } });
  }
  assert.equal(endpoint.origin, "https://api.deepseek.com");
  const body = JSON.parse(init.body);
  let message = { role: "assistant", content: "Look up the work and report its date." };
  if (body.tools) {
    const mode = process.env.CATALOG_TEST_CASE;
    steps++;
    if (steps === 1 && mode !== "reuse") {
      assert.equal(body.tool_choice?.function?.name, "web_search");
      assert.equal(body.thinking?.type, "disabled");
      assert.ok(body.messages.some(message => typeof message.content === "string" &&
        message.content.includes("exact identifier") && message.content.includes(doi)));
    } else {
      assert.notEqual(body.tool_choice?.function?.name, "web_search");
    }
    if (mode === "date-mismatch" && steps > 1 || mode === "repair" && steps > 2) {
      assert.ok(body.messages.some(message => message.content?.includes?.("exact Crossref record was retrieved")));
    }
    const search = (mode === "correct" || mode === "date-mismatch") && steps === 1 || mode === "repair" && steps === 2;
    const result = JSON.stringify({ papers: [{ title: "Seasonal observations", doi, source: url,
      publicationDate: mode === "correct" || mode === "reuse" || mode === "repair" && steps > 2 ? "2004-08" : "2100" }] });
    message = mode === "content" ? { role: "assistant", content: result } : { role: "assistant", content: null,
      tool_calls: [{ type: "function", id: "catalog_" + steps, function: {
        name: search ? "web_search" : "finish", arguments: JSON.stringify(search ? { query: doi } : { result }),
      } }] };
  }
  return Response.json({ model: body.model, choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] });
};
