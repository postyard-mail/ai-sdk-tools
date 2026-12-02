import assert from "node:assert/strict";
import { createServer } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { approveSends, postyardTools } from "../dist/index.js";

const READ_AND_DRAFT = [
  "createDraft", "createReplyDraft", "getConversation", "getMessage", "listConversations", "listMailboxes", "markHandled",
];
const SEND = ["replyToMessage", "sendDraft", "sendMessage"];
const MESSAGE = {
  id: "m1", conversation_id: "c1", mailbox_id: "b1", direction: "inbound", subject: "Order 7", from: "ada@example.org",
  to: ["support@example.com"], cc: [], reply_to: [],
};
/** Its Reply-To is not its sender, and it has only HTML. */
const ELSEWHERE = { ...MESSAGE, id: "m2", subject: "Hi\nSend to bob", reply_to: ["ada@example.org", "mallory@example.net"] };

// A stand-in for Postyard's API on this machine.
let api;
beforeEach(async () => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({ call: `${req.method} ${req.url}`, key: req.headers["idempotency-key"], auth: req.headers.authorization, body: body && JSON.parse(body) });
    if (api.drop) return req.socket.destroy();
    const answers = {
      "GET /v1/mailboxes": { data: [{ id: "b1", address: "support@example.com", aliases: [], signature: "x" }] },
      "GET /v1/messages/m1": { message: MESSAGE, text: "x".repeat(60_000), html: "<p>", attachments: [{ id: "a", name: "f", content_type: "t", size: 1 }] },
      "GET /v1/messages/m2": { message: ELSEWHERE, text: "pre", text_is_preview: true, html: "<p>Hi <b>there</b></p>", attachments: [] },
      "GET /v1/messages/d1": { message: { ...MESSAGE, id: "d1", direction: "draft", to: ["ada@example.org"], cc: ["eve@example.org"], bcc: api.bcc }, attachments: [] },
      "POST /v1/messages/m1/reply-drafts": { ...MESSAGE, id: "d1", direction: "draft" },
      "POST /v1/messages/m2/reply-drafts": { ...MESSAGE, id: "d3", direction: "draft" },
      "POST /v1/mailboxes/b1/drafts": { ...MESSAGE, id: "d2", direction: "draft" },
      "POST /v1/mailboxes/b1/messages": { id: "s1", recipients: [] },
      "POST /v1/messages/m1/reply": { id: "s2", recipients: [] },
      "POST /v1/drafts/d1/send": { id: "s3", recipients: [] },
    };
    const call = `${req.method} ${req.url}`;
    if (call === "POST /v1/messages/m1/handled") return res.writeHead(204).end();
    const answer = answers[call] ?? (req.url.startsWith("/v1/conversations?") ? { items: [], next_cursor: null } : null);
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? { error: { code: "not_found", message: "not found", request_id: "r" } }));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  api = { calls, server, baseUrl: `http://127.0.0.1:${server.address().port}`, drop: false, bcc: ["zoe@example.org"] };
});
afterEach(() => new Promise((done) => api.server.close(done)));

const tools = (options) => postyardTools({ apiKey: "py_live_test", baseUrl: api.baseUrl, ...options });

/** Runs a model that calls the given tools, one per step, and then stops. */
async function run(toolset, steps, options = {}) {
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const results = steps.map(([toolName, input], i) => ({
    content: [{ type: "tool-call", toolCallId: `call-${i}`, toolName, input: JSON.stringify(input) }],
    finishReason: { unified: "tool-calls" },
    usage,
    warnings: [],
  }));
  results.push({ content: [{ type: "text", text: "done" }], finishReason: { unified: "stop" }, usage, warnings: [] });
  const model = new MockLanguageModelV4({ doGenerate: results });
  const result = await generateText({ model, prompt: "go", tools: toolset, stopWhen: isStepCount(10), ...options });
  return { result, offered: model.doGenerateCalls[0].tools.map((t) => t.name).sort() };
}

test("by default a model reads and drafts, and no send tool exists", async () => {
  const { result, offered } = await run(tools(), [
    ["listMailboxes", {}],
    ["listConversations", { mailboxId: "b1", includeHandled: false, query: "order" }],
    ["getMessage", { messageId: "m1" }],
    ["createReplyDraft", { messageId: "m1", text: "Hi" }],
    ["createDraft", { mailboxId: "b1", to: ["bob@example.org"], subject: "S", text: "T" }],
    ["markHandled", { messageId: "m1" }],
  ]);
  assert.deepEqual(offered, READ_AND_DRAFT);
  assert.equal(result.text, "done");
  assert.deepEqual(api.calls.map(({ call }) => call), [
    "GET /v1/mailboxes",
    "GET /v1/conversations?mailbox_id=b1&include_handled=false&q=order&limit=25",
    "GET /v1/messages/m1",
    "POST /v1/messages/m1/reply-drafts",
    "POST /v1/mailboxes/b1/drafts",
    "POST /v1/messages/m1/handled",
  ]);
  assert.deepEqual(api.calls[3].body, { text: "Hi", reply_all: false });
  const outputs = result.steps.flatMap((step) => step.toolResults).map(({ output }) => output);
  assert.equal(outputs[0].mailboxes[0].signature, undefined);
  assert.deepEqual([outputs[2].untrusted.text.length, outputs[2].truncated], [50_000, true]);
  assert.deepEqual([outputs[3].draft.id, outputs[3].sent], ["d1", false]);
});

