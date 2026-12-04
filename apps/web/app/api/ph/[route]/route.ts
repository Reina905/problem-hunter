import { publicWebEnv } from "../../../../lib/public-env.ts";
import { handleProxyRequest, type ProxyDeps } from "../_proxy/proxy.ts";
import { consoleProxyLog } from "../_proxy/proxy-log.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const deps: ProxyDeps = {
  fetch: (input, init) => fetch(input, init),
  env: publicWebEnv,
  now: () => Date.now(),
  newRequestId: () => crypto.randomUUID(),
  log: consoleProxyLog,
};

interface RouteContext {
  readonly params: Promise<{ route: string }>;
}

async function handle(request: Request, context: RouteContext): Promise<Response> {
  const { route } = await context.params;
  return handleProxyRequest(request, route, deps);
}

// Exporting HEAD and OPTIONS stops Next.js from answering them automatically.
export {
  handle as GET,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as HEAD,
  handle as OPTIONS,
};
