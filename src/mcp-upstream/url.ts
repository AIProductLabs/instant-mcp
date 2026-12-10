/** Why an upstream URL is not accepted. Fixed text, no part of the URL. */
export class UpstreamUrlError extends Error {
  override readonly name = "UpstreamUrlError";
}

/**
 * The one address requests to an MCP upstream go to: `https`, a host, an
 * optional port and path. User info would become an `Authorization` header,
 * and a query or a fragment is not part of the first version. Plain `http`
 * is for an upstream on a private network, which the operator allows with
 * `http.allowPrivateNetwork`.
 */
export function parseUpstreamUrl(
  value: string,
  options: { readonly allowPrivateNetwork: boolean },
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UpstreamUrlError("the MCP server's URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new UpstreamUrlError("the MCP server's URL must begin with https://");
  if (url.protocol === "http:" && !options.allowPrivateNetwork)
    throw new UpstreamUrlError(
      "the MCP server's URL must begin with https:// (http:// is accepted only with http.allowPrivateNetwork)",
    );
  if (url.username !== "" || url.password !== "")
    throw new UpstreamUrlError(
      "the MCP server's URL must not contain a user name or a password",
    );
  // `search` and `hash` are empty for a bare "?" or "#", so the text is read.
  if (value.includes("?"))
    throw new UpstreamUrlError("the MCP server's URL must not have a query");
  if (value.includes("#"))
    throw new UpstreamUrlError("the MCP server's URL must not have a fragment");
  return url;
}
