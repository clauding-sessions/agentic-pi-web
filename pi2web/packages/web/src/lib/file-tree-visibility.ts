// Types only. The server side of this file lives in the files module (T5.1); the web app needs just these shapes.

// ============================================================================
// Which directory entries the file tree lists.
//
// Inside a Git work tree the repository decides: an entry is hidden only when
// Git ignores it, so a tracked `build/` or `dist/` stays browsable (#677).
// Where Git has no view of a directory, a fixed list of conventionally
// generated names stands in for a .gitignore. `.git` and Finder's `.DS_Store`
// are hidden either way, as in VS Code's default excludes.
//
// This is visibility only. Hidden entries stay readable through /api/files,
// which authorizes by allowed root and never consults this module. The
// explorer's "show hidden" switch lists the Git-ignored and name-list entries
// with their reason; `.git` and `.DS_Store` stay out either way.
// ============================================================================

/**
 * Why an entry is left out of the default listing:
 * - `ignored`: the Git work tree ignores it.
 * - `excluded`: the name list, where Git has no view of the directory.
 * - `always`: `.git` and `.DS_Store`, never listed.
 */
export type FileTreeHiddenReason = "ignored" | "excluded" | "always";
