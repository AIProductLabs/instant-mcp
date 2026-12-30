// A WSDL 1.1 as the operations of one port (specs/271-soap-wsdl, "Reading a
// WSDL"): document/literal over HTTP, SOAP 1.1 or 1.2. An operation that
// cannot be called is kept with the rule that keeps it from being one.
import { createHash } from "node:crypto";
import { hasUnsafeNameChars, quote } from "../openapi/sanitize.js";
import type { SoapInputSchema, SoapVersion } from "../openapi/types.js";
import { WSDL_NS } from "./files.js";
import {
  inputSchemaOf,
  Shapes,
  Usability,
  type InputNotes,
} from "./input-schema.js";
import { Schemas, type ElementPart, type RefusedPart } from "./schemas.js";
import { WsdlError, type WsdlFiles } from "./snapshot.js";
import {
  childOf,
  childrenOf,
  keyOf,
  resolveQName,
  textIn,
  type QName,
  type XmlNode,
} from "./tree.js";
import { WSSE_NS } from "./username-token.js";

const BINDINGS: Readonly<Record<string, SoapVersion>> = {
  "http://schemas.xmlsoap.org/wsdl/soap/": "1.1",
  "http://schemas.xmlsoap.org/wsdl/soap12/": "1.2",
};
const HTTP_TRANSPORTS = new Set([
  "http://schemas.xmlsoap.org/soap/http",
  "http://www.w3.org/2003/05/soap/bindings/HTTP/",
  "http://www.w3.org/2003/05/soap/bindings/HTTP",
]);
const MIME_NS = "http://schemas.xmlsoap.org/wsdl/mime/";

/** An operation of the port that can be called. */
export interface UsableSoapOperation {
  readonly name: string;
  readonly doc?: string;
  /** The SOAP action; empty when the WSDL gives none. */
  readonly action: string;
  /** The element the body of the request has. */
  readonly element: { readonly namespace: string; readonly name: string };
  /** That element, and the one the body of the answer has, if it has one. */
  readonly messages: SoapMessages;
  readonly inputSchema: SoapInputSchema;
  readonly notes: InputNotes;
  /** Headers the binding asks for. */
  readonly headers: readonly SoapHeader[];
  /** Their names with their namespaces, in a fixed order. For `refresh`. */
  readonly headerNames: readonly string[];
  /** What the request and the answer are, for `refresh`: a hash of each. */
  readonly inputShape: string;
  readonly answerShape: string;
}

/** What is sent and what comes back, as the schemas describe them. */
export interface SoapMessages {
  readonly request: ElementPart;
  readonly answer?: ElementPart;
}

export interface UnusableSoapOperation {
  readonly name: string;
  readonly rule: string;
}

export interface WsdlService {
  /** The service, or the binding of a file without one. */
  readonly title: string;
  readonly port?: string;
  readonly version: SoapVersion;
  /** The address the WSDL gives. It has no effect on a call. */
  readonly address?: string;
  readonly operations: readonly UsableSoapOperation[];
  readonly unusable: readonly UnusableSoapOperation[];
  /** What a policy of the port asks for that is not supported. */
  readonly policies: readonly string[];
  readonly policyShape: PolicyShape;
}

/**
 * What the policies say and where each is attached, for `refresh`. Those of
 * an operation are apart, so that a new operation is no change of the others.
 */
export interface PolicyShape {
  /** Of the port and the binding as a whole. */
  readonly service: string;
  /** By the name of the operation; absent for one without a policy. */
  readonly operations: ReadonlyMap<string, string>;
}

export function unusableMessage({ name, rule }: UnusableSoapOperation): string {
  return `the SOAP operation ${quote(name)} cannot be used: ${rule}`;
}

/** One part of the definitions, with the namespace it is named in. */
interface Named {
  readonly node: XmlNode;
  readonly ns: string;
}

function namedParts(
  definitions: readonly XmlNode[],
  local: string,
): Map<string, Named> {
  const parts = new Map<string, Named>();
  for (const root of definitions) {
    const ns = root.attributes.get("targetNamespace") ?? "";
    for (const node of childrenOf(root, WSDL_NS, local)) {
      const key = keyOf({ ns, local: node.attributes.get("name") ?? "" });
      if (!parts.has(key)) parts.set(key, { node, ns });
    }
  }
  return parts;
}

