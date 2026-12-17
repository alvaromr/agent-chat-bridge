// Checks the patches and lookups of mod/ against the Discord code in its HTTP cache (./cache.mjs), the version the app
// last loaded. Run with `pnpm check-discord`; Discord doesn't need to be open. Discord's code is only parsed, never
// run, and only the names of the patches and lookups are printed.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import ts from "typescript";

import { canonicalize } from "../../mod/src/renderer/regex.ts";
import { filesRoot } from "../bundle.mjs";
import { appPage, asset, discordVersion } from "./cache.mjs";

const SOURCES = [join(filesRoot(), "mod", "src"), join(filesRoot(), "plugins")];

/** File names of the page's scripts and of every chunk its webpack runtime can load (`__webpack_require__.u`). */
function currentFiles(page) {
    const files = [...page.matchAll(/<script[^>]*src="\/assets\/([\w.-]+\.js)"/g)].map(m => m[1]);
    // Other webpack instances (libdiscore's) have their own runtime; the main one names its chunks with a map.
    for (const file of [...files]) {
        const code = asset(file);
        if (code === null) continue;
        const start = code.search(/\.u=\w+=>/);
        const mapStart = start < 0 ? -1 : code.indexOf('""+({', start);
        if (mapStart < 0) continue;
        const map = code.slice(start, code.indexOf("})[", mapStart));
        for (const m of map.matchAll(/"(\d+)"===\w\?""\+\w\+"\.([0-9a-f]+)\.js"/g)) files.push(`${m[1]}.${m[2]}.js`);
        for (const m of code.slice(mapStart, map.length + start).matchAll(/\d+:"([0-9a-f]+)"/g)) files.push(`${m[1]}.js`);
    }
    return [...new Set(files)];
}

