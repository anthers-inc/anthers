// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { shareTokenOf } from "./share-link";

const TOKEN = "8367cc846696bd9cd5abef363e3b6fd1";

describe("share token resolution", () => {
	test("reads the query token on an ordinary page", () => {
		expect(shareTokenOf("/works/a-quiet-year-12", `?share=${TOKEN}`)).toBe(TOKEN);
	});

	test("reads the path token on an embed", () => {
		expect(shareTokenOf(`/embed/${TOKEN}`, "")).toBe(TOKEN);
	});

	test("prefers the embed path token over a query value", () => {
		expect(shareTokenOf(`/embed/${TOKEN}`, "?share=deadbeef00")).toBe(TOKEN);
	});

	test("rejects malformed tokens in either position", () => {
		expect(shareTokenOf("/works/a-quiet-year-12", "?share=not-a-token")).toBeNull();
		expect(shareTokenOf("/embed/not-a-token", "")).toBeNull();
		expect(shareTokenOf(`/embed/${TOKEN}/extra`, "")).toBeNull();
	});
});