function refer(
  parts: ReadonlyMap<string, Named>,
  node: XmlNode,
  attribute: string,
): Named | undefined {
  const value = node.attributes.get(attribute);
  const name = value === undefined ? undefined : resolveQName(node, value);
  return name === undefined ? undefined : parts.get(keyOf(name));
}

/** The SOAP extension element of a binding, an operation or a port. */
function extension(
  node: XmlNode,
  local: string,
): { node: XmlNode; version: SoapVersion } | undefined {
  for (const child of node.children) {
    const version = Object.hasOwn(BINDINGS, child.ns)
      ? BINDINGS[child.ns]
      : undefined;
    if (version !== undefined && child.local === local)
      return { node: child, version };
  }
  return undefined;
}

interface Port {
  readonly service: string;
  readonly name: string;
  readonly node: XmlNode;
  readonly binding: Named;
  readonly version: SoapVersion;
  readonly portType: string;
  readonly address?: string;
}

/** The version of a binding this can call: SOAP over HTTP. */
function soapVersion(binding: XmlNode): SoapVersion | undefined {
  const soap = extension(binding, "binding");
  return soap !== undefined &&
    HTTP_TRANSPORTS.has(soap.node.attributes.get("transport") ?? "")
    ? soap.version
    : undefined;
}

const portTypeOf = (binding: XmlNode): string => {
  const name = resolveQName(binding, binding.attributes.get("type") ?? "");
  return name === undefined ? "" : keyOf(name);
};

function choosePort(ports: readonly Port[], wanted: string | undefined): Port {
  const list = ports
    .map((p) => `${p.service}/${p.name} (SOAP ${p.version})`)
    .join(", ");
  if (wanted !== undefined) {
    const found = ports.filter(
      (p) => p.name === wanted || `${p.service}/${p.name}` === wanted,
    );
    const [only] = found;
    if (only === undefined)
      throw new WsdlError(
        `it has no SOAP port ${quote(wanted)}; api.soap.port can be one of: ${list}`,
      );
    if (found.length > 1)
      throw new WsdlError(
        `it has more than one port ${quote(wanted)}; write api.soap.port as <service>/<port>, one of: ${list}`,
      );
    return only;
  }
  const [first, second] = ports;
  if (first === undefined)
    throw new WsdlError("it has no port for SOAP 1.1 or 1.2 over HTTP");
  if (second === undefined) return first;
  if (
    ports.length === 2 &&
    first.service === second.service &&
    first.portType === second.portType &&
    first.version !== second.version
  )
    return first.version === "1.1" ? first : second;
  throw new WsdlError(
    `it has several SOAP ports; name one with api.soap.port (--soap-port): ${list}`,
  );
}

