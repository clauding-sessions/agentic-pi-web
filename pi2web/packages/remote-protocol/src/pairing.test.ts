// The pairing messages: strict, with bounded codes, keys and names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROTOCOL_VERSION, PairRequestSchema, PairingReplySchema, parseMessage } from "./index.ts";

const request = {
  type: "pair",
  protocol: PROTOCOL_VERSION,
  software: "0.1.0",
  code: "a".repeat(22),
  name: "Build box",
  publicKey: "M".repeat(59),
  proof: "s".repeat(86),
};

test("a pair request is strict and bounded", () => {
  assert.ok(parseMessage(PairRequestSchema, JSON.stringify(request)).ok);
  for (const bad of [
    { ...request, extra: 1 },
    { ...request, code: "a".repeat(21) },
    { ...request, code: `${"a".repeat(21)}=` },
    { ...request, name: "" },
    { ...request, name: "x".repeat(65) },
    { ...request, name: "evil\u0000name" },
    { ...request, name: "bidi‮name" },
    { ...request, publicKey: "not base64!" },
    { ...request, proof: "s".repeat(85) },
  ]) {
    assert.equal(parseMessage(PairRequestSchema, JSON.stringify(bad)).ok, false, JSON.stringify(bad).slice(0, 80));
  }
});

test("replies: pending, paired with a certificate and addresses, or a refusal", () => {
  const certificate = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
  const paired = { type: "paired", deviceId: "d-1", certificate, addresses: [{ host: "192.168.1.2", port: 31417 }] };
  for (const good of [{ type: "pending" }, paired, { type: "refuse", reason: "code", message: "Wrong code." }]) {
    assert.ok(parseMessage(PairingReplySchema, JSON.stringify(good)).ok, JSON.stringify(good));
  }
  for (const bad of [
    { ...paired, addresses: [] },
    { ...paired, addresses: [{ host: "evil.example", port: 1 }] },
    { ...paired, certificate: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n" },
    { type: "refuse", reason: "busy", message: "x" },
    { type: "pending", certificate },
  ]) {
    assert.equal(parseMessage(PairingReplySchema, JSON.stringify(bad)).ok, false, JSON.stringify(bad).slice(0, 80));
  }
});
