// Must execute before any driver or native dependency imports.
const [major, minor] = process.versions.node.split('.').map(Number);
if (!(major > 22 || (major === 22 && minor >= 14)) || Number(process.versions.napi ?? 0) < 10) {
  process.stderr.write('GhostRun needs Node >= 22.14.0 (Node-API >= 10).\n');
  process.exit(2);
}
export {};
