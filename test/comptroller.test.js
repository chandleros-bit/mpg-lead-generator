import { test } from "node:test";
import assert from "node:assert/strict";
import { matchPermit, ownerFromPermit, titleCase, permitQueryUrl, lookupOwner } from "../lib/comptroller.js";

const SHOP = { name: "Fruit Fix Katy", address: "6037 Fry Rd Ste 144, Katy, TX 77449, USA", zip: "77449" };

function row(o) {
  return { taxpayer_name: "JENNY I LOPEZ", taxpayer_organization_type: "IS", outlet_name: "FRUIT FIX",
    outlet_address: "6037 FRY RD STE 144", outlet_zip_code: "77449", ...o };
}

test("a sole proprietor's permit gives the owner's name", () => {
  const owner = ownerFromPermit(matchPermit(SHOP, [row()]));
  assert.deepEqual(owner, { name: "Jenny I Lopez", entity: null, title: "Owner", source: "comptroller", confidence: "high" });
});

test("an LLC's permit gives the company, and the owner stays blank", () => {
  const owner = ownerFromPermit(matchPermit(SHOP, [row({ taxpayer_organization_type: "CL", taxpayer_name: "FRUIT FIX KATY LLC" })]));
  assert.equal(owner.name, null);
  assert.equal(owner.entity, "Fruit Fix Katy LLC");
});

test("a strip center picks the permit whose name matches the shop", () => {
  const rows = [
    row({ outlet_name: "IMPERIAL PHO", taxpayer_name: "PHO LLC", taxpayer_organization_type: "CL", outlet_address: "6037 FRY RD # 200" }),
    row(),
    row({ outlet_name: "H-TOWN CRAWFISH", taxpayer_name: "CRAWFISH CO", taxpayer_organization_type: "CL", outlet_address: "6037 FRY RD STE 313" }),
  ];
  assert.equal(matchPermit(SHOP, rows).outlet_name, "FRUIT FIX");
});

test("no guessing: no name match, another street, or a tie all leave it blank", () => {
  assert.equal(matchPermit(SHOP, [row({ outlet_name: "OLD TENANT TACOS", taxpayer_name: "MARIA GOMEZ" })]), null);
  assert.equal(matchPermit(SHOP, [row({ outlet_address: "6037 MASON RD" })]), null);
  assert.equal(matchPermit(SHOP, [row(), row({ taxpayer_name: "SOMEONE ELSE" })]), null);
  assert.equal(matchPermit(SHOP, []), null);
  assert.equal(ownerFromPermit(null), null);
});

test("names are title-cased with company suffixes kept upper", () => {
  assert.equal(titleCase("JUAN ANTONIO MEDINA CRUZ"), "Juan Antonio Medina Cruz");
  assert.equal(titleCase("POINT WIRELESS LLC"), "Point Wireless LLC");
  assert.equal(titleCase("FRANCISCO CAMPOS JR"), "Francisco Campos Jr");
});

test("the query asks the open data API for permits at one street number in one ZIP", () => {
  const url = decodeURIComponent(permitQueryUrl({ zip: "77449", streetNumber: "6037" }));
  assert.match(url, /^https:\/\/data\.texas\.gov\/resource\/jrea-zgmq\.json\?/);
  assert.match(url, /outlet_zip_code='77449' AND starts_with\(outlet_address, '6037 '\)/);
  // Injection-safe: quotes cannot escape the literal.
  assert.doesNotMatch(decodeURIComponent(permitQueryUrl({ zip: "77449'", streetNumber: "60'37" })), /'60'37/);
});

test("lookup degrades to blank when the API fails", async () => {
  const failing = async () => ({ ok: false });
  assert.equal(await lookupOwner(SHOP, { fetchImpl: failing }), null);
  const throwing = async () => { throw new Error("down"); };
  assert.equal(await lookupOwner(SHOP, { fetchImpl: throwing }), null);
  const ok = async () => ({ ok: true, json: async () => [row()] });
  assert.equal((await lookupOwner(SHOP, { fetchImpl: ok })).name, "Jenny I Lopez");
  assert.equal(await lookupOwner({ ...SHOP, address: "Fry Rd" }, { fetchImpl: ok }), null);
});
