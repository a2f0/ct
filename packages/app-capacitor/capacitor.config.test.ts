import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { resolveConfig } from "vite";
import config from "./capacitor.config";

test("requires the oldest WebView that the bundle supports", async () => {
  const { build } = await resolveConfig(
    { configFile: resolve(import.meta.dir, "vite.config.ts") },
    "build",
  );
  expect(build.target).toContain(`chrome${config.android?.minWebViewVersion}`);
});

test("bundles the page that MainActivity shows on older WebViews", async () => {
  const activity = await Bun.file(
    resolve(
      import.meta.dir,
      "android/app/src/main/java/net/a2f0/ct/MainActivity.java",
    ),
  ).text();
  const name = activity.match(/"\/([\w-]+\.html)"/)?.[1] ?? "";
  const page = await Bun.file(resolve(import.meta.dir, "public", name)).text();
  expect(page).toContain("WebView");
  expect(page).not.toContain("<script");
});
