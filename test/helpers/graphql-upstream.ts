// A local GraphQL endpoint for the tests of the graphql kind
// (specs/228-graphql-kind). It answers the introspection query from a schema
// it is given, can ask for a token, answer with a status or a redirect, and
// serves the same schema as a published SDL file at /schema.graphql. It
// runs the operations it is sent, with their variables, against a root value
// it is given. It records each request it received.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildSchema, graphqlSync, printSchema } from "graphql";

export interface GraphqlUpstreamOptions {
  /** SDL of the schema it serves. */
  readonly sdl: string;
  /** When set, a POST without `authorization: Bearer <token>` gets 401. */
  readonly token?: string;
  /** Answer every POST with this status and a GraphQL error. */
  readonly status?: number;
  /** Answer every POST with a 307 to this path. */
  readonly redirectTo?: string;
  /** The root value queries and mutations are run against. */
  readonly rootValue?: Record<string, unknown>;
}

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

export interface TestGraphqlUpstream {
  /** The endpoint, `http://127.0.0.1:<port>/graphql`. */
  readonly url: string;
  /** The published schema, `http://127.0.0.1:<port>/schema.graphql`. */
  readonly schemaUrl: string;
  readonly requests: RecordedRequest[];
  /** Serve another schema from now on. */
  setSdl(sdl: string): void;
  close(): Promise<void>;
}

export async function startGraphqlUpstream(
  options: GraphqlUpstreamOptions,
): Promise<TestGraphqlUpstream> {
  let schema = buildSchema(options.sdl);
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const path = req.url ?? "/";
      requests.push({
        method: req.method ?? "",
        path,
        headers: req.headers,
        body,
      });
      if (req.method === "GET" && path === "/schema.graphql") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(printSchema(schema));
        return;
      }
      if (req.method !== "POST" || path !== "/graphql") {
        res.writeHead(404).end();
        return;
      }
      const reply = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (options.redirectTo !== undefined) {
        res.writeHead(307, { location: options.redirectTo }).end();
        return;
      }
      if (
        options.token !== undefined &&
        req.headers.authorization !== `Bearer ${options.token}`
      ) {
        reply(401, { errors: [{ message: "Authentication required" }] });
        return;
      }
      if (options.status !== undefined) {
        reply(options.status, { errors: [{ message: "Server says no" }] });
        return;
      }
      let parsed: {
        query?: string;
        operationName?: string;
        variables?: Record<string, unknown>;
      };
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        reply(400, { errors: [{ message: "not JSON" }] });
        return;
      }
      reply(
        200,
        graphqlSync({
          schema,
          source: parsed.query ?? "",
          ...(parsed.variables !== undefined && {
            variableValues: parsed.variables,
          }),
          ...(options.rootValue !== undefined && {
            rootValue: options.rootValue,
          }),
          ...(parsed.operationName !== undefined && {
            operationName: parsed.operationName,
          }),
        }),
      );
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/graphql`,
    schemaUrl: `http://127.0.0.1:${port}/schema.graphql`,
    requests,
    setSdl(sdl) {
      schema = buildSchema(sdl);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
