# Feature Specification: SOAP, WS-Security username tokens

**Feature Branch**: `fv/304-work` (issue AIProductLabs/instant-mcp#304)

**Created**: 2026-12-29

**Status**: Built.

**Input**: The third of the three steps in [271-soap-wsdl](../271-soap-wsdl/spec.md), after
[303-soap-calls](../303-soap-calls/spec.md): a username token in the SOAP header, as text and as a digest,
made by the executor from the credential provider.

The design is that of 271, "Sign-in". This document says what this step decides where it was open.

## What this step decides

```yaml
credentials:
  type: wss-username
  passwordType: digest # or text
  usernameEnv: HR_USER # or username, or usernameKeychain
  env: HR_PASSWORD # or keychain
```

- **`passwordType` has no default.** The service decides which form it takes, and a guess that is wrong
  looks like a wrong password.
- **The other fields are those of `basic`**, without `emptyPassword`: nobody has asked for it.
  A username may contain `:` here, and may not be empty.
- **`text` needs `https`, also with `http.allowPrivateNetwork`.** 271 says so without an exception, and a
  service on a private network without `https` has the digest.
- **The digest is that of the UsernameToken Profile 1.0**: Base64(SHA-1(nonce + created + password)), with 16
  random bytes and the time in UTC. The profile names SHA-1; there is no other to choose.
- **"Every request" is every `POST` that leaves**: also one that follows a redirect, and the read that is sent
  again after a 401. A service may refuse a nonce it has seen in a request it did not answer.
- **`text` has no nonce and no time.** The profile makes them optional there, and they protect nothing next to
  the password itself.
- **No `Timestamp`.** It is a part of WS-Security outside the token. It can be added when someone names a
  service that needs it.
- **What is redacted**: the password, the digest, and the username when it is read from a variable or the
  keychain. One written in the file is no secret, as for `basic`. 271 says "username and password"; redacting
  a name that the operator wrote in plain text would only damage answers that contain it. The forms XML
  writes are found, and so is an envelope quoted as the text of an error page.
- **The nonce and the time are not redacted.** Without the digest they say nothing.
- **Only with `api.soap`**, alone: not in a list of credentials.
- **`validate` does not warn of the `Security` header** the WSDL's binding asks for when this credential is
  set. It is known by its namespace, so another header of that name is still warned of.
- **`init` does not propose it.** A policy of the WSDL can name a username token, but often does not say which
  form. The guide shows the section to write.

## User Scenarios & Testing *(mandatory)*

In `test/soap-username-token.test.ts`, against a local service that reads the token with code of its own:

1. **Given** either form and either version of SOAP, **Then** the service accepts the call.
2. **Given** a wrong password, **Then** the result is `soap-fault`, and the password is not in it.
3. **Given** a variable that is missing, or a value XML cannot carry, **Then** nothing is sent, and the message
   names the variable and not its value.
4. **Given** several calls, a redirect, or a 401, **Then** no nonce is used twice.
5. **Given** a service that echoes the token, **Then** the password, the digest and the username are
   redacted from the result, the fault, the error and the log, in each form XML can write.
6. **Given** `text` and an `http` address, or `wss-username` without `api.soap`, **Then** the configuration is
   refused.

## Requirements

- **FR-001**: The token MUST be written by the executor from what the credential provider gives, and no
  argument may reach it.
- **FR-002**: The nonce and the time MUST be new for every request that is sent.
- **FR-003**: The password, the digest and their XML-escaped forms MUST be redacted from results, logs and
  errors.
- **FR-004**: A password MUST NOT be sent as text to an address without `https`.
