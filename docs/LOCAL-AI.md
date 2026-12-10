# Using Recordsift with a local AI model

Recordsift's MCP server only reads your tree and has no network code. What decides whether your tree leaves your computer is the AI app you connect it to. With Claude Desktop or another hosted assistant, tool results go to that provider. With a model that runs on your own machine, they do not.

This page covers the second case. It was written on 9 December 2026 from the linked documentation. Read "What was tested" before relying on it: none of the client apps below was run for this guide.

## What you need

1. A checkout of Recordsift with `npm install` run, and Node.js 22.18 or newer. The examples below read the app's database, so import a tree in the app first (that creates `data/recordsift.db`). You can also set `RECORDSIFT_DB` to the path of a `.ged` or `.zip` export, and the server reads that file directly.
2. An app that can both run a local model and act as an MCP client over stdio (it starts a command on your computer).
3. A local model that supports tool calling. Models without it will chat and never call Recordsift.

## Clients that fit, from their current documentation

| Client | Local models | MCP over stdio | Notes |
| --- | --- | --- | --- |
| [LM Studio](https://lmstudio.ai/docs/app/mcp) (desktop app) | Yes, runs them itself | Yes, since 0.3.17, through `mcp.json` | Its [offline page](https://lmstudio.ai/docs/app/offline) says chatting with a downloaded model needs no internet and that what you type does not leave the device. The closest fit for people who do not use a terminal. |
| [Jan](https://jan.ai/docs/desktop/mcp) (desktop app) | Yes, runs them itself | Yes, through a form (name, command, arguments, environment variables) | Asks you to approve each tool call unless you turn that off. Its docs say Node.js must be installed for Node-based servers. |
| [goose](https://goose-docs.ai/docs/getting-started/using-extensions) (desktop app and CLI) | Through [Ollama, LM Studio and other local providers](https://goose-docs.ai/docs/getting-started/providers) | Yes, as a "Command-line Extension" | Its docs warn that it leans heavily on tool calling and that it acts without asking by default; Recordsift's tools are read-only, but review its permission settings. |
| [Open WebUI](https://docs.openwebui.com/features/extensibility/mcp/) | Yes (with Ollama or similar) | No. Its native MCP support is Streamable HTTP only | A stdio server like this one needs their `mcpo` proxy in between. More moving parts; not recommended for this use. |

Ollama on its own runs models but is not listed here as a client: use it through one of the apps above.

## Setup

The server is started the same way everywhere:

- Command: `node`
- Arguments: `--disable-warning=ExperimentalWarning` and `/ABSOLUTE/PATH/TO/recordsift/src/mcp/server.ts`
- Environment: `RECORDSIFT_DB=/ABSOLUTE/PATH/TO/recordsift/data/recordsift.db`

Replace `/ABSOLUTE/PATH/TO/recordsift` with the folder you installed Recordsift in.

### LM Studio

In the right-hand sidebar open the Program tab, choose Install, then "Edit mcp.json", and add the server. LM Studio's docs say the file follows Cursor's `mcp.json` notation, which is the block below (the same one as `examples/mcp-client-config.json`):

```json
{
  "mcpServers": {
    "recordsift": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/ABSOLUTE/PATH/TO/recordsift/src/mcp/server.ts"],
      "env": { "RECORDSIFT_DB": "/ABSOLUTE/PATH/TO/recordsift/data/recordsift.db" }
    }
  }
}
```

Then load a model that supports tool use and start a chat.

### Jan

In Settings, MCP Servers, press `+` and fill in the form: Server Name `recordsift`, Command `node`, Arguments `--disable-warning=ExperimentalWarning /ABSOLUTE/PATH/TO/recordsift/src/mcp/server.ts`, Environment Variables `RECORDSIFT_DB` set to the database path. Pick a model that has tools enabled.

### goose

Run `goose configure`, choose Add Extension, then Command-line Extension, and give it the command `node --disable-warning=ExperimentalWarning /ABSOLUTE/PATH/TO/recordsift/src/mcp/server.ts` with the environment variable `RECORDSIFT_DB`. Choose Ollama or LM Studio as the provider under Configure Providers.

## Check that it really is local

Do this once, before you trust the setup with a real tree:

1. Make sure the selected model in the app is the local one, with no cloud provider or API key configured for that chat.
2. Load the synthetic demo data in Recordsift and ask the assistant "List the datasets in Recordsift". You should see it call `list_datasets`.
3. Turn off Wi-Fi or unplug the network cable and ask "Who are the possible matches for Mary Sullivan born around 1880?". If the answer still arrives, with a `search_people` call, the model and the tools are both running on your machine.

If step 3 fails with the network off, something in the chain is hosted. Do not use it with a tree you would not upload.

## Living people

The server withholds anyone who may still be living, whatever client is connected: they appear as an id marked "possibly living" (see `packaging/mcpb/README.md` for the exact rule and its limits). Once you have confirmed the setup is local, you can include them by adding `"RECORDSIFT_INCLUDE_LIVING": "true"` to the environment. Leave it off if you ever switch the same app to a hosted model.

Every tool result still begins with a notice that it "was sent to your AI provider". With a local model, that provider is the model on your own computer.

## What to expect from a local model

These are expectations from the client docs, not measurements:

- Small models often ignore tools or pass wrong arguments. The Jan, goose and Open WebUI docs all say tool use depends on the model. If the assistant answers from thin air without calling a tool, try a larger model with tool support.
- Tool results can be long (a person's full record includes the original GEDCOM lines). A model with a short context window may cut them off. Ask narrow questions, one person at a time.
- Recordsift's answers are only as good as the call the model made. The app's own views (Research, Timeline, the person inspector) show the same data without a model in between.

## What was tested

Tested here, by the automated tests in this repository:

- Starting the server with exactly the command, arguments and environment shown above, and calling every tool over stdio with the MCP SDK client (`tests/mcp.test.ts`, which reads `examples/mcp-client-config.json`).
- That possibly-living people are withheld by default and included only with `RECORDSIFT_INCLUDE_LIVING` set to an explicit yes (`tests/mcp-living.test.ts`).
- That the packaged server imports only Node's file, path, process, SQLite and URL modules and contains no `fetch`, WebSocket or other network call (`tests/mcp-bundle.test.ts`).

Not tested:

- LM Studio, Jan, goose and Open WebUI were not installed or run. The steps above are taken from their documentation as linked, and menu names may have changed since.
- No local model was run against the server, so nothing here says which models call these tools well.
- Whether each client app itself contacts the internet (update checks, telemetry, model catalogues) was not examined. The offline check above is the way to see what your own setup does while you are using it.