/** Every webpack module factory's source by module id: `123:function(…){…}`, `123:(…)=>…` or `123(…){…}`. */
function modulesOf(code, modules) {
    const sf = ts.createSourceFile("chunk.js", code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const visit = node => {
        const factory = (ts.isPropertyAssignment(node) && (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer)))
            || ts.isMethodDeclaration(node);
        if (factory && ts.isNumericLiteral(node.name)) {
            if (!modules.has(node.name.text)) modules.set(node.name.text, code.slice(node.getStart(sf), node.end));
            return;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
}

function loadDiscord() {
    const page = appPage();
    assert.ok(page, "Discord's cache doesn't have its page; open Discord once");
    const files = currentFiles(page);
    const modules = new Map();
    let cached = 0;
    for (const file of files) {
        const code = asset(file);
        if (code == null) continue;
        cached++;
        modulesOf(code, modules);
    }
    return { modules: [...modules.values()], coverage: `${cached} of ${files.length} scripts of the current version cached` };
}

// What mod/ and plugins/ look for, read from their source: patches, lookups and CSS classes.

const sourceFiles = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && /\.tsx?$/.test(f.name)).map(f => join(f.parentPath, f.name));
const strings = args => args.length && args.every(ts.isStringLiteral) ? args.map(a => a.text) : null;
const callee = call => ts.isIdentifier(call.expression) ? call.expression.text
    : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";

/** The name of the lookup a call belongs to: the first argument of the nearest enclosing `lazyX("Name", …)`. */
function lookupName(node) {
    for (let p = node.parent; p; p = p.parent)
        if (ts.isCallExpression(p) && p.arguments[0] && ts.isStringLiteral(p.arguments[0])) return p.arguments[0].text;
    return "?";
}

function filterOf(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return { kind: "custom function" };
    return { kind: node.expression.name.text, args: strings(node.arguments) };
}

function wanted() {
    const patches = [], lookups = [];
    for (const file of SOURCES.flatMap(dir => sourceFiles(dir))) {
        const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const visit = node => {
            if (ts.isCallExpression(node)) {
                const name = callee(node), args = node.arguments, [first, second] = args;
                if (name === "push" && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText() === "patches" && first && ts.isObjectLiteralExpression(first)) {
                    /** The text of a string or regular expression the patch sets. @param {string} key */
                    const prop = key => {
                        const value = first.properties.filter(ts.isPropertyAssignment).find(p => p.name.getText() === key)?.initializer;
                        assert.ok(value && (ts.isStringLiteral(value) || ts.isRegularExpressionLiteral(value)), `a patch in ${file} has no literal ${key}`);
                        return value.text;
                    };
                    const literal = prop("match");
                    const slash = literal.lastIndexOf("/");
                    const optional = first.properties.some(p => p.name?.getText() === "optional");
                    patches.push({ name: prop("name"), find: prop("find"), match: new RegExp(literal.slice(1, slash), literal.slice(slash + 1)), optional });
                } else if (name === "store" && first && ts.isStringLiteral(first) && strings(args)) {
                    lookups.push({ name: first.text, kind: "byStoreName", args: [first.text] });
                } else if (name === "find" && args[0] && filterOf(args[0]).args !== null && lookupName(node) !== "?") {
                    lookups.push({ name: lookupName(node), ...filterOf(args[0]) });
                } else if (name === "findInModule" && first && ts.isStringLiteral(first) && second) {
                    const filter = filterOf(second);
                    lookups.push({ name: lookupName(node), kind: "findInModule", module: first.text, args: filter.args ?? [] });
                } else if (name === "findCssClasses" && strings(args)) {
                    lookups.push({ name: `classes ${strings(args).join(", ")}`, kind: "css", args: strings(args) });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return { patches, lookups };
}

// Static checks: what each runtime lookup needs from a module's source. They can't prove a lookup works, only spot one
// that can no longer work.
const word = name => new RegExp(`(?<![\\w$])${name}(?![\\w$])`);
const cssClass = name => new RegExp(`(?<=["\\s])${name}_[\\w-]+(?=["\\s])`);
const CHECKS = {
    byCode: (src, codes) => codes.every(c => src.includes(c)),
    componentByCode: (src, codes) => codes.every(c => src.includes(c)),
    byProps: (src, props) => props.every(p => word(p).test(src)),
    byStoreName: (src, [name]) => src.includes(`"${name}"`),
    css: (src, names) => names.every(n => cssClass(n).test(src))
};

const discord = loadDiscord();
const { patches, lookups } = wanted();

const { app, build, channel } = discordVersion();
test(`Discord ${app}, ${channel} web build ${build}: ${discord.coverage}, ${discord.modules.length} modules`, () => {
    assert.ok(discord.modules.length > 1000, "Too few modules: the cache doesn't hold the current version");
    assert.ok(patches.length && lookups.length, "No patches or pieces found in the code of mod/");
});

/** Why a patch doesn't fit this Discord, or null. */
function misfit(patch) {
    const targets = discord.modules.filter(src => src.includes(patch.find));
    if (targets.length !== 1) return `${targets.length} modules contain its find (${discord.coverage})`;
    return canonicalize(patch.match).test(targets[0]) ? null : "its match no longer fits the module";
}

for (const patch of patches) {
    const reason = misfit(patch);
    // One the plugins don't need is named, not failed: a failure would keep them out of this Discord too.
    test(`patch: ${patch.name}`, { skip: patch.optional && reason ? `optional, and it doesn't fit: ${reason}` : false },
        () => assert.equal(reason, null, reason ?? ""));
}

for (const lookup of lookups) {
    const label = `piece: ${lookup.name} (${lookup.kind}${lookup.kind === "byProps" ? ", names only" : ""})`;
    if (lookup.kind === "findInModule") {
        test(label, () => assert.ok(
            discord.modules.some(src => src.includes(lookup.module) && CHECKS.byCode(src, lookup.args)),
            `no module has what it looks for (${discord.coverage})`));
    } else if (CHECKS[lookup.kind] && lookup.args) {
        test(label, () => assert.ok(
            discord.modules.some(src => CHECKS[lookup.kind](src, lookup.args)),
            `no module has what it looks for (${discord.coverage})`));
    } else {
        test(label, { skip: "only checked with Discord open (settings modal)" }, () => { });
    }
}
