# Use an API described in RAML, API Blueprint, WADL, TypeSpec or Smithy

**Goal:** turn a description that Instant MCP does not read into an OpenAPI file, once, and serve a few
operations from it.

Instant MCP reads OpenAPI, Swagger 2.0 and [some other sources](README.md). For the formats here, a separate
tool writes the OpenAPI file:

| Format        | Tool                                                                   | Version tried    | Writes      |
| ------------- | ---------------------------------------------------------------------- | ---------------- | ----------- |
| RAML 0.8, 1.0 | [`amf-client-js`](https://www.npmjs.com/package/amf-client-js)         | 5.17.0           | OpenAPI 3.0 |
| API Blueprint | [`apib2swagger`](https://github.com/kminami/apib2swagger)              | 1.17.2           | OpenAPI 3.0 |
| WADL          | [SoapUI](https://github.com/SmartBear/soapui), open source             | 5.10.1           | Swagger 2.0 |
| TypeSpec      | [`@typespec/openapi3`](https://typespec.io/docs/emitters/openapi3/openapi/) | 1.19.0      | OpenAPI 3.0 |
| Smithy        | [Smithy CLI](https://smithy.io/2.0/guides/smithy-cli/index.html)       | 1.75.1           | OpenAPI 3.1 |

All were tried on 2026-12-30, and each had a release in the two months before. For gRPC, see
[Use a gRPC service](use-a-grpc-service.md).

First look for an OpenAPI file from the API's owner. It is better than a converted one.

## Steps

### 1. Convert the description

Follow the part for your format. Each ends with a file `openapi.json` in the current folder. Then go to [step 2](#2-check-the-result).

#### RAML

```sh
npx --package amf-client-js@5.17.0 amf translate \
  -in "RAML 1.0" -mime-in application/yaml \
  -out "OAS 3.0" -mime-out application/json \
  api.raml > openapi.json
```

- Keep the `>`: the command fails when it is given the name of an output file.
- A `displayName` on a method becomes the `operationId`. Without one, Instant MCP makes a longer name from the
  method and path, such as `get_comicId_info_0_json___4801ea8ecd`.
- The project's GitHub repository is archived, while new versions still appear on npm. Expect to have
  nowhere to report a problem.

#### API Blueprint

```sh
npx apib2swagger@1.17.2 --open-api-3 -i api.apib -o openapi.json
```

Three things in a blueprint decide whether the result can be used:

- **A title.** Without a `# My API` heading at the top, `validate` says that `info.title` must not be empty. Add
  the heading, or pass `--info-title "My API"`.
- **A name for each action.** The name becomes the `operationId`. An action that is only `## GET` is skipped;
  write `## Get an agency [GET]`.
- **`+ Parameters` directly under the action.** Below `+ Request`, the parameters are lost without a message.

#### WADL

SoapUI has the conversion in its window: **File > New REST Project > Import WADL**, then **Project > Export
Swagger/OpenAPI Definition**. The steps here use the same code without the window.

Download and unpack the [SoapUI binary](https://github.com/SmartBear/soapui/releases/tag/v5.10.1) for your system.
Save the description as `api.wadl`. If `base` in its `<resources>` element is relative, such as `./`, replace it with
the full address. Save this next to it as `convert.groovy`:

```groovy
import com.eviware.soapui.impl.rest.*
import com.eviware.soapui.impl.rest.support.WadlImporter
import com.eviware.soapui.impl.wsdl.WsdlProject
import com.smartbear.swagger.Swagger2Exporter

def project = new WsdlProject()
def service = project.addNewInterface("My API", RestServiceFactory.REST_TYPE)
new WadlImporter(service).initFromWadl(new File("api.wadl").toURI().toString())
new Swagger2Exporter(project).exportToFileSystem(
    new File("openapi.json").absolutePath, "1.0.0", "json", [service] as RestService[], "/")
System.exit(0)
```

```sh
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/SoapUI-5.10.1:/soapui:ro" -v "$PWD:/work" -w /work \
  eclipse-temurin:21-jdk java -Djava.awt.headless=true \
  -cp '/soapui/bin/soapui-5.10.1.jar:/soapui/lib/*' groovy.ui.GroovyMain convert.groovy
```

- **`baseUrl` is the host alone**, such as `https://api.example.com`. The paths in the result already hold the rest.
- **A path with both a `GET` and a `POST` is skipped**, because SoapUI gives both the same `operationId`. Remove
  the ids, and Instant MCP makes one for each operation:

  ```sh
  jq 'del(.paths[][] | objects | .operationId)' openapi.json > openapi-fixed.json
  ```

  Then replace `openapi.json` with it: `mv openapi-fixed.json openapi.json`.

- The texts in the WADL's `doc` elements and the shape of a request body are lost. The agent then has only the
  path to go by, so write a `description` for each operation you list.

#### TypeSpec

In the folder with `main.tsp`:

```sh
npm install --save-dev @typespec/compiler@1.19.0 @typespec/http@1.19.0 @typespec/openapi3@1.19.0
npx tsp compile main.tsp --emit @typespec/openapi3 \
  --option "@typespec/openapi3.emitter-output-dir=$PWD" \
  --option "@typespec/openapi3.output-file=openapi.json"
```

- A project that has a `package.json` already names the libraries it needs: use `npm install` and its own versions.
- With `@versioned`, `openapi.json` holds the last version only. For another one, use
  `output-file=openapi.{version}.json`, which writes a file for each, and copy the one you want to `openapi.json`.
- When a version's value is an empty text, `validate` says that `info.version` must not be empty: give it a value.

#### Smithy

[Install the CLI](https://smithy.io/2.0/guides/smithy-cli/cli_installation.html). Save this as `smithy-build.json`
next to the folder with the model, here `model`, and name your own service:

```json
{
  "version": "1.0",
  "sources": ["model"],
  "maven": {
    "dependencies": [
      "software.amazon.smithy:smithy-aws-traits:1.75.1",
      "software.amazon.smithy:smithy-openapi:1.75.1"
    ]
  },
  "plugins": {
    "openapi": {
      "service": "example.shop#Shop",
      "protocol": "aws.protocols#restJson1",
      "version": "3.1.0"
    }
  }
}
```

```sh
smithy build
cp build/smithy/source/openapi/Shop.openapi.json openapi.json
```

The file in `build` is named after the service.

- This is for a service with the protocol `restJson1`. For `alloy#simpleRestJson`, which smithy4s uses, set that as
  `protocol` and add `com.disneystreaming.alloy:alloy-core:0.3.43` and
  `com.disneystreaming.alloy:alloy-openapi_2.13:0.3.43` to the dependencies.
- Add the libraries your model itself uses to `dependencies` too.
- The file has no address, so `baseUrl` is yours to fill in.
- Most AWS services want requests signed with Signature Version 4. In releases after 0.24.0,
  `credentials.type: aws-sigv4` does that: see [Call an AWS service](call-an-aws-service.md).

### 2. Check the result

```sh
npx instant-mcp operations ./openapi.json
```

Compare the list with the original description:

- **Is an operation missing?** A `warning:` line says which one was skipped and why.
- **Are all parameters there**, and required only where the API requires them?
- **Is a code with leading zeros a text?** One blueprint gave the type of `012` as `number`. The agent then sends `12`,
  and the API answers 404. Correct it to `string`.
- **Does each `read` only read?** Instant MCP takes every `GET` for a read, whatever the API does with it.
- **Is the address right**, and does it start with `https`? An old description may still have `http`.
- **Is the sign-in there?** Set `credentials` from the API's documentation, not from the converted file.

Correct the original and convert again where you can. A change made in `openapi.json` is lost the next time.

### 3. Configure and validate

Save this as `instant-mcp.yaml`, with a name from step 2:

```yaml
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://xkcd.com

operations:
  get_comicId_info_0_json___4801ea8ecd:
    description: Gets one comic by its number.
```

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

Keep `openapi.json` next to the configuration and under version control. When the API changes, convert again and
compare the two files: `refresh` does not run a converter.

## Check it worked

[Run a tool call by hand](check-a-configuration.md#3-run-a-tool-call-by-hand), with an operation that only reads. With
the configuration above and `{ "comicId": "614" }`:

```text
HTTP 200 OK
Content-Type: application/json

{"month": "7", "num": 614, "link": "", "year": "2009", "news": "", "safe_title": "Woodpecker", …
```

## If the conversion fails

You need only the operations the agent will use. [Describe those calls by hand](describe-an-api-by-hand.md): for a
few of them it is often quicker than repairing a description. Of four blueprints from other projects, two did
not convert at all.

## What has been run

On 2026-12-30, on Linux, with Node.js 22 and a build of this repository at 0.21.0. Each file passed `validate`, and the
operation named here was called at the public service and answered 200.

| Format        | Description                                                                 | Changed first                                   | Called                          |
| ------------- | --------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------- |
| RAML 0.8      | [XKCD](https://github.com/raml-apis/XKCD)                                    | Nothing; `baseUrl` set to `https`                | `GET /{comicId}/info.0.json`    |
| API Blueprint | [USAspending, one agency](https://github.com/fedspendingtransparency/usaspending-api/blob/master/usaspending_api/api_contracts/contracts/v2/agency/toptier_code.md) | Title, action name, place of the parameters, type of the code | `GET /api/v2/agency/{toptier_code}/` |
| WADL          | [IPM Decisions](https://ipmdecisions.nibio.no/api/dss/apidocs/application.wadl) | `base`                                        | `GET /api/dss/rest/dss/crop/{cropCode}` |
| TypeSpec      | [SWAPI](https://github.com/connorjs/swapi-typespec)                          | The empty version                                | `GET /films/{filmId}`           |
| Smithy        | [FIDE ratings](https://github.com/lenguyenthanh/fide), `simpleRestJson`      | Nothing                                          | `GET /api/players/fide/{fide_id}` |

Converted and listed with `operations`, but not called: the RAML 1.0 description of
[MMseqs2](https://github.com/soedinglab/MMseqs2-App), and a small `restJson1` model written for this page. SoapUI's
window was not used, and nothing was run on macOS or Windows.

## Related

- [Choose which operations to expose](choose-operations.md)
- [Describe an API that has no description](describe-an-api-by-hand.md)
- [Return only the fields an agent needs](shape-a-response.md)
