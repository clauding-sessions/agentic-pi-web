// Runs in a worker thread (docx.ts): the conversion of an untrusted .docx
// gets its own heap limit, so a zip bomb ends the worker, not the server.
import { parentPort, workerData } from "node:worker_threads";
import mammoth from "mammoth";

const { bytes } = workerData as { bytes: Uint8Array };
const result = await mammoth.convertToHtml(
  { buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) },
  // No files beside the document (linked images), images only as data: URIs.
  { externalFileAccess: false, convertImage: mammoth.images.dataUri },
);
parentPort?.postMessage(result.value);
