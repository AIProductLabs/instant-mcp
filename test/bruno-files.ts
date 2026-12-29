// The collection of test/fixtures/bruno/pets.yml as the files Bruno keeps of
// it: in the Bru language, and in YAML.
import { readFileSync } from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";

export type Files = Readonly<Record<string, string>>;

export function writeFiles(directory: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

export const PETS_EXPORT = readFileSync(
  new URL("./fixtures/bruno/pets.yml", import.meta.url),
  "utf8",
);

const DOTENV = `# local
export DB=dotenv-secret-38
QUOTED="dotenv-secret-39"
`;

export const PETS_BRU: Files = {
  ".env": DOTENV,
  "bruno.json": JSON.stringify({
    version: "1",
    name: "Pets",
    type: "collection",
    ignore: ["node_modules", ".git", "drafts"],
    proxy: {
      config: {
        auth: { username: "proxy-user-secret-01", password: "proxy-secret-02" },
      },
    },
    clientCertificates: {
      certs: [{ domain: "example.com", passphrase: "passphrase-secret-03" }],
    },
  }),
  "collection.bru": `headers {
  X-Collection: collection-header-secret-06
  X-Trace: collection-trace-secret-07
}

auth {
  mode: oauth2
}

auth:oauth2 {
  grant_type: client_credentials
  access_token_url: https://ana:token-url-secret-08@id.example.com/token
  client_id: client-id-secret-09
  client_secret: client-secret-10
  credentials_placement: body
  credentials_id: credentials
  token_header_prefix: Bearer
}

auth:oauth2:additional_params:access_token_req:body {
  tenant: tenant-secret-11
}

vars:pre-request {
  shared: variable-secret-12
}

script:pre-request {
  bru.setVar("a", "script-13");
}

docs {
  Pets of a kennel, with credentials: env-secret-04, confidential, example-secret-31.
}
`,
  "environments/Local.bru": `vars {
  host: https://api.example.com
  hook: env-secret-04
  word: confidential
  @object
  typed: '''
    {"pin": "env-typed-secret-05"}
  '''
}
vars:secret [
  vault,
  ~other
]
color: #ff0000
`,
  "Animals/folder.bru": `meta {
  name: Animals
  seq: 1
}

headers {
  X-Trace: folder-trace-secret-14
  ~X-Off: folder-off-secret-15
}

auth {
  mode: basic
}

auth:basic {
  username: basic-user-secret-16
  password: basic-secret-17
}
`,
  "Animals/zz first.bru": `meta {
  name: List pets
  type: http
  seq: 1
  tags: [
    smoke
    slow-test
  ]
}

get {
  url: {{ host }}/pets?limit=10&access_token=query-secret-18&tag=tag-secret-19
  body: none
  auth: apikey
}

params:query {
  @description('How many')
  limit: 10
  access_token: query-secret-18
  tag: tag-secret-19
  ~draft: param-off-secret-20
}

headers {
  "X-Api-Key": header-secret-21
  Cookie: session=cookie-secret-22
}

auth:apikey {
  key: X-Key
  value: apikey-secret-23
  placement: header
}

auth:bearer {
  token: unused-secret-40
}

body:json {
  {"token": "unused-secret-41"}
}

docs {
  Lists pets. Try apikey-secret-23, param-off-secret-20 or passphrase-secret-03.
}

example {
  name: One
  description: One pet

  request: {
    url: https://api.example.com/pets?q=example-query-secret-24
    method: get
    mode: none
    headers: {
      X-Other: "example-header-secret-25",
    }
  }

  response: {
    body: {
      type: json
      content: '''
        {"name": "example-secret-31"}
      '''
    }
  }
}
`,
  "Animals/add.bru": `meta {
  name: Add pet variable-secret-12
  type: http
  seq: 2
}

post {
  url: {{host}}/pets/:petId/{{?part name}}/AbCd1234EfGh5678IjKl
  body: json
  auth: inherit
}

params:path {
  @description("The pet")
  petId: path-secret-26
}

body:json {
  {
    // comment
    "name": "body-secret-27",
    "age": {{age}},
    "password": "body-secret-28",
    "env-secret-04": 1
  }
}

vars:pre-request {
  local: local-secret-29
}

tests {
  test("a", () => {});
}
`,
  "Animals/login.bru": `meta {
  name: Log in
  type: http
  seq: 3
}

post {
  url: {{host}}/login
  body: form-urlencoded
  auth: none
}

body:form-urlencoded {
  username: form-user-secret-30
  password: form-secret-32
  ~otp: form-off-secret-33
}
`,
  "upload.bru": `meta {
  name: Upload
  type: http
  seq: 2
}

post {
  url: {{host}}/upload
  body: multipart-form
}

body:multipart-form {
  file: @file(/home/ana/file-secret-34.pdf) @contentType(application/pdf)
}
`,
  "call.bru": `meta {
  name: Call
  type: grpc
  seq: 3
}

grpc {
  url: grpcs://grpc.example.com
  body: grpc
}

metadata {
  authorization: grpc-secret-35
}
`,
  "socket.bru": `meta {
  name: Socket ws-secret-36
  type: ws
  seq: 4
}

ws {
  url: wss://ws.example.com?key=ws-url-secret-37
  body: ws
}

body:ws {
  name: message 1
  content: '''
    {"token": "ws-secret-36"}
  '''
}
`,
  // No part of the collection: bruno.json says so, or Bruno never reads it.
  "drafts/broken.bru": "get {",
  "node_modules/x/broken.bru": "get {",
  "readme.md": "# Pets",
};

/** The export with each request, folder and environment in its own file. */
function asYamlFiles(): Files {
  interface Item {
    info: { name: string; type?: string };
    items?: Item[];
  }
  const root = parse(PETS_EXPORT) as {
    items?: Item[];
    config: { environments?: { name: string }[] };
  };
  const files: Record<string, string> = { ".env": DOTENV };
  const add = (path: string, items: readonly Item[]): void => {
    items.forEach((item, i) => {
      const { items: inside, ...own } = item;
      if (inside === undefined) files[`${path}${9 - i}.yml`] = stringify(own);
      else {
        files[`${path}dir${i}/folder.yml`] = stringify(own);
        add(`${path}dir${i}/`, inside);
      }
    });
  };
  add("", root.items ?? []);
  delete root.items;
  for (const environment of root.config.environments ?? [])
    files[`environments/${environment.name}.yml`] = stringify(environment);
  delete root.config.environments;
  files["opencollection.yml"] = stringify({
    ...root,
    extensions: { bruno: { ignore: ["drafts"] } },
  });
  files["drafts/broken.yml"] = "a: [";
  return files;
}
export const PETS_YAML = asYamlFiles();