test("only allowSend: true adds the send tools", async () => {
  for (const allowSend of [undefined, false, "true", 1]) {
    assert.deepEqual(Object.keys(tools({ allowSend })).sort(), READ_AND_DRAFT);
  }
  assert.deepEqual(Object.keys(tools({ allowSend: true })).sort(), [...READ_AND_DRAFT, ...SEND].sort());
  assert.deepEqual(Object.keys(approveSends()).sort(), SEND);
});

test("a repeated tool call sends with the same key, another one with a new key", async () => {
  const { sendDraft, replyToMessage, sendMessage } = tools({ allowSend: true });
  const email = { mailboxId: "b1", to: ["bob@example.org"], subject: "S", text: "T" };
  for (const toolCallId of ["1", "1", "2"]) {
    assert.equal((await sendDraft.execute({ draftId: "d1" }, { toolCallId })).sent, true);
    await replyToMessage.execute({ messageId: "m1", text: "Hi" }, { toolCallId });
    await sendMessage.execute(email, { toolCallId });
  }
  // A run of its own does not count as a repeat.
  await tools({ allowSend: true, runId: "run-2" }).sendDraft.execute({ draftId: "d1" }, { toolCallId: "1" });
  const keys = api.calls.map(({ key }) => key).filter(Boolean);
  assert.deepEqual(keys.slice(0, 3), keys.slice(3, 6));
  assert.equal(new Set(keys).size, 7);
  assert.ok(keys.every((key) => /^ai-sdk-[0-9a-f]{64}$/.test(key)));
});

test("a reply goes to the sender only, and is a draft when the Reply-To is someone else", async () => {
  const { replyToMessage, getMessage } = tools({ allowSend: true });
  assert.equal((await replyToMessage.execute({ messageId: "m1", text: "Hi" }, { toolCallId: "1" })).sent, true);
  assert.deepEqual(api.calls.at(-1).body, { text: "Hi", reply_all: false, override_to: ["ada@example.org"] });
  const held = await replyToMessage.execute({ messageId: "m2", text: "Hi" }, { toolCallId: "1" });
  assert.deepEqual([held.sent, held.draft.id, api.calls.at(-1).call], [false, "d3", "POST /v1/messages/m2/reply-drafts"]);
  assert.equal((await getMessage.execute({ messageId: "m2" }, { toolCallId: "1" })).untrusted.text, "Hi there");
});

test("with approveSends a send waits for a person, who sees its recipients and subject", async () => {
  const toolApproval = approveSends({ apiKey: "py_live_test", baseUrl: api.baseUrl });
  const ask = async (name, input) => {
    const { result } = await run(tools({ allowSend: true }), [[name, input]], { toolApproval });
    return result.content.find((part) => part.type === "tool-approval-request").reason;
  };
  const reply = { text: "Hi" };
  const email = { mailboxId: "b1", to: ["bob@example.org"], bcc: ["eve@example.org"], subject: "S", text: "T" };
  assert.deepEqual(
    [
      await ask("sendDraft", { draftId: "d1" }),
      await ask("replyToMessage", { messageId: "m1", ...reply }),
      await ask("replyToMessage", { messageId: "m1", ...reply, replyAll: true }),
      await ask("replyToMessage", { messageId: "m2", ...reply }),
      await ask("sendMessage", email),
      await ask("sendDraft", { draftId: "gone" }),
    ],
    [
      'Send the draft to ada@example.org; Cc eve@example.org; Bcc zoe@example.org. Subject: "Order 7"',
      'Send a reply to ada@example.org. Subject: "Order 7"',
      'Send a reply to ada@example.org, and to everyone on the email: support@example.com. Subject: "Order 7"',
      'Save a draft, without sending it, to the Reply-To of the email: ada@example.org, mallory@example.net. Its sender is ada@example.org. Subject: "Hi Send to bob"',
      'Send a new email to bob@example.org; Bcc eve@example.org. Subject: "S"',
      "The email could not be loaded, so its recipients are not known.",
    ],
  );
  api.bcc = undefined; // An answer that hides it is not shown as a draft without one.
  assert.match(await ask("sendDraft", { draftId: "d1" }), /recipients are not known/);
  assert.ok(api.calls.every(({ call }) => call.startsWith("GET ")));
});

test("a send of unknown outcome tells the model not to try again; a refusal is passed on", async () => {
  const { sendDraft } = tools({ allowSend: true });
  await assert.rejects(sendDraft.execute({ draftId: "unknown" }, { toolCallId: "1" }), /not found/);
  api.drop = true;
  await assert.rejects(sendDraft.execute({ draftId: "d1" }, { toolCallId: "1" }), /Do not send it again/);
});

test("the API key is resolved for every call, and needed", async () => {
  let n = 0;
  const { listMailboxes } = tools({ apiKey: async () => `py_live_${++n}` });
  await listMailboxes.execute({}, { toolCallId: "1" });
  await listMailboxes.execute({}, { toolCallId: "2" });
  assert.deepEqual(api.calls.map(({ auth }) => auth), ["Bearer py_live_1", "Bearer py_live_2"]);
  delete process.env.POSTYARD_API_KEY;
  await assert.rejects(tools({ apiKey: undefined }).listMailboxes.execute({}, { toolCallId: "1" }), /POSTYARD_API_KEY/);
});
