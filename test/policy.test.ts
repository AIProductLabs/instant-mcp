import { describe, expect, it } from "vitest";
import type { OperationPolicy } from "../src/config/index.js";
import {
  AllowlistPolicyProvider,
  PolicyDeniedError,
  authorizeInvocation,
} from "../src/policy/index.js";

const ops = (entries: Record<string, boolean>): Map<string, OperationPolicy> =>
  new Map(
    Object.entries(entries).map(([id, allowWrite]) => [id, { allowWrite }]),
  );

describe("AllowlistPolicyProvider", () => {
  const policy = new AllowlistPolicyProvider(
    ops({ listPets: false, createPet: false, deletePet: true }),
  );

  it("allows allowlisted reads", () => {
    expect(
      policy.evaluate({ operationId: "listPets", isWrite: false }),
    ).toEqual({
      allowed: true,
    });
  });

  it("denies operations not in the allowlist", () => {
    expect(policy.evaluate({ operationId: "other", isWrite: false })).toEqual({
      allowed: false,
      reason: "not-allowlisted",
    });
  });

  it("denies allowlisted writes without allowWrite", () => {
    expect(
      policy.evaluate({ operationId: "createPet", isWrite: true }),
    ).toEqual({
      allowed: false,
      reason: "write-not-allowed",
    });
  });

  it("allows writes with allowWrite", () => {
    expect(
      policy.evaluate({ operationId: "deletePet", isWrite: true }),
    ).toEqual({
      allowed: true,
    });
  });

  it("does not resolve inherited names such as toString", () => {
    expect(
      policy.evaluate({ operationId: "toString", isWrite: false }),
    ).toEqual({
      allowed: false,
      reason: "not-allowlisted",
    });
  });

  it("is not widened by later changes to the caller's map", () => {
    const source = ops({ createPet: false });
    const copy = new AllowlistPolicyProvider(source);
    source.set("createPet", { allowWrite: true });
    expect(
      copy.evaluate({ operationId: "createPet", isWrite: true }).allowed,
    ).toBe(false);
  });
});

describe("authorizeInvocation", () => {
  const policy = new AllowlistPolicyProvider(
    ops({ createPet: false, listPets: false }),
  );

  it("rejects a write invocation even when requested directly", () => {
    let error: unknown;
    try {
      authorizeInvocation(policy, { operationId: "createPet", isWrite: true });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(PolicyDeniedError);
    expect(error).toMatchObject({
      operationId: "createPet",
      reason: "write-not-allowed",
    });
  });

  it("rejects a non-allowlisted invocation", () => {
    expect(() =>
      authorizeInvocation(policy, { operationId: "deletePet", isWrite: true }),
    ).toThrow(PolicyDeniedError);
  });

  it("permits an allowed invocation", () => {
    expect(() =>
      authorizeInvocation(policy, { operationId: "listPets", isWrite: false }),
    ).not.toThrow();
  });
});
