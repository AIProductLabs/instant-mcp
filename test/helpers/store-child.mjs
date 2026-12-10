// A second process on a shared store, for test/store/shared.test.ts: adds
// one to a record, as many times as asked, each time as one change. Run
// with the built package (test/global-setup.ts builds it).
//
//   node store-child.mjs <dist/store/index.js as a URL> <store path> <times>
//
// The key is read from STORE_KEY.
import process from "node:process";

const [library, path, times] = process.argv.slice(2);
const { FileSecretStore, readStoreKeys } = await import(library);

const store = await FileSecretStore.open({
  path,
  keys: readStoreKeys(["STORE_KEY"], process.env),
  shared: true,
});
const key = { kind: "counter", owner: "", name: "n" };
for (let i = 0; i < Number(times); i += 1) {
  await store.transact((tx) => {
    tx.put(key, String(Number(tx.get(key) ?? "0") + 1));
  });
}
await store.close();
