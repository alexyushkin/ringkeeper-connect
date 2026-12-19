// What a release build of the desktop app adds to esbuild (scripts/build-desktop.mjs --release).
// __RINGKEEPER_RELEASE__ leaves out the gateway's admin addresses that change something (only the
// spike scripts and tests use them); minifySyntax drops that code from the bundle altogether.
export const RELEASE_ESBUILD = {
  define: { __RINGKEEPER_RELEASE__: "true" },
  minifySyntax: true,
};
