// Runs before `npm run dev`. Plain JS on purpose: it must work on an old Node
// so it can tell you the Node version is the problem.
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(
    `\nThis project needs Node 22.13 or newer (you have ${process.versions.node}).\n` +
      `It uses Node's built-in SQLite, so there is nothing native to compile.\n`,
  );
  process.exit(1);
}
