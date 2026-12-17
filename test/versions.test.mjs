// Versions in tags and folder names (scripts/versions.mjs). Run with `pnpm test`.
import assert from "node:assert/strict";

import { test } from "vitest";

import { isNewer, newest, versionOf } from "../scripts/versions.mjs";

test("versionOf: x.y.z after the prefix, and nothing else", () => {
    assert.deepEqual(versionOf("0.10.3"), [0, 10, 3]);
    assert.deepEqual(versionOf("v1.2.30", "v"), [1, 2, 30]);
    for (const name of ["1.2.3", "xv1.2.3", "v1.2", "v1.2.3.4", "v1.2.3-beta", "v1.2.3\n", "v 1.2.3", "v", ""])
        assert.equal(versionOf(name, "v"), null, JSON.stringify(name));
});

test("isNewer: by number, the first part that differs deciding", () => {
    assert.ok(isNewer([1, 0, 0], [0, 9, 9]));
    assert.ok(isNewer([0, 10, 0], [0, 9, 9]));
    assert.ok(isNewer([0, 1, 10], [0, 1, 9]));
    assert.ok(!isNewer([0, 1, 9], [0, 1, 10]));
    assert.ok(!isNewer([0, 9, 9], [1, 0, 0]));
    assert.ok(!isNewer([1, 2, 3], [1, 2, 3]));
});

test("newest: the newest version, wherever it is in the list, and null without any", () => {
    assert.equal(newest(["app-0.0.9", "app-0.0.10", "app-0.0.2", "Update.exe", "app-1.0"], "app-"), "app-0.0.10");
    assert.equal(newest(["Update.exe", "v1.0.0"], "app-"), null);
    assert.equal(newest([], "v"), null);
});
