// The changelog step of a release (scripts/release.mjs). No I/O, so test/ loads it directly.
import { isNewer, versionOf } from "./versions.mjs";

const UNRELEASED = /^## \[Unreleased\]\n([\s\S]*?)(?=^## |(?![\s\S]))/m;

/**
 * Moves the entries under `[Unreleased]` in CHANGELOG.md to a section for `version`, dated and opened by the Discord
 * it was tested with, and leaves `[Unreleased]` empty for the next changes. `notes` is that section's text, which the
 * tag and the GitHub release carry.
 * @param {string} changelog
 * @param {string} version the new version, x.y.z
 * @param {string} previous the version in package.json
 * @param {string} date YYYY-MM-DD
 * @param {{ app: string, build: string, channel: string }} discord the version of the Discord the release was tested with
 */
export function releaseChangelog(changelog, version, previous, date, discord) {
    const next = versionOf(version);
    if (!next) throw new Error(`Not a version (x.y.z): ${version}`);
    const current = /** @type {[number, number, number]} */ (versionOf(previous));
    if (!isNewer(next, current)) throw new Error(`${version} does not come after ${previous}`);
    const section = UNRELEASED.exec(changelog);
    if (!section) throw new Error("CHANGELOG.md has no [Unreleased] section");
    const entries = /** @type {string} */ (section[1]).trim();
    if (!entries) throw new Error("[Unreleased] in CHANGELOG.md is empty: nothing to release");
    const notes = `Tested with Discord ${discord.app} for macOS, ${discord.channel} web client build ${discord.build}.\n\n${entries}`;
    return { changelog: changelog.replace(section[0], `## [Unreleased]\n\n## [${version}] - ${date}\n\n${notes}\n\n`), notes };
}
