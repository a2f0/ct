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

test("bundles the page that older WebViews show", async () => {
  const page = Bun.file(
    resolve(import.meta.dir, "public", config.server?.errorPath ?? ""),
  );
  expect(await page.exists()).toBe(true);
  expect(await page.text()).not.toContain("<script");
});
