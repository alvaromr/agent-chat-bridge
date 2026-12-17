// Versions as x.y.z, in this project's release tags (v0.5.3) and in Discord's app folders (app-0.0.428). No I/O.

/**
 * The version in `name` after `prefix`, as numbers, or null when that isn't all `name` holds.
 * @param {string} name
 * @param {string} [prefix]
 * @returns {[number, number, number] | null}
 */
export function versionOf(name, prefix = "") {
    if (!name.startsWith(prefix)) return null;
    const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(name.slice(prefix.length));
    return parts && [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

/**
 * Whether version `a` comes after `b`.
 * @param {[number, number, number]} a
 * @param {[number, number, number]} b
 */
export const isNewer = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;

/**
 * The name with the newest version after `prefix`, or null when none has one.
 * @param {string[]} names
 * @param {string} prefix
 */
export function newest(names, prefix) {
    let found = null;
    for (const name of names) {
        const version = versionOf(name, prefix);
        if (version && (!found || isNewer(version, found.version))) found = { name, version };
    }
    return found && found.name;
}
