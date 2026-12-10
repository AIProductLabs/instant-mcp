// Prints an asciinema recording (.cast, version 2 or 3) as plain text: what the
// terminal showed, without colors or timing. record.sh uses it to write the
// text version of the recording.
import { readFileSync } from "node:fs";
import process from "node:process";
import { stripVTControlCharacters } from "node:util";

const file = process.argv[2];
if (!file) {
  process.stderr.write("Usage: node transcript.mjs <recording.cast>\n");
  process.exit(1);
}

const [, ...events] = readFileSync(file, "utf8").split("\n").filter(Boolean);
let output = "";
for (const line of events) {
  if (!line.startsWith("[")) continue;
  const [, type, data] = JSON.parse(line);
  if (type === "o") output += data;
}

// "Go to column 1, clear the line" (npm's progress spinner) is a redraw.
const redrawn = output.replaceAll("\u001b[1G\u001b[0K", "\r");

const text = stripVTControlCharacters(redrawn)
  .replace(/\r\n/g, "\n")
  // A line redrawn in place: keep what was written last.
  .replace(/^.*\r(?!\n)/gm, "")
  .replace(/[ \t]+$/gm, "")
  .trim();

process.stdout.write(`${text}\n`);
