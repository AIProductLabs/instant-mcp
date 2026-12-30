import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    // Measured by "npm run test:coverage"; "npm test" does not measure.
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // text: the table in the CI log. html: uploaded as a workflow artifact.
      reporter: ["text", "html", "json-summary"],
      // Floors, not targets: each is the measured figure rounded down to a
      // whole percent after taking half a point off, so a different Node.js
      // version does not fail the build. See "Coverage" in CONTRIBUTING.md
      // for the baseline and for when to raise them.
      thresholds: {
        statements: 93,
        branches: 87,
        functions: 95,
        lines: 94,
        // The modules that enforce the safety rules are held higher than the
        // total. Vitest counts all the files a pattern matches together.
        "src/policy/**": {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
        "src/executor/**": {
          statements: 96,
          branches: 91,
          functions: 99,
          lines: 97,
        },
        "src/openapi/**": {
          statements: 97,
          branches: 94,
          functions: 98,
          lines: 97,
        },
        // The Google Discovery converter: what keeps an untrusted document's
        // paths to one segment per variable, and its credentials out of the
        // tool arguments.
        "src/discovery/**": {
          statements: 94,
          branches: 88,
          functions: 99,
          lines: 97,
        },
        // Calls described by hand in the configuration: what is refused at
        // startup.
        "src/described/**": {
          statements: 97,
          branches: 96,
          functions: 99,
          lines: 98,
        },
        // XML answers: what is refused, and how far a text can nest.
        "src/xml/**": {
          statements: 98,
          branches: 95,
          functions: 99,
          lines: 99,
        },
        // The Postman import: what keeps a collection's secrets out of the
        // document and off the terminal.
        "src/postman/**": {
          statements: 98,
          branches: 95,
          functions: 99,
          lines: 99,
        },
        // The curl import: which words of a command are values, so that none
        // is taken for a URL or a name.
        "src/curl/**": {
          statements: 99,
          branches: 94,
          functions: 99,
          lines: 99,
        },
        // The Insomnia import: where an export keeps its values, so that
        // each is looked for in what is written.
        "src/insomnia/**": {
          statements: 98,
          branches: 95,
          functions: 99,
          lines: 98,
        },
        // The Bruno import: where a collection keeps its values, and that
        // nothing outside its folder is read.
        "src/bruno/**": {
          statements: 97,
          branches: 92,
          functions: 99,
          lines: 98,
        },
        // The HAR import: what in a recorded session is a value, and that
        // only one origin of it is imported.
        "src/har/**": {
          statements: 98,
          branches: 94,
          functions: 99,
          lines: 99,
        },
        // The connection to an MCP upstream: the one place a request to it
        // is made, and the client that keeps its session.
        "src/mcp-upstream/**": {
          statements: 96,
          branches: 94,
          functions: 99,
          lines: 98,
        },
        // The GraphQL source: the pinned schema snapshot, the operator's
        // document and what of it can be a tool, and the one request
        // (introspection) that carries the credential.
        "src/graphql/**": {
          statements: 93,
          branches: 81,
          functions: 98,
          lines: 96,
        },
        // The SOAP source: which files a WSDL may make init and refresh read,
        // the pinned snapshot, and what of a schema can be a tool's input.
        "src/soap/**": {
          statements: 94,
          branches: 87,
          functions: 98,
          lines: 96,
        },
        // What per-person sign-in keeps, and the store it is kept in: the
        // encryption of stored credentials, and what makes a removed person
        // stay removed. Also the OAuth client of the upstream provider and
        // the credential that sends each person's own token. The `auth`
        // command is tested as a child process, which is not measured.
        "src/auth-server/**": {
          statements: 97,
          branches: 96,
          functions: 99,
          lines: 98,
        },
        "src/store/**": {
          statements: 95,
          branches: 88,
          functions: 96,
          lines: 97,
        },
        "src/transport/upstream/**": {
          statements: 95,
          branches: 91,
          functions: 92,
          lines: 97,
        },
      },
    },
  },
});
