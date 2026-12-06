// A command line the runner cannot use: cli.ts prints it with the usage text.
export class UsageError extends Error {
  override name = "UsageError";
}
