Throwaway prototype for #271, removed in the next commit. `survey.mjs` reads the ten WSDLs, `gen.mjs`
and `check.py` (needs lxml) make and check envelopes, `lists.mjs` and `hand.mjs` measure, and `live.mjs`
calls a public service. Create `cache/` first. `live.mjs` also needs `src/xml/read.ts` of #294 beside it.
