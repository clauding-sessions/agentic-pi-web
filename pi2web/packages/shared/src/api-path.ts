// Where the server's API lives: every path under /api. The server routes and guards by it; the web app's link
// reader leaves such a link to the browser instead of opening it as a file.

/** Whether `path` (no origin, no query) is one of the server's API routes. */
export function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}
