/**
 * Selection rules of the duplicate Mod dialog.  A same-name Mod can keep one
 * file enabled, so the dialog holds two pieces of state: the file to keep and
 * the files marked for deletion.  They may never overlap — a file cannot be
 * both kept and removed — so each interaction moves the other one.
 */
export interface DuplicateSelection {
  keepFile: string;
  deleteFiles: string[];
}

export const toggleDuplicateDelete = (
  selection: DuplicateSelection,
  files: readonly string[],
  file: string,
): DuplicateSelection => {
  const deleteFiles = selection.deleteFiles.includes(file)
    ? selection.deleteFiles.filter((value) => value !== file)
    : [...selection.deleteFiles, file];
  // Unmarking the last file gives the dialog a file to keep again, and marking
  // the kept file for deletion moves "keep" to the first file still safe (or
  // clears it when every file is marked).
  const keepFile =
    !selection.keepFile || deleteFiles.includes(selection.keepFile)
      ? (files.find((value) => !deleteFiles.includes(value)) ?? "")
      : selection.keepFile;
  return { keepFile, deleteFiles };
};

export const selectDuplicateKeep = (
  selection: DuplicateSelection,
  file: string,
): DuplicateSelection => ({
  keepFile: file,
  // Choosing a file to keep also takes the deletion mark off it.
  deleteFiles: selection.deleteFiles.filter((value) => value !== file),
});
