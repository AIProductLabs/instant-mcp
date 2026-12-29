// A second process on one account's sign-in, for
// test/auth-server/account-processes.test.ts. Run with the built package
// (test/global-setup.ts builds it), through child_process.fork:
//
//   account-child.mjs <dist/> <settings as JSON>
//
// It answers each message: "call" with the token a call would send, "close"
// after it has stopped as a server does. The key is read from STORE_KEY.
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [dist, text] = process.argv.slice(2);
const { path, provider, secret, given, clock, takeoverWaitMs, retryMs } =
  JSON.parse(text);
const load = (file) => import(pathToFileURL(join(dist, file)).href);
const { FileSecretStore, readStoreKeys } = await load("store/index.js");
const { AccountStore, ACCOUNT_SUBJECT } = await load(
  "auth-server/account-store.js",
);
const { PersonCredentialProvider } = await load("auth-server/credential.js");
const { UpstreamClient } = await load("auth-server/upstream.js");

const now = () => Date.now() + clock;
const store = await FileSecretStore.open({
  path,
  keys: readStoreKeys(["STORE_KEY"], process.env),
  shared: true,
  now,
});
const credentials = new PersonCredentialProvider({
  store: new AccountStore(store, { provider, givenToken: () => given, now }),
  upstream: new UpstreamClient(
    { provider, allowPrivateNetwork: true },
    { UPSTREAM_CLIENT_SECRET: secret },
    { now },
  ),
  account: ACCOUNT_SUBJECT,
  notify: (line) => process.send({ line }),
  now,
  takeoverWaitMs,
  retryMs,
});
process.on("message", async (what) => {
  if (what === "call") {
    const answer = await credentials.resolve({});
    process.send({ answer: answer.headers?.authorization ?? answer });
  } else {
    await credentials.close();
    await store.close();
    process.send({ closed: true });
    process.disconnect();
  }
});
process.send({ ready: true });
