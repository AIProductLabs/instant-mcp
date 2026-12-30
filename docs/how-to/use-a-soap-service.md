# Use a SOAP service

**Goal:** give an agent a few operations of a SOAP service, from its WSDL, with writes off and with
the description fixed at what you approved.

You give the address of the WSDL, or a saved copy. Instant MCP reads the operations from it, and for
each call it writes the envelope, reads the answer as JSON, and reports a fault as an error. The agent
never sees XML.

Calls need version 0.21.0 or later. The [username token](#a-service-that-takes-a-ws-security-username-token)
and the [headers of a service's own](#a-service-with-headers-of-its-own) are in the repository and in
no release yet. To try them before the next release, clone the repository, run `npm ci` and
`npm run build` in it, and write `node <clone>/dist/cli/main.js` where this guide writes
`npx instant-mcp`.

The example is a public service with facts about countries. It needs no account, only reads, and
answers over plain `http` only, which is why the commands here have `--allow-private-network`. Leave
that option out for a service with `https`. Every output on this page was printed by a run on
2026-12-29, with paths shortened; see [What has been run](#what-has-been-run).

## What you need

- The WSDL: version 1.1, with document/literal messages, over SOAP 1.1 or 1.2. Most services have one
  at their address with `?wsdl` at the end.
- If the service needs a credential: HTTP Basic, a bearer token, a key in an HTTP header, OAuth
  client credentials, a WS-Security username token inside the envelope, or a value in a SOAP
  header that the WSDL declares.

## Steps

### 1. See what the service offers

```sh
npx instant-mcp operations --allow-private-network \
  --wsdl "http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL"
```

```text
SOAP service: "CountryInfoService", port "CountryInfoServiceSoap", SOAP 1.1
Address in the WSDL: "http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso"
Files: 1

Operations (21):
  CapitalCity                           88  Returns the name of the captial city for the passed country code
  CountriesUsingCurrency                97  Returns a list of all countries that use the same currency code. Pass a ISO currency code
  ...
```

An operation that cannot be used is listed with the reason. Nothing is written, and the service itself
is not called.

### 2. Create the configuration

In an empty directory:

```sh
npx instant-mcp init --allow-private-network \
  --wsdl "http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL"
```

This writes two files. `CountryInfoService.wsdl.json` is the **snapshot**: the WSDL and every file it
loads. `instant-mcp.yaml` names it and pins it by its hash, and has every operation as a comment.

- For a service with a password, add `--username-env HR_USER --token-env HR_PASSWORD`; for a bearer
  token, `--token-env` alone. These are names of environment variables, never the values.
- The WSDL's own address is often wrong or plain `http`. Give the right one with `--base-url`.
- When a file of the WSDL is on another host, allow it with `--import-origin https://that.host`.
- When the WSDL is behind a sign-in, save it with its files and give `--wsdl ./service.wsdl`.

### 3. List the operations, and say which only read

A WSDL does not say whether an operation changes something, and a name such as `GetEmployee` proves
nothing. Read the service's documentation, then write it down:

```yaml
version: 1

api:
  soap:
    url: "http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso"
    wsdl: "./CountryInfoService.wsdl.json"
    sha256: 6facc44a222a7b636e0e3a75e5a5852c9bfe7ca9f1658fac84c6c105a76b2cd5
    source: "http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL"

operations:
  FullCountryInfo: { access: read }
  ListOfCurrenciesByName:
    access: read
    response:
      select: ["ListOfCurrenciesByNameResult.tCurrency[].sISOCode"]
      maxBytes: 200

http:
  allowPrivateNetwork: true # only because this service has no https
```

- `access: read` for one that only reads. It may be sent a second time after a refused credential.
- `allowWrite: true` for one that changes something and that the agent may call. It is never sent twice.
- An entry with neither is not a tool.

A service with `https` and a password has, in place of the last section:

```yaml
credentials:
  type: basic
  usernameEnv: HR_USER
  env: HR_PASSWORD
```

#### A service that takes a WS-Security username token

Some services want the username and the password inside the envelope, in a `wsse:Security` header, and
not in an HTTP header. Their documentation says "WS-Security", "UsernameToken", "PasswordText" or
"PasswordDigest". `init` does not write this section, so write it yourself:

```yaml
credentials:
  type: wss-username
  passwordType: digest # PasswordDigest; or text, for PasswordText
  usernameEnv: HR_USER
  env: HR_PASSWORD
```

- Use the form the service asks for. When it accepts both and has `https`, either will do.
- `text` sends the password as it is, so `api.soap.url` must be `https`. There is no option around it.
- `digest` has a nonce and the time, new for every request. Services refuse a time that is a few
  minutes off, so keep the machine's clock right.
- A wrong password usually comes back as a [fault](#a-fault), often `FailedAuthentication`.

The agent never sees the username or the password, and cannot give them: they are not arguments. Every
field is in [A WS-Security username token](../configuration.md#a-ws-security-username-token).

#### A service with headers of its own

Some large services, such as Bing Ads, PayPal and eBay, sign in with a SOAP header they define
themselves. `validate` names the headers an operation asks for:

```text
the SOAP operation "GetCampaignsByAccountId" asks for the SOAP headers "ApplicationToken", "AuthenticationToken", "CustomerAccountId", "CustomerId", "DeveloperToken", "Password", "UserName", which will not be sent
```

The service's documentation says which of them you need. Put what is not secret under `api.soap.headers`
and each secret in `credentials`:

```yaml
api:
  soap:
    # url, wsdl and sha256, as init wrote them
    headers:
      CustomerId: "1234567"
      CustomerAccountId: "7654321"
credentials:
  - type: soap-header
    element: DeveloperToken
    env: ADS_DEVELOPER_TOKEN
  - type: soap-header
    element: AuthenticationToken
    env: ADS_ACCESS_TOKEN
```

- For a value inside a header, write the way to it: PayPal's password is
  `RequesterCredentials/Credentials/Password`.
- With one secret, `credentials` is that one section, without the list.
- A name the WSDL does not have stops `validate`, which then lists the ones it has.
- A token here is sent as it is and never renewed. An access token that lasts an hour, as that of Bing
  Ads does, must be replaced by something else.
- NetSuite's `tokenPassport` has a signature made for each call, which cannot be sent.

The agent never sees these headers and cannot change them. Every rule is in
[SOAP headers of a service's own](../configuration.md#soap-headers-of-a-services-own).

### 4. Check it

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

```text
API: SOAP service CountryInfoService
Description format: WSDL 1.1
Upstream: http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso

Tools (2):                                 bytes  approx. tokens
  FullCountryInfo         read   SOAP 1.1    372              93
  ListOfCurrenciesByName  read   SOAP 1.1    275              69
                                    total    647             162
```

It contacts nothing. Read its warnings: they name the optional parts the agent cannot give, a SOAP
header the service asks for and you do not send, and a `response` path that matches nothing in the answer. A large service
makes large tools; the figures show it, and [search mode](serve-a-large-api.md) helps.

### 5. Add the server to your client

As for any configuration: [Add the server to an MCP client](connect-a-client.md).

## Check it worked

`FullCountryInfo` with `{ "sCountryISOCode": "IS" }`:

```text
HTTP 200 OK
Content-Type: application/json

{"FullCountryInfoResult":{"sISOCode":"IS","sName":"Iceland","sCapitalCity":"Reykjavik","sPhoneCode":"354","sContinentCode":"EU","sCurrencyISOCode":"ISK","sCountryFlag":"http://www.oorsprong.org/WebSamples.CountryInfo/Flags/Iceland.jpg","Languages":{"tLanguage":[{"sISOCode":"is","sName":"Icelandic"}]}}}
```

`tLanguage` is a list although Iceland has one: the WSDL says that it may repeat. Values stay text, so
`"354"` is what the service wrote.

`ListOfCurrenciesByName` is shaped by its `response` section. Paths start inside the answer's element:

```text
{"ListOfCurrenciesByNameResult":{"tCurrency":[{"sISOCode":"AFA"},{"sISOCode":"DZD"}, ...

[response shaped by the server configuration: fields were left out and the result was cut to its first 200 bytes; 200 of 6922 bytes returned]
```

## A fault

A service reports a problem as a fault, and some send it with status 200. The agent gets an error
whatever the status. This is the EU's service for VAT numbers, asked about an invalid one; it answered
with 200:

```text
Error (soap-fault): the SOAP service answered with a fault

Code: env:Server
Reason: INVALID_INPUT
```

For a write, a line says that it may have taken effect. The detail of a fault, which can hold a stack
trace of the server, goes to the agent and not to the log.

## When the service changes

```sh
npx instant-mcp refresh --config instant-mcp.yaml
```

It downloads the WSDL again and says, for each listed operation, whether its input, its answer, its
action or the headers it asks for changed. It also says when the service's address or its policies did. `--write` pins the new one. Until then the agent keeps the tools you approved.

## What it does not do

- rpc/encoded and rpc/literal messages, WSDL 2.0, attachments (MIME, MTOM) and WS-Addressing.
- Signed or encrypted messages, SAML, the `Timestamp` of WS-Security, and SOAP headers the
  WSDL does not declare.
- A type that others extend is sent as itself: the agent cannot choose a derived one.

For one call of a service without a usable WSDL,
[write the envelope yourself](describe-an-api-by-hand.md#a-service-that-takes-xml). A list of one is
then not a list, and a fault with status 200 is not an error.

## What has been run

On 2026-12-29, with the CLI built from the repository after 0.20.0, on Linux with Node.js 22, by hand:
the commands of this page, and a script that played the MCP client over stdio.

| What | With | What happened |
| --- | --- | --- |
| `operations --wsdl`, `init --wsdl`, `validate` | CountryInfo | As shown on this page. |
| `serve`, and calls to `FullCountryInfo`, `CapitalCity`, `ListOfContinentsByName`, `ListOfCurrenciesByName` | CountryInfo, SOAP 1.1 and SOAP 1.2 (`api.soap.port: CountryInfoServiceSoap12`) | The same results in both. One language for Iceland and two for the Netherlands, both as a list. `</x><b>1</b>` as the country: "Country not found in the database". |
| `serve`, and calls to `Add` and `Divide` | A calculator (`http://www.dneonline.com/calculator.asmx?WSDL`) | 19 and 23 gave 42. A division by zero gave a fault with status 500, with the server's stack trace as the reason. |
| `serve`, and `checkVat` with the invalid number `0` of the country `XX` | VIES (`https://ec.europa.eu/taxation_customs/vies/checkVatService.wsdl`, with `--base-url` for its `https` address) | A fault with status 200, given as `soap-fault`. |

On 2026-12-30, with the CLI built from the repository after 0.21.0 and placeholder tokens, without an
account: `init --wsdl`, `validate` with the headers above, and a call to `GetCampaignsByAccountId` of
Bing Ads. It answered with the fault `InvalidCredentials`, and with the same one when no header was
sent, so this does not show that it read them.

Not run: a service with a credential it accepts, a service on a private network, a write that changes something,
and a client such as Claude in front.

## Related

- [A SOAP service as the upstream](../configuration.md#a-soap-service-as-the-upstream): every field and
  rule.
- [Fix common errors](fix-common-errors.md#tool-errors).
