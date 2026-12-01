export { authorizePath, type AuthorizedPath, type AuthorizeOptions } from "./access.ts";
export { convertDocx, docxPreviewPage } from "./docx.ts";
export { FileError, errnoCode } from "./errors.ts";
export { buildFileIndex, type FileListing } from "./file-index.ts";
export { checkLinkedDirectory, outsideLinkTarget, withOutsideLinkTargets } from "./linked-directory.ts";
export { MAX_LIST_ENTRIES, direntIsDirectory, listDirectory, type ListedEntry } from "./listing.ts";
export { createDirectory, deleteEntry, moveEntry, resolveManagedDirectory } from "./manage.ts";
export { filePathFromSegments, hasParentSegment, isExistingWithinRoots, isWithinRoot, isWithinRoots, realPathWithinRoots, realRoots, samePath } from "./paths.ts";
export { languageOf, openRegularFile, parseRange, readTextPreview, type ByteRange, type OpenFile, type TextPreviewChunk } from "./read.ts";
export { FileRoots } from "./roots.ts";
export { containsExactPathReference, isFilePathReferencedByEntries } from "./session-references.ts";
export {
  UPLOAD_CONFLICT_STRATEGIES,
  inspectUploadTargets,
  isGitName,
  prepareUploadDestination,
  replaceUploadFile,
  validateEntryName,
  validateUploadPaths,
  writeNewUploadFile,
  type UploadConflictStrategy,
  type UploadTargetInspection,
} from "./upload.ts";
export { watchFile, type FileChange, type FileWatch } from "./watch.ts";
