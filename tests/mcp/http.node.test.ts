/**
 * HTTP gate tests for POST /mcp (Claude, src/mcp/http.ts). OUR tests. Each status is tested on its own (CX-03 D6).
 * Uses web-standard Request objects. No server, SDK or network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AuthResolver, UserContext } from "../../src/domain/types.ts";
import { canonicalOrigin, gateMcpRequest, MAX_MCP_BODY_BYTES, parseAllowedOrigins } from "../../src/mcp/http.ts";

const USER = { userId: "u1" } as UserContext;
const GOOD = "tg_abc-DEF_123.xyz~+/=";
const calls: string[] = [];
const auth: AuthResolver = { async resolveBearer(t) { calls.push(t); return t === GOOD ? USER : null; } };
const ORIGINS = parseAllowedOrigins("https://twiggy.example", "http://127.0.0.1:3000, https://inspector.example");

const req = (init: { method?: string; headers?: Record<string, string>; url?: string } = {}) =>
  new Request(init.url ?? "http://127.0.0.1:3000/mcp", {
    method: init.method ?? "POST",
    headers: init.headers ?? {},
    ...((init.method ?? "POST") === "POST" ? { body: "{}" } : {}),
  });
const bearer = (t = GOOD) => ({ authorization: `Bearer ${t}` });

test("H-01 valid bearer without Origin → ok with the resolved user", async () => {
  const g = await gateMcpRequest(req({ headers: bearer() }), ORIGINS, auth);
  assert.ok(g.ok);
  assert.equal(g.user, USER);
});

test("H-02 valid bearer with each allowed Origin → ok; case-insensitive scheme keyword", async () => {
  for (const o of ["https://twiggy.example", "http://127.0.0.1:3000", "https://inspector.example"]) {
    assert.ok((await gateMcpRequest(req({ headers: { ...bearer(), origin: o } }), ORIGINS, auth)).ok, o);
  }
  assert.ok((await gateMcpRequest(req({ headers: { authorization: `bearer ${GOOD}` } }), ORIGINS, auth)).ok);
});

test("H-03 401: missing, empty, Basic, malformed, unknown token, token only in the query string", async () => {
  const cases: Record<string, string>[] = [
    {}, { authorization: "" }, { authorization: "Bearer" }, { authorization: "Bearer " },
    { authorization: `Basic ${btoa("a:b")}` }, { authorization: `Bearer ${GOOD} extra` }, { authorization: `Token ${GOOD}` },
    bearer("not-issued"),
  ];
  for (const h of cases) {
    const g = await gateMcpRequest(req({ headers: h }), ORIGINS, auth);
    assert.ok(!g.ok, JSON.stringify(h));
    assert.equal(g.response.status, 401, JSON.stringify(h));
    assert.match(g.response.headers.get("www-authenticate") ?? "", /^Bearer /);
    assert.ok(!(await g.response.text()).includes(GOOD), "token never echoed");
  }
  const q = await gateMcpRequest(req({ url: `http://127.0.0.1:3000/mcp?access_token=${GOOD}` }), ORIGINS, auth);
  assert.ok(!q.ok && q.response.status === 401);
  const bad = await gateMcpRequest(req({ headers: bearer("not-issued") }), ORIGINS, auth);
  assert.ok(!bad.ok);
  assert.match(bad.response.headers.get("www-authenticate")!, /invalid_token/);
});

test("H-04 403 with a valid bearer: foreign, null, malformed, trailing-slash, path, wildcard-like and case-variant origins", async () => {
  for (const o of ["https://evil.example", "null", "not a url", "https://twiggy.example/", "https://twiggy.example/mcp",
    "https://sub.twiggy.example", "http://twiggy.example", "HTTPS://twiggy.example", "https://twiggy.example:443x", "*"]) {
    const g = await gateMcpRequest(req({ headers: { ...bearer(), origin: o } }), ORIGINS, auth);
    assert.ok(!g.ok, o);
    assert.equal(g.response.status, 403, o);
  }
});

test("H-05 403 is decided before the token is looked up (no token oracle for hostile pages)", async () => {
  calls.length = 0;
  const g = await gateMcpRequest(req({ headers: { ...bearer(), origin: "https://evil.example" } }), ORIGINS, auth);
  assert.ok(!g.ok && g.response.status === 403);
  assert.equal(calls.length, 0);
  const noTok = await gateMcpRequest(req({ headers: { origin: "https://evil.example" } }), ORIGINS, auth);
  assert.ok(!noTok.ok && noTok.response.status === 403);
});

test("H-06 405 for GET, DELETE, PUT, OPTIONS even with a valid bearer; Allow: POST", async () => {
  for (const m of ["GET", "DELETE", "PUT", "OPTIONS"]) {
    const g = await gateMcpRequest(req({ method: m, headers: bearer() }), ORIGINS, auth);
    assert.ok(!g.ok, m);
    assert.equal(g.response.status, 405, m);
    assert.equal(g.response.headers.get("allow"), "POST");
  }
});

test("H-07 413 above the size limit, from the declared length, before auth", async () => {
  calls.length = 0;
  const g = await gateMcpRequest(req({ headers: { ...bearer(), "content-length": String(MAX_MCP_BODY_BYTES + 1) } }), ORIGINS, auth);
  assert.ok(!g.ok && g.response.status === 413);
  assert.equal(calls.length, 0);
});

test("H-08 origin configuration fails closed and stays exact", () => {
  assert.equal(canonicalOrigin("https://a.example"), "https://a.example");
  assert.equal(canonicalOrigin("https://a.example/"), null);
  assert.equal(canonicalOrigin("ftp://a.example"), null);
  assert.equal(canonicalOrigin("null"), null);
  assert.deepEqual([...parseAllowedOrigins(undefined, undefined)], []);
  assert.deepEqual([...parseAllowedOrigins("http://localhost:3000", " ,, ")], ["http://localhost:3000"]);
  for (const bad of ["*", "https://*.example", "https://a.example/", "localhost:3000"]) {
    assert.throws(() => parseAllowedOrigins(bad, undefined), /Invalid origin/, bad);
    assert.throws(() => parseAllowedOrigins("https://ok.example", bad), /Invalid origin/, bad);
  }
});
