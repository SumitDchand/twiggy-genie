import { test } from "node:test";
import assert from "node:assert/strict";
import { CONTRACT_CASE_IDS, runCommerceRepoContract } from "../contracts/commerceRepo.contract.ts";
import { makeMemoryRepo } from "./memoryRepo.ts";

runCommerceRepoContract(async (seed) => makeMemoryRepo(seed), (name, fn) => { test(name, fn); });

test("contract suite declares 22 cases", () => assert.equal(CONTRACT_CASE_IDS.length, 22));
