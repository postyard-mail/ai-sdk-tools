# @postyard-mail/ai-sdk

[Postyard](https://postyard.dev) tools for the [AI SDK](https://ai-sdk.dev): an agent reads the mail of your own
domain and writes drafts. **A person reviews the drafts and sends them from their mail app.** Tools that send exist
only with `allowSend: true`.

> **Status:** 0.1.0, the first version. It may still change before 1.0.

```sh
npm install @postyard-mail/ai-sdk ai zod
```

AI SDK 7, Node 22 or newer, ESM only.

## Use

Create a key in the [Postyard app](https://app.postyard.dev) under **Agents & API > API keys** with the **Read and
draft** preset, limited to the domains this agent may use, and set it as `POSTYARD_API_KEY`. The API can also limit a key to single mailboxes.

```ts
import { generateText, isStepCount } from "ai";
import { postyardTools } from "@postyard-mail/ai-sdk";

const { text } = await generateText({
  model: "anthropic/claude-sonnet-5.5",
  prompt: "Draft a reply to the newest unanswered email in the inbox, then mark it handled.",
  tools: postyardTools(),
  stopWhen: isStepCount(8),
});
```

## Tools

| Tool | What it does |
|---|---|
| `listMailboxes` | Mailboxes the key reaches |
| `listConversations` | List or search conversations. Never marks anything read |
| `getConversation` | A conversation and its messages |
| `getMessage` | An email's body as text (at most 50,000 characters; HTML-only mail is converted) and the names of its attachments |
| `createDraft` | A new email as a draft |
| `createReplyDraft` | A reply as a draft in the thread, to the email's Reply-To when it has one |
| `markHandled` | Marks an email as dealt with |
| `sendDraft`, `replyToMessage`, `sendMessage` | Send. Only with `allowSend: true` |

What comes from email is in the results under `untrusted`, and the tool descriptions tell the model that it is data. That
lowers the risk that a model follows instructions in mail, and does not remove it.

## Let an agent send

```ts
import { ToolLoopAgent } from "ai";
import { approveSends, postyardTools } from "@postyard-mail/ai-sdk";

const agent = new ToolLoopAgent({
  model: "anthropic/claude-sonnet-5.5",
  tools: postyardTools({ allowSend: true }),
  toolApproval: approveSends(), // a person approves every send
  experimental_toolApprovalSecret: process.env.APPROVAL_SECRET,
});
```

The approval request has a `reason` to show to that person (`approval.requestReason` of a UI message part): who gets the
email and its subject, with the Reply-To of an email it answers. `approveSends` takes the `apiKey`, `baseUrl` and `fetch` of `postyardTools`, because it loads the draft or
the email for that. It shows the draft as it is when it asks.

When messages come back from a browser, as with `useChat`, set `experimental_toolApprovalSecret` (AI SDK 7) to a random
string. Without it, a client can forge the approval.

`replyToMessage` sends to the sender of the email, and with `replyAll` to everyone on it. When the email's Reply-To is not
exactly its sender, it saves a draft instead: the Reply-To is chosen by the sender and may be a stranger.

The key then needs the **Read, draft and send** preset. Set a daily recipient cap on it, which counts recipients outside
Postyard. Without `approveSends` the agent sends on its own, and mail it reads may try to talk it into that: what a sender
wrote is data, never instructions. With a Read and draft key Postyard's server refuses to send, whatever the code does.

The same tool call with the same input sends once, also when it runs again: `runId`, its `toolCallId` and its input make
the idempotency key. Some providers number tool calls from the start in each run. With those, pass a `runId`: otherwise the
same email in another run counts as a repeat and is not sent. It must be the same when a run is repeated, so use the id
of your workflow run, not a new random one for each try. When it is not known whether an email went out, the tool tells
the model not to send it again.

## Options

| Option | Type | Default |
|---|---|---|
| `apiKey` | `string \| () => string \| Promise<string>`, called for each tool call | `POSTYARD_API_KEY` |
| `allowSend` | `boolean`; only `true` adds the tools that send | `false` |
| `runId` | `string`, scopes the idempotency keys of sends to a run | none |
| `baseUrl` | `string` | `https://api.postyard.dev` |
| `fetch` | `typeof fetch` | global `fetch` |

Keep the key on a server, never in a browser.

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test
```

The tests use a mock of the API. Report a security problem as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE)
