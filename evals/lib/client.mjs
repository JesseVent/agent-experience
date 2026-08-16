// Spawns the bundled MCP server over stdio against fixture roots and hands
// the suite a small typed surface (call / read / listTools). The plugin ships
// no in-process API, so the real protocol path is the only honest way to eval it.
//
// Every content-bearing response is recorded into a context ledger, so each
// run answers: which skills were triggered, which references were loaded,
// and what each cost in (estimated) context tokens.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { jsonChars } from "./check.mjs";

/**
 * @param {{
 *   serverPath: string,
 *   roots?: string[],                      // absolute paths; omit for the server's default discovery (--real)
 *   env?: Record<string,string>,
 *   ledger?: import("./ledger.mjs").ContextLedger,
 *   tag?: string,                          // suite name stamped on ledger entries
 * }} options
 * @param {(api: {
 *   call: (name: string, args?: object) => Promise<any>,
 *   read: (uri: string) => Promise<any>,
 *   listTools: () => Promise<Array<{name: string}>>,
 *   ledger: import("./ledger.mjs").ContextLedger | null,
 * }) => Promise<void>} fn
 */
export async function withServer({ serverPath, roots, env = {}, ledger = null, tag = "untagged" }, fn) {
  const args = [serverPath];
  if (roots?.length) args.push("--roots", roots.join(","));

  const childEnv = { ...process.env };
  delete childEnv.AGENT_EXPERIENCE; // never let the outer shell change recording semantics
  delete childEnv.AGENT_EXPERIENCE_DIR;
  Object.assign(childEnv, env);

  const transport = new StdioClientTransport({
    command: "node",
    args,
    env: childEnv,
    stderr: "inherit",
  });
  const client = new Client({ name: "agent-experience-evals", version: "0.1.0" });
  await client.connect(transport);
  const session = ledger?.session(tag) ?? null;

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    if (session) {
      if (name === "skills_list") {
        const sc = res.structuredContent ?? {};
        session.record({
          kind: "browse",
          label: `skills_list ${sc.detail ?? "?"} (${sc.returned ?? "?"}/${sc.total ?? "?"})`,
          chars: jsonChars(sc),
          tool: name,
          tier: sc.detail,
        });
      } else if (name === "activate_skill") {
        session.record({
          kind: "activation",
          label: String(args?.name ?? "unknown"),
          chars: res.content?.[0]?.text?.length ?? 0,
          tool: name,
        });
      } else if (name === "skill_provenance" || name === "skill_experience" || name === "skill_updates_available") {
        session.record({
          kind: "inspect",
          label: `${name} ${args?.name ?? ""}`.trim(),
          chars: jsonChars(res.structuredContent ?? {}),
          tool: name,
        });
      }
    }
    return res;
  };

  const read = async (uri) => {
    const res = await client.readResource({ uri });
    if (session) {
      const c = res.contents?.[0];
      session.record({
        kind: "reference",
        label: uri,
        chars: c?.text?.length ?? c?.blob?.length ?? 0,
        uri,
      });
    }
    return res;
  };

  try {
    return await fn({
      call,
      read,
      listTools: async () => (await client.listTools()).tools,
      ledger: session,
    });
  } finally {
    try {
      await client.close();
    } catch {
      /* server already gone */
    }
  }
}
