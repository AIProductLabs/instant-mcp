/**
 * The pages per-person sign-in serves: the consent page and the error page
 * (specs/136-per-person-upstream, "The consent page", D-03, D-05). Each is
 * one document with no script and nothing loaded from elsewhere, and every
 * value that came from a client is escaped.
 */

/**
 * Sent with every page and every other response of the mode. The policy
 * allows nothing but the form, which posts to this server: no script, no
 * style sheet, no image. The pages therefore carry no style, and need none.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** Text as it may stand in an HTML document, in content or in an attribute. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"'`=/]/g, (char) => `&#${char.charCodeAt(0)};`);
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** True when a redirect URI names this computer. */
export function isLoopbackRedirect(redirectUri: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(redirectUri).hostname);
  } catch {
    return false;
  }
}

function page(title: string, body: string, head = ""): string {
  return (
    "<!doctype html>\n" +
    '<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    `<title>${escapeHtml(title)}</title>${head}</head>\n` +
    `<body>\n${body}\n</body></html>\n`
  );
}

export interface ConsentPage {
  /** Where the form is posted: a path of this server. */
  readonly action: string;
  /** The token the form carries, tied to the cookie set with the page. */
  readonly csrf: string;
  /** The client's own name for itself. */
  readonly clientName: string;
  readonly clientId: string;
  /** The redirect URI of this request, already checked for this client. */
  readonly redirectUri: string;
  /** What the configuration calls the upstream provider. */
  readonly providerName: string;
  /** The scopes Instant MCP will ask the provider for. */
  readonly scopes: readonly string[];
  /** `info.title` of the API description. */
  readonly apiTitle: string;
  /** This server's URL. */
  readonly publicUrl: string;
}

/**
 * The consent page. It names who is asking and, most prominently, where the
 * answer is sent; a client chooses its own name, and the page says so.
 */
export function consentPage(input: ConsentPage): string {
  const { redirectUri } = input;
  let host: string;
  try {
    host = new URL(redirectUri).host;
  } catch {
    host = redirectUri;
  }
  const e = escapeHtml;
  const scopes =
    input.scopes.length === 0
      ? `<p>It asks ${e(input.providerName)} for no scope: what it may do there is set at ${e(input.providerName)}.</p>`
      : `<p>It asks ${e(input.providerName)} for these scopes:</p>\n<ul>\n${input.scopes
          .map((scope) => `<li><code>${e(scope)}</code></li>`)
          .join("\n")}\n</ul>`;
  const loopback = isLoopbackRedirect(redirectUri)
    ? '\n<p id="loopback-warning"><strong>Warning:</strong> that address is this computer. Any program running on it can receive the answer. Continue only if you started this from a program on this computer.</p>'
    : "";
  return page(
    `Allow access to ${input.apiTitle}?`,
    [
      "<h1>You will be sent back to</h1>",
      `<p id="redirect-host"><strong>${e(host)}</strong></p>`,
      `<p>Full address: <code id="redirect-uri">${e(redirectUri)}</code></p>${loopback}`,
      "<h2>Who is asking</h2>",
      `<p>A program that calls itself <strong id="client-name">${e(input.clientName)}</strong> wants to use <strong id="api-title">${e(input.apiTitle)}</strong> as you.</p>`,
      "<p>A program chooses its own name. The address above is where your answer goes: allow only if you recognize it.</p>",
      `<p>Its identifier: <code id="client-id">${e(input.clientId)}</code></p>`,
      "<h2>What happens if you allow</h2>",
      `<p>This server, <code id="server-url">${e(input.publicUrl)}</code>, sends you to <strong id="provider-name">${e(input.providerName)}</strong> to sign in, and then calls ${e(input.apiTitle)} with your own account when the program asks it to.</p>`,
      scopes,
      `<form method="post" action="${e(input.action)}">`,
      `<input type="hidden" name="csrf" value="${e(input.csrf)}">`,
      '<button type="submit" name="decision" value="deny">Deny</button>',
      '<button type="submit" name="decision" value="allow">Allow</button>',
      "</form>",
    ].join("\n"),
  );
}

/**
 * The answer to the consent form: a page that sends the browser on, to the
 * provider or back towards the client. It is a page and not a redirect
 * because a browser holds every redirect after a form's submission to the
 * `form-action` of the page the form was on, which here is this server
 * only. The page has no script: it uses the refresh a document may ask
 * for, and a link for a browser that does not follow one.
 */
export function onwardPage(location: string): string {
  const to = escapeHtml(location);
  return page(
    "Continuing",
    `<p id="onward">Continuing. If nothing happens, <a href="${to}" rel="noreferrer">continue</a>.</p>`,
    `<meta http-equiv="refresh" content="0;url=${to}">`,
  );
}

/** A page that says a sign-in did not go on, in fixed words. */
export function errorPage(heading: string, message: string): string {
  return page(
    heading,
    `<h1>${escapeHtml(heading)}</h1>\n<p id="message">${escapeHtml(message)}</p>\n` +
      "<p>Nothing was sent to the program that asked. To try again, start from that program.</p>",
  );
}
