# Lambda events

The two events are the examples of payload format version 2.0 that the AWS
documentation prints, copied on 2026-12-09. They were not recorded from a
deployed function: no AWS account was used.

| File | From |
| --- | --- |
| `function-url.json` | [Invoking Lambda function URLs](https://docs.aws.amazon.com/lambda/latest/dg/urls-invocation.html), "Request payload format" |
| `api-gateway-http.json` | [Create AWS Lambda proxy integrations for HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html), "Payload format version", format 2.0 |

The HTML entities of the pages (`&amp;`, `&lt;`, `&gt;`) are written as the
characters they stand for. The tests replace the method, the path, the headers
and the body, and keep everything else.
