import {describe, expect, it} from "vitest";
import {Authenticator, Role, hashToken} from "../../../src/api/auth.js";

describe("Authenticator", () => {
  const signing = "s".repeat(43);
  const admin = "a".repeat(43);
  const both = "b".repeat(43);
  const auth = new Authenticator({
    signing: [hashToken(signing), hashToken(both)],
    admin: [hashToken(admin), hashToken(both)],
  });

  it("gives every message the signing role when disabled", () => {
    const disabled = new Authenticator(undefined);
    expect(disabled.enabled).toBe(false);
    expect([...disabled.roles(undefined)]).toEqual([Role.signing]);
  });

  it("gives no role when enabled with no tokens", () => {
    expect(new Authenticator({}).roles(`Bearer ${signing}`).size).toBe(0);
  });

  it("maps a token to its roles", () => {
    expect([...auth.roles(`Bearer ${signing}`)]).toEqual([Role.signing]);
    expect([...auth.roles(`Bearer ${admin}`)]).toEqual([Role.admin]);
    expect([...auth.roles(`Bearer ${both}`)].sort()).toEqual([Role.admin, Role.signing]);
  });

  it.each([
    ["no header", undefined],
    ["empty header", ""],
    ["unknown token", `Bearer ${"x".repeat(43)}`],
    ["the hash instead of the token", `Bearer ${hashToken(signing)}`],
    ["another scheme", `Basic ${signing}`],
    ["lowercase scheme", `bearer ${signing}`],
    ["trailing data", `Bearer ${signing} extra`],
    ["no token", "Bearer "],
  ])("gives no role for %s", (_name, header) => {
    expect(auth.roles(header).size).toBe(0);
  });
});
