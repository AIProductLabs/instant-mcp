// WSDLs for tests of the `soap` kind: one made around a piece of XSD, and a
// local server that gives files by path and records what was asked for.
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { WsdlFiles } from "../../src/soap/snapshot.js";
import { readWsdl, type WsdlService } from "../../src/soap/wsdl.js";

const NS = `xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
  xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"
  xmlns:xs="http://www.w3.org/2001/XMLSchema"
  xmlns:t="urn:t" xmlns:u="urn:u"`;

export interface WsdlParts {
  /** The content of `types`. Must have the element `t:Op`. */
  readonly schemas: string;
  /** In place of the one operation `Op` of the binding. */
  readonly bound?: string;
  readonly portType?: string;
  readonly messages?: string;
  /** In place of the service with one port. */
  readonly service?: string;
  /** Written in `definitions`, before the types. */
  readonly extra?: string;
  readonly style?: string;
}

export const LITERAL =
  '<wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output>';

export function wsdl(parts: WsdlParts): string {
  return `<wsdl:definitions name="Test" targetNamespace="urn:t" ${NS}>
${parts.extra ?? ""}
<wsdl:types>${parts.schemas}</wsdl:types>
<wsdl:message name="In"><wsdl:part name="p" element="t:Op"/></wsdl:message>
${parts.messages ?? ""}
<wsdl:portType name="PT">${
    parts.portType ??
    '<wsdl:operation name="Op"><wsdl:input message="t:In"/><wsdl:output message="t:In"/></wsdl:operation>'
  }</wsdl:portType>
<wsdl:binding name="B" type="t:PT">
<soap:binding transport="http://schemas.xmlsoap.org/soap/http" style="${parts.style ?? "document"}"/>
${parts.bound ?? `<wsdl:operation name="Op"><soap:operation soapAction="urn:t/Op"/>${LITERAL}</wsdl:operation>`}
</wsdl:binding>
${
  parts.service ??
  '<wsdl:service name="S"><wsdl:port name="P" binding="t:B"><soap:address location="https://soap.example.com/s"/></wsdl:port></wsdl:service>'
}
</wsdl:definitions>`;
}

/** A schema for `urn:t`, whose local elements are qualified. */
export const schema = (body: string, attributes = "") =>
  `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified" ${attributes}>${body}</xs:schema>`;

export const filesOf = (
  text: string,
  others: Readonly<Record<string, string>> = {},
): WsdlFiles => ({
  files: [
    { address: "service.wsdl", text },
    ...Object.entries(others).map(([address, body]) => ({
      address,
      text: body,
    })),
  ],
  missing: [],
});

/** The service whose `t:Op` is the element this XSD defines. */
export const serviceOf = (body: string, attributes?: string): WsdlService =>
  readWsdl(filesOf(wsdl({ schemas: schema(body, attributes) })));

export interface WsdlAnswer {
  readonly status?: number;
  readonly body?: string | Uint8Array;
  readonly type?: string;
  readonly location?: string;
}

export interface WsdlServer {
  readonly origin: string;
  /** Served by path, with the query. Can be changed between requests. */
  readonly answers: Record<string, WsdlAnswer>;
  readonly requests: { path: string; headers: IncomingHttpHeaders }[];
  close(): Promise<void>;
}

export async function startWsdlServer(
  answers: Record<string, WsdlAnswer> = {},
): Promise<WsdlServer> {
  const requests: WsdlServer["requests"] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push({ path, headers: request.headers });
    const answer = Object.hasOwn(answers, path)
      ? answers[path]
      : { status: 404, body: "no such file" };
    response.writeHead(answer?.status ?? 200, {
      "content-type": answer?.type ?? "text/xml; charset=utf-8",
      ...(answer?.location !== undefined && { location: answer.location }),
    });
    response.end(answer?.body ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    answers,
    requests,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
