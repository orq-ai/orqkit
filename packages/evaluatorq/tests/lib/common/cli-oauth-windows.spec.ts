import { afterEach, expect, test } from "bun:test";

import { windowsBatchCommand } from "../../../src/lib/common/cli-oauth.js";

const comspec = process.env.comspec;
afterEach(() => {
  if (comspec === undefined) delete process.env.comspec;
  else process.env.comspec = comspec;
});

test("a .cmd shim runs through cmd.exe with every argument quoted", () => {
  delete process.env.comspec;
  const bin = String.raw`C:\Users\a\AppData\Roaming\npm\orq.cmd`;
  const line = String.raw`${bin} ^"traces^" ^"a\^"b^" ^"50^%^ ^&^ more^" ^"dir\\^"`;
  expect(
    windowsBatchCommand(bin, ["traces", 'a"b', "50% & more", "dir\\"]),
  ).toEqual({ file: "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`] });
});

test("an npm .bin shim gets its metacharacters escaped twice", () => {
  process.env.comspec = String.raw`C:\Windows\System32\cmd.exe`;
  const bin = String.raw`C:\p\node_modules\.bin\orq.cmd`;
  expect(windowsBatchCommand(bin, ["a b"])).toEqual({
    file: String.raw`C:\Windows\System32\cmd.exe`,
    args: ["/d", "/s", "/c", `"${bin} ^^^"a^^^ b^^^""`],
  });
});
