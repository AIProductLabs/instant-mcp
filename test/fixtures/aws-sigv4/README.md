# AWS Signature Version 4: what the tests compare with

| File | What it is |
| --- | --- |
| `aws-suite.json` | The 38 cases of AWS's published test suite, from `tests/aws-signing-test-suite/v4` of [awslabs/aws-c-auth](https://github.com/awslabs/aws-c-auth) at `24bae87`. Changed in form only: the files of a case that are about the `Authorization` header are the fields of one JSON object. Copyright Amazon.com, Inc. or its affiliates; Apache License 2.0, in [LICENSE](LICENSE) and [NOTICE](NOTICE). |
| `special-characters.json` | Requests with special characters in the path and the query, and the signature that botocore, AWS's own Python library, gives for each. Written by `botocore-signatures.py`. |

The keys are AWS's published examples and open nothing.

To sign the second file again, after adding a case, with botocore installed:

```sh
python3 test/fixtures/aws-sigv4/botocore-signatures.py
```
