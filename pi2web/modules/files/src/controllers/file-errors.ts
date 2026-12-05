import { fileErrorAnswer } from "@pi2web/files";
import { fail } from "@pi2web/server";

/** Runs `work`, turning the files package's refusals into short answers; other errors go to the central handler. */
export async function fileErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const answer = fileErrorAnswer(error);
    if (answer) fail(answer.status, answer.message);
    throw error;
  }
}