/** Policy assertions of the port that this server does not meet. */
function policiesOf(
  definitions: readonly XmlNode[],
  port: readonly XmlNode[],
): Pick<WsdlService, "policies" | "policyShape"> {
  const byId = new Map<string, XmlNode>();
  for (const root of definitions)
    for (const node of root.children)
      if (node.local === "Policy")
        for (const id of [
          ...[...node.foreign]
            .filter(([name]) => name.endsWith("}Id"))
            .map(([, value]) => value),
          node.attributes.get("Name"),
        ])
          if (id !== undefined) byId.set(id, node);
  const asks = new Set<string>();
  const seen = new Set<XmlNode>();
  const visit = (node: XmlNode) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (
      node.ns.includes("/addressing") &&
      (node.local === "UsingAddressing" || node.local === "Addressing") &&
      ![...node.foreign].some(
        ([name, value]) => name.endsWith("}Optional") && value === "true",
      )
    )
      asks.add("WS-Addressing");
    if (/securitypolicy/i.test(node.ns)) {
      if (/^(?:Signed|Endorsing)/.test(node.local)) asks.add("signing");
      if (/^(?:Content)?Encrypted/.test(node.local)) asks.add("encryption");
      if (/^(?:Asymmetric|Symmetric)Binding$/.test(node.local))
        asks.add("signing or encryption");
    }
    if (node.local === "PolicyReference") {
      const uri = node.attributes.get("URI") ?? "";
      const policy = byId.get(uri.replace(/^#/, ""));
      if (policy !== undefined) visit(policy);
    }
    node.children.forEach(visit);
  };
  port.forEach(visit);

  // Each policy once, and one it refers to by its hash: one can refer to
  // another many times.
  const hashes = new Map<XmlNode, string>();
  const referred = (node: XmlNode): XmlNode | undefined =>
    node.local === "PolicyReference"
      ? byId.get((node.attributes.get("URI") ?? "").replace(/^#/, ""))
      : undefined;
  const hashOf = (node: XmlNode): string => {
    const known = hashes.get(node);
    if (known !== undefined) return known;
    // Known before it is made: a policy can refer to itself.
    hashes.set(node, "itself");
    const policy = referred(node);
    const isPolicy = node.local === "Policy";
    const made =
      policy !== undefined
        ? hashOf(policy)
        : createHash("sha256")
            .update(
              JSON.stringify([
                node.ns,
                node.local,
                // The name of a policy is only what refers to it.
                [...node.attributes, ...node.foreign]
                  .filter(
                    ([name]) =>
                      !isPolicy || (name !== "Name" && !name.endsWith("}Id")),
                  )
                  .sort(([a], [b]) => (a < b ? -1 : 1)),
                textIn(node),
                node.children
                  .filter(({ local }) => local !== "documentation")
                  .map(hashOf)
                  .sort(),
              ]),
            )
            .digest("hex");
    hashes.set(node, made);
    return made;
  };
  // By operation, "" for none. An operation has a name, so no other is "".
  const stated = new Map<string, Set<string>>();
  const collect = (node: XmlNode, operation: string, place: string) => {
    if (
      node.local === "Policy" ||
      node.local === "PolicyReference" ||
      node.local === "UsingAddressing"
    ) {
      const here = stated.get(operation) ?? new Set();
      stated.set(operation, here.add(`${place} ${hashOf(node)}`));
      return;
    }
    const name = node.attributes.get("name") ?? "";
    const isOperation = node.ns === WSDL_NS && node.local === "operation";
    // The names of a port, a binding or an input say nothing of the place.
    // A hash, so that it does not grow with each level.
    const at = createHash("sha256")
      .update(
        JSON.stringify([place, node.local, node.local === "fault" ? name : ""]),
      )
      .digest("hex");
    for (const child of node.children)
      collect(child, isOperation ? name : operation, at);
  };
  for (const node of port) collect(node, "", "");
  const shapes = new Map(
    [...stated].map(([name, all]) => [name, [...all].sort().join("\n")]),
  );
  const service = shapes.get("") ?? "";
  shapes.delete("");
  return {
    policies: [...asks].sort(),
    policyShape: { service, operations: shapes },
  };
}

/** Read the operations of one port. Throws {@link WsdlError}. */
export function readWsdl(files: WsdlFiles, port?: string): WsdlService {
  const schemas = new Schemas(files);
  const { definitions } = schemas;
  const messages = namedParts(definitions, "message");
  const portTypes = namedParts(definitions, "portType");
  const bindings = namedParts(definitions, "binding");
  const services = namedParts(definitions, "service");

  const ports: Port[] = [];
  for (const { node: service } of services.values())
    for (const node of childrenOf(service, WSDL_NS, "port")) {
      const binding = refer(bindings, node, "binding");
      const version =
        binding === undefined ? undefined : soapVersion(binding.node);
      if (binding === undefined || version === undefined) continue;
      const address = extension(node, "address")?.node.attributes.get(
        "location",
      );
      ports.push({
        service: service.attributes.get("name") ?? "",
        name: node.attributes.get("name") ?? "",
        node,
        binding,
        version,
        portType: portTypeOf(binding.node),
        ...(address !== undefined && { address: address.trim() }),
      });
    }

  let chosen: Omit<Port, "service" | "name" | "node" | "portType">;
  let title: string;
  let portName: string | undefined;
  const attached: XmlNode[] = [];
  if (services.size > 0) {
    const found = choosePort(ports, port);
    chosen = found;
    title = found.service;
    portName = found.name;
    attached.push(found.node);
  } else {
    // ONVIF publishes files without a service.
    if (port !== undefined)
      throw new WsdlError(
        "it has no service, so it has no port for api.soap.port to name",
      );
    const soap = [...bindings.values()].flatMap((binding) => {
      const version = soapVersion(binding.node);
      return version === undefined ? [] : [{ binding, version }];
    });
    const [only] = soap;
    if (only === undefined || soap.length > 1)
      throw new WsdlError(
        `it has no service, and ${soap.length === 0 ? "no" : "more than one"} binding for SOAP over HTTP, so there is no port to choose`,
      );
    chosen = only;
    title = only.binding.node.attributes.get("name") ?? "";
  }
  attached.push(chosen.binding.node);

  const { operations, unusable } = readOperations(
    schemas,
    chosen.binding.node,
    refer(portTypes, chosen.binding.node, "type")?.node,
    messages,
  );
  return {
    title,
    ...(portName !== undefined && { port: portName }),
    version: chosen.version,
    ...(chosen.address !== undefined && { address: chosen.address }),
    operations,
    unusable,
    ...policiesOf(definitions, attached),
  };
}

/** What stops an operation from being used. */
class Unusable extends Error {}

const documentationOf = (node: XmlNode | undefined) => {
  const text =
    node === undefined
      ? undefined
      : childOf(node, WSDL_NS, "documentation")?.text.trim();
  return text === "" ? undefined : text;
};

/** The element of the body a message has, by the rules of document/literal. */
function bodyElement(
  message: XmlNode | undefined,
  bound: XmlNode | undefined,
  what: string,
): QName {
  if (message === undefined)
    throw new Unusable(`its ${what} message is not in the WSDL`);
  if (bound?.children.some((c) => c.ns === MIME_NS) === true)
    throw new Unusable(
      `its ${what} has attachments (MIME), which are not supported`,
    );
  const body = bound === undefined ? undefined : extension(bound, "body");
  if (body === undefined)
    throw new Unusable(
      `the binding does not say what the body of its ${what} is`,
    );
  if (body.node.attributes.get("use")?.trim() === "encoded")
    throw new Unusable(`its ${what} is encoded, which is not supported`);
  const named = body.node.attributes.get("parts")?.trim().split(/\s+/);
  const parts = childrenOf(message, WSDL_NS, "part").filter(
    (part) => named?.includes(part.attributes.get("name") ?? "") ?? true,
  );
  const [part] = parts;
  if (part === undefined || parts.length > 1)
    throw new Unusable(
      `the body of its ${what} has ${parts.length} parts, and one is needed`,
    );
  const element = part.attributes.get("element");
  if (element === undefined)
    throw new Unusable(
      `the body of its ${what} is given by a type and not by an element`,
    );
  const name = resolveQName(part, element);
  if (name === undefined)
    throw new Unusable(
      `the element ${quote(element)} of its ${what} has a prefix that is not declared`,
    );
  return name;
}

function readOperations(
  schemas: Schemas,
  binding: XmlNode,
  portType: XmlNode | undefined,
  messages: ReadonlyMap<string, Named>,
): Pick<WsdlService, "operations" | "unusable"> {
  const unusable: UnusableSoapOperation[] = [];
  const read: {
    readonly name: string;
    readonly doc?: string;
    readonly action: string;
    readonly body: ElementPart;
    readonly answer?: ElementPart;
    readonly headers: readonly QName[];
  }[] = [];
  const style = extension(binding, "binding")?.node.attributes.get("style");
  const bound = childrenOf(binding, WSDL_NS, "operation");
  const abstract = portType && childrenOf(portType, WSDL_NS, "operation");
  const nameOf = (node: XmlNode) => node.attributes.get("name") ?? "";
  const count = (nodes: readonly XmlNode[] | undefined, name: string) =>
    nodes?.filter((node) => nameOf(node) === name).length ?? 0;

  for (const name of new Set(bound.map(nameOf))) {
    try {
      if (name === "" || hasUnsafeNameChars(name))
        throw new Unusable("its name is not one that can be used");
      if (count(bound, name) > 1 || count(abstract, name) > 1)
        throw new Unusable(
          "the port has more than one operation of this name (overloading)",
        );
      const node = bound.find((n) => nameOf(n) === name);
      const operation = abstract?.find((n) => nameOf(n) === name);
      if (node === undefined || operation === undefined)
        throw new Unusable("its port type is not in the WSDL");
      const soap = extension(node, "operation")?.node;
      const input = childOf(node, WSDL_NS, "input");
      const output = childOf(node, WSDL_NS, "output");
      if ((soap?.attributes.get("style") ?? style)?.trim() === "rpc") {
        const encoded = [input, output].some(
          (n) =>
            n !== undefined &&
            extension(n, "body")?.node.attributes.get("use") === "encoded",
        );
        throw new Unusable(
          encoded
            ? "it is rpc/encoded, which is not supported and will not be"
            : "it is rpc/literal, which is not supported yet",
        );
      }
      const action = soap?.attributes.get("soapAction") ?? "";
      if (!/^[\x20\x21\x23-\x7e]*$/.test(action))
        throw new Unusable(
          "its SOAP action has a character that cannot be put in a header",
        );
      const asked = childOf(operation, WSDL_NS, "input");
      if (asked === undefined)
        throw new Unusable("it has no input: the service sends it");
      const answers = childOf(operation, WSDL_NS, "output");
      // WSDL 1.1 (2.4.3) tells the two apart by nothing but this order.
      if (
        answers !== undefined &&
        operation.children.indexOf(answers) < operation.children.indexOf(asked)
      )
        throw new Unusable(
          "its output comes before its input: the service sends the request",
        );
      const body = schemas.element(
        bodyElement(refer(messages, asked, "message")?.node, input, "input"),
      );
      if (body.kind === "refused")
        throw new Unusable(`${body.name}: ${body.reason}`);
      const answer =
        answers === undefined
          ? undefined
          : schemas.element(
              bodyElement(
                refer(messages, answers, "message")?.node,
                output,
                "output",
              ),
            );
      if (answer?.kind === "refused")
        throw new Unusable(`its answer: ${answer.name}: ${answer.reason}`);
      const doc = documentationOf(operation) ?? documentationOf(node);
      read.push({
        name,
        ...(doc !== undefined && { doc }),
        action,
        body,
        ...(answer !== undefined && { answer }),
        headers: headersOf(input, messages),
      });
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      unusable.push({ name, rule: error.message });
    }
  }

  const usability = new Usability();
  usability.add(read.map(({ body }) => body.type()));
  const shapes = new Shapes(
    read.flatMap(({ body, answer }) => [body, ...(answer ? [answer] : [])]),
  );
  const operations: UsableSoapOperation[] = [];
  for (const { name, doc, action, body, answer, headers } of read) {
    const input = inputSchemaOf(body, usability);
    if ("rule" in input) {
      unusable.push({ name, rule: input.rule });
      continue;
    }
    const inputShape = shapes.of(body);
    const answerShape = answer === undefined ? "" : shapes.of(answer);
    if (inputShape === undefined || answerShape === undefined) {
      const what = inputShape === undefined ? "input" : "answer";
      unusable.push({
        name,
        rule: `its ${what} has too many parts, counting those that types share each time`,
      });
      continue;
    }
    operations.push({
      name,
      ...(doc !== undefined && { doc }),
      action,
      element: { namespace: body.ns, name: body.name },
      messages: { request: body, ...(answer !== undefined && { answer }) },
      inputSchema: input.schema,
      notes: input.notes,
      headers: headers.map(({ ns, local }) => ({
        name: local,
        security: ns === WSSE_NS && local === "Security",
        part: () => schemas.element({ ns, local }),
      })),
      headerNames: [...new Set(headers.map(keyOf))].sort(),
      inputShape,
      answerShape,
    });
  }
  return { operations, unusable };
}

/** A header a binding asks for, by the element it has. */
export interface SoapHeader {
  readonly name: string;
  /** True for the header of WS-Security. */
  readonly security: boolean;
  /** Read only when the configuration sends it. */
  readonly part: () => ElementPart | RefusedPart;
}

/** The headers a binding asks for, by the element each has. */
function headersOf(
  input: XmlNode | undefined,
  messages: ReadonlyMap<string, Named>,
): QName[] {
  return (input?.children ?? []).flatMap((node) => {
    if (!Object.hasOwn(BINDINGS, node.ns) || node.local !== "header") return [];
    const name = node.attributes.get("part") ?? "";
    const part = childrenOf(
      refer(messages, node, "message")?.node ?? node,
      WSDL_NS,
      "part",
    ).find((p) => p.attributes.get("name") === name);
    const element = part?.attributes.get("element");
    if (part === undefined || element === undefined)
      return [{ ns: "", local: name }];
    return [
      {
        ns: resolveQName(part, element)?.ns ?? "",
        local: element.replace(/^.*:/, ""),
      },
    ];
  });
}
