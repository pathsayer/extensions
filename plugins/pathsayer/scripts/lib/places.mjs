// WHERE THE PLUGIN KEEPS THINGS, under the person's home folder, and what it is called. The tray it came with keeps its files
// in the same two folders (crawler/src/state.rs, `Places`). A company's build of the plugin replaces these three lines with its
// own (build.mjs, `asEdition`), so two plugins on one computer never read or write each other's files.
export const CONFIG = ['.config', 'pathsayer']; // sign-ins and device names, from the tray
export const STATE = ['.pathsayer']; // which server is the current one, and what the hooks note down
export const PLUGIN = 'pathsayer';
